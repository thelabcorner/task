# Ghidra headless script: static import and bounded caller analysis for local Taskmgr.exe.
#@category Task
# Runs against installed Windows executable without launching it.
from java.io import PrintWriter, FileWriter
from ghidra.app.decompiler import DecompInterface
from ghidra.util.task import ConsoleTaskMonitor

args = getScriptArgs()
target = args[0] if args else "taskmgr-ghidra-report.txt"
out = PrintWriter(FileWriter(target, False))
program = currentProgram
needles = ["NtQuery", "NtRead", "GetProcess", "GetSystem", "EnumProcess", "EnumThread",
           "Pdh", "D3DKMT", "Dxgk", "Dwm", "Xaml", "GetPerformance", "K32",
           "OpenProcess", "GetThread", "QueryFullProcess", "GetAdapters", "GetIf",
           "GetProcAddress", "SetPriority", "SetThread", "QueryService",
           "EnumServices", "Wmi", "CoCreate", "CreateThreadpool", "SubmitThreadpool",
           "QueueUserWorkItem", "GetTick", "QueryPerformance"]
try:
    out.println("PROGRAM\t" + program.getName())
    out.println("ARCH\t" + str(program.getLanguageID()))
    out.println("BASE\t" + str(program.getImageBase()))
    funcs = program.getFunctionManager()
    all_count = funcs.getFunctionCount()
    out.println("FUNCTION_COUNT\t" + str(all_count))
    refs = program.getReferenceManager()
    matches = []
    n_external = 0
    for fn in funcs.getExternalFunctions():
        n_external += 1
        name = str(fn.getName())
        namespace = str(fn.getParentNamespace())
        if any(word.lower() in name.lower() for word in needles):
            count = 0
            callers = []
            for ref in refs.getReferencesTo(fn.getEntryPoint()):
                count += 1
                if len(callers) < 10:
                    caller = funcs.getFunctionContaining(ref.getFromAddress())
                    callers.append(str(ref.getFromAddress()) + ":" + (str(caller.getName()) if caller else "?"))
            matches.append((name, namespace, count, ",".join(callers), fn))
    out.println("EXTERNAL_COUNT\t" + str(n_external))
    out.println("MATCH_COUNT\t" + str(len(matches)))
    matches.sort(key=lambda entry: (-entry[2], entry[0]))
    for name, ns, count, callers, fn in matches[:200]:
        out.println("IMPORT\t" + ns + "\t" + name + "\t" + str(count) + "\t" + callers)
    out.flush()
    # Decompile at most SIX callers containing interesting kernel/system APIs,
    # up to eight seconds each; write call-oriented *summaries*, not long code.
    if all_count > 200:
        decompiler = DecompInterface()
        decompiler.openProgram(program)
        done = set()
        for match in matches:
            name = match[0]
            if not any(x in name.lower() for x in [
                "ntquerysysteminformation", "getsystemtimes", "getprocessmemoryinfo",
                "pdhcollectquerydata", "d3dkmtquerystatistics", "ntqueryinformationprocess"
            ]):
                continue
            fn = match[4]
            for ref in refs.getReferencesTo(fn.getEntryPoint()):
                caller = funcs.getFunctionContaining(ref.getFromAddress())
                if caller is None or str(caller.getEntryPoint()) in done:
                    continue
                if len(done) >= 6: break
                done.add(str(caller.getEntryPoint()))
                result = decompiler.decompileFunction(caller, 7, ConsoleTaskMonitor())
                if result.decompileCompleted():
                    code = str(result.getDecompiledFunction().getC())
                    # Extract only call-bearing lines for triage, not decompiled body.
                    lines = [line.strip()[:300] for line in code.splitlines()
                             if any(q.lower() in line.lower() for q in needles)]
                    out.println("CALLER\t" + name + "\t" + str(caller.getName())
                                + "\t" + str(caller.getEntryPoint())
                                + "\t" + " | ".join(lines[:7]))
                else:
                    out.println("CALLER_FAILED\t" + name + "\t" + str(caller.getEntryPoint()))
            if len(done) >= 6: break
        decompiler.dispose()
        out.flush()
finally:
    out.close()
