// Ghidra 12+ compatible Java headless script. Works without PyGhidra.
//@category Task
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.*;
import ghidra.program.model.symbol.*;
import java.io.*;
import java.util.*;
public class TaskMgrImportAudit extends GhidraScript {
    @Override
    public void run() throws Exception {
        String[] args = getScriptArgs();
        if (args.length != 1) throw new IllegalArgumentException("report path missing");
        String[] probes = {
            "NtQuery", "NtRead", "GetProcess", "GetSystem", "EnumProcess", "EnumThread",
            "Pdh", "D3DKMT", "Dxgk", "Dwm", "Xaml", "GetPerformance", "K32",
            "OpenProcess", "GetThread", "QueryFullProcess", "GetAdapters", "GetIf",
            "GetProcAddress", "SetPriority", "SetThread", "QueryService",
            "EnumServices", "Wmi", "CoCreate", "CreateThreadpool", "SubmitThreadpool",
            "QueueUserWorkItem", "GetTick", "QueryPerformance", "VirtualAlloc",
            "CreateDXGI", "D3D", "DirectComposition", "DeviceIoControl"
        };
        try (PrintWriter out = new PrintWriter(new FileWriter(args[0], false))) {
            Program program = currentProgram;
            FunctionManager funcs = program.getFunctionManager();
            ReferenceManager refs = program.getReferenceManager();
            out.println("PROGRAM\t" + program.getName());
            out.println("LANGUAGE\t" + program.getLanguageID());
            out.println("IMAGEBASE\t" + program.getImageBase());
            out.println("FUNCTION_COUNT\t" + funcs.getFunctionCount());
            int count = 0;
            int matched = 0;
            // Imports may be external DATA symbols, not Function objects,
            // when Ghidra is invoked with -noanalysis for a quick PE audit.
            for (Symbol fn : program.getSymbolTable().getExternalSymbols()) {
                count++;
                String name = fn.getName();
                String ns = fn.getParentNamespace().getName();
                boolean wanted = false;
                for (String probe : probes) {
                    if (name.toLowerCase(Locale.ROOT).contains(probe.toLowerCase(Locale.ROOT))) {
                        wanted = true;
                        break;
                    }
                }
                if (!wanted) continue;
                matched++;
                int uses = 0;
                StringBuilder callers = new StringBuilder();
                for (Reference ref : refs.getReferencesTo(fn.getAddress())) {
                    uses++;
                    if (uses <= 5) {
                        if (callers.length() > 0) callers.append(',');
                        Function caller = funcs.getFunctionContaining(ref.getFromAddress());
                        callers.append(ref.getFromAddress().toString());
                        if (caller != null) callers.append(':').append(caller.getName());
                    }
                }
                out.println("IMPORT\t" + ns + "\t" + name + "\t" + uses + "\t" + callers);
            }
            out.println("EXTERNAL_COUNT\t" + count);
            out.println("MATCHED_IMPORTS\t" + matched);
            out.flush();
            println("TaskMgr Ghidra import audit completed; external count=" + count + " matched=" + matched);
        }
    }
}
