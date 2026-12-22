#Requires -Version 5.1
<#
.SYNOPSIS
  One-shot, read-only DXGI adapter-LUID census for TASK's isolated GPU diagnostic.
.DESCRIPTION
  Enumerates IDXGIFactory1/IDXGIAdapter1/GetDesc1 once, without creating a
  graphics device, querying other processes, starting ETW, or touching TASK.
  DXGI AdapterLuid is a display-adapter identity, NOT physical-VRAM residency.
  Memory fields here describe advertised adapter capacity, NOT current usage.
#>
[CmdletBinding()]
param([switch]$SelfTest)

$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
if (-not [Environment]::Is64BitProcess) {
  throw 'DXGI_CENSUS_REQUIRES_64_BIT_POWERSHELL'
}
Add-Type -ErrorAction Stop -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;

public static class TaskCompositionDxgiAdapters
{
    [StructLayout(LayoutKind.Sequential)]
    public struct Luid
    {
        public UInt32 LowPart;
        public Int32 HighPart;
    }

    // DXGI_ADAPTER_DESC1 from dxgi.h. On x64, SIZE_T is 8 bytes.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct AdapterDesc1
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)]
        public string Description;
        public UInt32 VendorId;
        public UInt32 DeviceId;
        public UInt32 SubSysId;
        public UInt32 Revision;
        public UIntPtr DedicatedVideoMemory;
        public UIntPtr DedicatedSystemMemory;
        public UIntPtr SharedSystemMemory;
        public Luid AdapterLuid;
        public UInt32 Flags;
    }

    public sealed class Adapter
    {
        public string adapterLuid { get; set; }
        public int dxgiOrdinal { get; set; }
        public string description { get; set; }
        public UInt32 vendorId { get; set; }
        public UInt32 deviceId { get; set; }
        public UInt32 subSystemId { get; set; }
        public UInt32 revision { get; set; }
        public UInt32 flags { get; set; }
        public string dedicatedVideoCapacityBytes { get; set; }
        public string dedicatedSystemCapacityBytes { get; set; }
        public string sharedSystemCapacityBytes { get; set; }
    }

    [DllImport("dxgi.dll", EntryPoint="CreateDXGIFactory1", ExactSpelling=true)]
    private static extern int CreateFactory(ref Guid iid, out IntPtr ppFactory);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int EnumAdapters1Fn(IntPtr self, UInt32 ordinal, out IntPtr adapter);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetDesc1Fn(IntPtr self, out AdapterDesc1 descriptor);

    private static T VtableFn<T>(IntPtr self, int slot) where T : class
    {
        IntPtr table = Marshal.ReadIntPtr(self);
        IntPtr method = Marshal.ReadIntPtr(table, slot * IntPtr.Size);
        if (method == IntPtr.Zero) throw new InvalidOperationException("DXGI null method");
        return (T)(object)Marshal.GetDelegateForFunctionPointer(method, typeof(T));
    }

    public static string FormatLuid(UInt32 highPart, UInt32 lowPart)
    {
        return String.Format(CultureInfo.InvariantCulture, "0x{0:x8}_0x{1:x8}", highPart, lowPart);
    }

    public static Adapter[] Enumerate()
    {
        if (IntPtr.Size != 8) throw new InvalidOperationException("64-bit DXGI required");
        var iid = new Guid("770aae78-f26f-4dba-a829-253c83d1b387"); // IDXGIFactory1
        IntPtr factory = IntPtr.Zero;
        int hr = CreateFactory(ref iid, out factory);
        if (hr < 0 || factory == IntPtr.Zero)
        {
            if (hr < 0) Marshal.ThrowExceptionForHR(hr);
            throw new InvalidOperationException("DXGI factory pointer unavailable");
        }
        var result = new List<Adapter>();
        bool foundEnd = false;
        try
        {
            var next = VtableFn<EnumAdapters1Fn>(factory, 12);
            // Bound enumeration; a firmware/driver error cannot loop forever.
            for (UInt32 i = 0; i < 64; ++i)
            {
                IntPtr adapter = IntPtr.Zero;
                hr = next(factory, i, out adapter);
                if (hr == unchecked((int)0x887A0002)) // DXGI_ERROR_NOT_FOUND
                {
                    foundEnd = true;
                    break;
                }
                if (hr < 0)
                {
                    if (adapter != IntPtr.Zero) Marshal.Release(adapter);
                    Marshal.ThrowExceptionForHR(hr);
                }
                if (adapter == IntPtr.Zero) throw new InvalidOperationException("DXGI returned null adapter");
                try
                {
                    var describe = VtableFn<GetDesc1Fn>(adapter, 10);
                    AdapterDesc1 desc;
                    hr = describe(adapter, out desc);
                    if (hr < 0) Marshal.ThrowExceptionForHR(hr);
                    result.Add(new Adapter {
                        adapterLuid = FormatLuid(unchecked((UInt32)desc.AdapterLuid.HighPart), desc.AdapterLuid.LowPart),
                        dxgiOrdinal = (int)i,
                        description = desc.Description,
                        vendorId = desc.VendorId,
                        deviceId = desc.DeviceId,
                        subSystemId = desc.SubSysId,
                        revision = desc.Revision,
                        flags = desc.Flags,
                        dedicatedVideoCapacityBytes = desc.DedicatedVideoMemory.ToUInt64().ToString(CultureInfo.InvariantCulture),
                        dedicatedSystemCapacityBytes = desc.DedicatedSystemMemory.ToUInt64().ToString(CultureInfo.InvariantCulture),
                        sharedSystemCapacityBytes = desc.SharedSystemMemory.ToUInt64().ToString(CultureInfo.InvariantCulture),
                    });
                }
                finally { Marshal.Release(adapter); }
            }
        }
        finally { Marshal.Release(factory); }
        if (!foundEnd) throw new InvalidOperationException("DXGI enumeration exceeded 64 adapters");
        return result.ToArray();
    }
}
'@

if ($SelfTest) {
  if ([TaskCompositionDxgiAdapters]::FormatLuid([uint32]4294967295,[uint32]4660) -cne '0xffffffff_0x00001234') {
    throw 'DXGI_CENSUS_LUID_FORMAT_SELFTEST_FAILED'
  }
  Write-Output 'PASS exact signed-high/unsigned-low DXGI LUID format'
  return
}

$adapters=@([TaskCompositionDxgiAdapters]::Enumerate())
$known=[System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
foreach($adapter in $adapters) {
  if(-not $known.Add($adapter.adapterLuid)) {
    throw 'DXGI_CENSUS_AMBIGUOUS_DUPLICATE_LUID'
  }
}
([ordered]@{
  schema='task-composition-dxgi-census-v1'
  source='IDXGIFactory1::EnumAdapters1 / IDXGIAdapter1::GetDesc1'
  capturedUtc=[DateTime]::UtcNow.ToString('o')
  scope='Local DXGI display-adapter LUID and advertised memory capacity; no GPU residency or utilization'
  adapters=@($adapters)
} | ConvertTo-Json -Depth 5 -Compress)
