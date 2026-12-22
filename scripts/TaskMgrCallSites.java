// Bounded static callsite report. Do not infer runtime hotspots from xrefs.
//@category Task
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.*;
import ghidra.program.model.symbol.*;
import ghidra.program.model.address.*;
import ghidra.program.model.mem.*;
import java.io.*;
import java.util.*;
public class TaskMgrCallSites extends GhidraScript {
  @Override
  public void run() throws Exception {
    String[] args = getScriptArgs();
    if (args.length != 1) throw new IllegalArgumentException("report path expected");
    String[] needles = {
      "NtQuerySystemInformation", "NtQueryInformationProcess", "NtQueryInformationThread",
      "PdhCollectQueryData", "PdhGetRawCounterArrayW", "PdhGetFormattedCounterArrayW",
      "GetProcessTimes", "GetProcessorSystemCycleTime",
      "D3D11CreateDevice", "D3D12CreateDevice", "CreateDXGIFactory2", "D3DKMTQueryAdapterInfo",
      "CreateThreadpoolTimer", "SetThreadpoolTimer", "TrySubmitThreadpoolCallback",
      "EnumServicesStatusExW", "QueryServiceStatusEx", "QueryPerformanceCounter"
    };
    ReferenceManager refs = currentProgram.getReferenceManager();
    FunctionManager manager = currentProgram.getFunctionManager();
    SymbolTable symbols = currentProgram.getSymbolTable();
    try (PrintWriter out = new PrintWriter(new FileWriter(args[0]))) {
      out.println("Taskmgr static Ghidra callsite audit; xrefs are not profiling samples");
      out.println("FUNCTIONS\t" + manager.getFunctionCount());
      for (String needle : needles) {
        int count = 0;
        Set<String> callsites = new LinkedHashSet<>();
        SymbolIterator si = symbols.getSymbols(needle);
        while (si.hasNext()) {
          Symbol sym = si.next();
          count++;
          int countRefs = 0;
          for (Reference ref : refs.getReferencesTo(sym.getAddress())) {
            if (++countRefs > 500) break;
            Address from = ref.getFromAddress();
            Function caller = manager.getFunctionContaining(from);
            if (caller != null && !caller.isExternal()) {
              String callerName = caller.getName() + "@" + caller.getEntryPoint();
              callsites.add(callerName + " from " + from);
            }
          }
        }
        out.println("API\t" + needle + "\tsymbols=" + count + "\tcallers=" + callsites.size());
        int n=0;
        for(String callsite: callsites) {if(n++>=12)break; out.println("CALLSITE\t" + needle+"\t"+callsite);}
      }
      out.flush();
    }
    println("TaskMgrCallSites wrote report");
  }
}
