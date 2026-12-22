// Read-only Win32 process-family observer for audit-task-footprint-native.ps1.
// No relationship to Task's sampler, agent API, process control, or launch integration.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

public sealed class TaskNativeMember {
    public uint Pid;
    public uint ParentPid;
    public string Image;
    public long BirthTicks;
    public long Cpu100ns;
    public long PrivateBytes;
    public long WorkingSetBytes;
}
public sealed class TaskNativeFamily {
    public int ProcessCount;
    public int Rejected;
    public long PrivateBytes;
    public long WorkingSetBytes;
    public long RootBirthTicks;
    public bool RootPresent;
    public Dictionary<string, long> Cpu100ns = new Dictionary<string, long>();
    public List<TaskNativeMember> Members = new List<TaskNativeMember>();
}
public sealed class TaskNativeCapture {
    public long ClockTicks;
    public DateTime TimestampUtc;
    public double EnumerationMs;
    public TaskNativeFamily Task;
    public TaskNativeFamily Manager;
}
public static class TaskNativeFootprint {
    private const uint TH32CS_SNAPPROCESS = 0x00000002;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint PROCESS_QUERY_INFORMATION = 0x0400;
    private const uint PROCESS_VM_READ = 0x0010;
    private static readonly IntPtr InvalidHandle = new IntPtr(-1);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry {
        public uint dwSize;
        public uint cntUsage;
        public uint th32ProcessID;
        public IntPtr th32DefaultHeapID;
        public uint th32ModuleID;
        public uint cntThreads;
        public uint th32ParentProcessID;
        public int pcPriClassBase;
        public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string szExeFile;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct NativeFileTime { public uint Low; public uint High; }
    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessMemoryCountersEx {
        public uint cb, PageFaultCount;
        public UIntPtr PeakWorkingSetSize, WorkingSetSize;
        public UIntPtr QuotaPeakPagedPoolUsage, QuotaPagedPoolUsage;
        public UIntPtr QuotaPeakNonPagedPoolUsage, QuotaNonPagedPoolUsage;
        public UIntPtr PagefileUsage, PeakPagefileUsage, PrivateUsage;
    }
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", EntryPoint = "Process32FirstW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Process32First(IntPtr handle, ref ProcessEntry entry);
    [DllImport("kernel32.dll", EntryPoint = "Process32NextW", CharSet = CharSet.Unicode, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Process32Next(IntPtr handle, ref ProcessEntry entry);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, uint pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetProcessTimes(IntPtr handle, out NativeFileTime creation, out NativeFileTime exit, out NativeFileTime kernel, out NativeFileTime user);
    [DllImport("psapi.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetProcessMemoryInfo(IntPtr handle, ref ProcessMemoryCountersEx counters, uint cb);
    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CloseHandle(IntPtr handle);

    private static long Time(NativeFileTime t) {
        return unchecked((long)(((ulong)t.High << 32) | t.Low));
    }
    private sealed class LiveProcess {
        public long Birth;
        public long Cpu;
        public long Private;
        public long Working;
    }
    private static LiveProcess Inspect(uint pid) {
        IntPtr handle = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, false, pid);
        if (handle == IntPtr.Zero) handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
        if (handle == IntPtr.Zero) return null;
        try {
            NativeFileTime birth, exit, kernel, user;
            if (!GetProcessTimes(handle, out birth, out exit, out kernel, out user)) return null;
            ProcessMemoryCountersEx counters = new ProcessMemoryCountersEx();
            counters.cb = (uint)Marshal.SizeOf(typeof(ProcessMemoryCountersEx));
            if (!GetProcessMemoryInfo(handle, ref counters, counters.cb)) return null;
            return new LiveProcess {
                Birth = Time(birth),
                Cpu = checked(Time(kernel) + Time(user)),
                Private = checked((long)counters.PrivateUsage.ToUInt64()),
                Working = checked((long)counters.WorkingSetSize.ToUInt64())
            };
        } finally { CloseHandle(handle); }
    }
    private static Dictionary<uint,List<ProcessEntry>> Enumerate() {
        var groups = new Dictionary<uint,List<ProcessEntry>>();
        IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snapshot == InvalidHandle) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        try {
            var entry = new ProcessEntry();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry));
            if (!Process32First(snapshot, ref entry)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
            do {
                List<ProcessEntry> children;
                if (!groups.TryGetValue(entry.th32ParentProcessID, out children)) {
                    children = new List<ProcessEntry>();
                    groups.Add(entry.th32ParentProcessID, children);
                }
                children.Add(entry);
                entry.dwSize = (uint)Marshal.SizeOf(typeof(ProcessEntry));
            } while (Process32Next(snapshot, ref entry));
        } finally { CloseHandle(snapshot); }
        return groups;
    }
    private sealed class LineageNode {
        public uint Pid, ParentPid;
        public long ParentBirth;
        public string Image;
        public LineageNode(uint pid, uint parentPid, long parentBirth, string image) {
            Pid = pid; ParentPid = parentPid; ParentBirth = parentBirth; Image = image;
        }
    }
    private static TaskNativeFamily ReadFamily(uint root, Dictionary<uint,List<ProcessEntry>> children, string rootImage) {
        var result = new TaskNativeFamily();
        if (root == 0) return result;
        var queue = new Queue<LineageNode>();
        // Do not trust a process-name match: the caller provides an exact root PID.
        queue.Enqueue(new LineageNode(root, 0, 0, rootImage));
        var seen = new HashSet<uint>();
        while (queue.Count != 0) {
            var node = queue.Dequeue();
            if (!seen.Add(node.Pid)) continue;
            LiveProcess p = Inspect(node.Pid);
            if (p == null) {
                result.Rejected++;
                if (node.Pid == root) throw new InvalidOperationException("ROOT_IDENTITY_LOST: root unavailable");
                continue;
            }
            // Exclude reused-child PIDs and stale Toolhelp parent edges.
            if (!ValidDescendant(p.Birth, node.ParentBirth)) { result.Rejected++; continue; }
            if (node.Pid == root) { result.RootPresent = true; result.RootBirthTicks = p.Birth; }
            result.ProcessCount++;
            result.PrivateBytes += p.Private;
            result.WorkingSetBytes += p.Working;
            result.Cpu100ns.Add(node.Pid.ToString() + "/" + p.Birth.ToString(), p.Cpu);
            result.Members.Add(new TaskNativeMember {
                Pid = node.Pid, ParentPid = node.ParentPid, Image = node.Image,
                BirthTicks = p.Birth, Cpu100ns = p.Cpu,
                PrivateBytes = p.Private, WorkingSetBytes = p.Working
            });
            List<ProcessEntry> descendants;
            if (!children.TryGetValue(node.Pid, out descendants)) continue;
            foreach (ProcessEntry child in descendants) {
                if (child.th32ProcessID != node.Pid)
                    queue.Enqueue(new LineageNode(child.th32ProcessID, node.Pid, p.Birth, child.szExeFile));
            }
        }
        return result;
    }
    public static TaskNativeCapture Capture(uint taskPid, uint taskManagerPid) {
        long ticks = Stopwatch.GetTimestamp();
        DateTime utc = DateTime.UtcNow;
        var timer = Stopwatch.StartNew();
        var groups = Enumerate();
        var task = ReadFamily(taskPid, groups, "task.exe");
        var mgr = taskManagerPid == 0 ? null : ReadFamily(taskManagerPid, groups, "taskmgr.exe");
        timer.Stop();
        return new TaskNativeCapture {
            ClockTicks = ticks,
            TimestampUtc = utc,
            EnumerationMs = timer.Elapsed.TotalMilliseconds,
            Task = task,
            Manager = mgr
        };
    }
    // A child must not predate its purported parent: rejects reused parent PID edges.
    public static bool ValidDescendant(long childBirth, long parentBirth) { return childBirth >= parentBirth; }
    // Used by offline regression tests; test values are FILETIME ticks and PID identities.
    public static double CpuPercent(Dictionary<string,long> current, Dictionary<string,long> previous, double seconds, int logicalProcessors) {
        if (previous == null || seconds <= 0 || logicalProcessors <= 0) return double.NaN;
        long cpu100ns = 0;
        foreach (var pair in current) {
            long old;
            if (previous.TryGetValue(pair.Key, out old) && pair.Value >= old)
                cpu100ns += pair.Value - old;
        }
        return cpu100ns / (seconds * 10000000.0 * logicalProcessors) * 100.0;
    }
}
