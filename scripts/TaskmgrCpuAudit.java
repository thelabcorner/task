// Read-only Task Manager interoperability study, Ghidra 12 headless Java script.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.symbol.Symbol;
import ghidra.program.model.symbol.SymbolIterator;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.address.Address;
import ghidra.program.model.listing.Function;
import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;

public class TaskmgrCpuAudit extends GhidraScript {
    private final Set<String> seen = new HashSet<>();
    private final DecompInterface decompiler = new DecompInterface();
    private PrintWriter out;

    private void showFunction(Function function, String why) {
        if (function == null) return;
        String addr = function.getEntryPoint().toString();
        if (!seen.add(addr) || seen.size() > 70) return;
        out.println("\nFUNCTION " + function.getName() + " @ " + addr + " reason=" + why +
                    " instructions=" + function.getBody().getNumAddresses());
        DecompileResults results = decompiler.decompileFunction(function, 20, monitor);
        if (results.decompileCompleted() && results.getDecompiledFunction() != null) {
            String code = results.getDecompiledFunction().getC();
            out.println(code.substring(0, Math.min(code.length(), 28000)));
        } else {
            out.println("DECOMP ERROR " + results.getErrorMessage());
        }
        out.flush();
    }

    private void analyzeSymbol(Symbol symbol) {
        Address address = symbol.getAddress();
        out.println("SYM " + symbol.getName() + " " + address + " " + symbol.getSymbolType());
        for (Reference r : currentProgram.getReferenceManager().getReferencesTo(address)) {
            Address callSite = r.getFromAddress();
            Function caller = currentProgram.getListing().getFunctionContaining(callSite);
            out.println("REF " + callSite + " FROM " +
                (caller == null ? "none" : caller.getName() + " @ " + caller.getEntryPoint()));
            if (caller != null && caller.isThunk()) {
                Address thunkAddr = caller.getEntryPoint();
                for (Reference indirect : currentProgram.getReferenceManager().getReferencesTo(thunkAddr)) {
                    Function realCaller = currentProgram.getListing().getFunctionContaining(indirect.getFromAddress());
                    showFunction(realCaller, "through thunk " + caller.getName());
                }
            } else {
                showFunction(caller, "direct import " + symbol.getName());
            }
        }
    }

    @Override
    public void run() throws Exception {
        Path output = Path.of("W:/Temp/taskmgr-cpu-analysis.txt");
        Files.createDirectories(output.getParent());
        out = new PrintWriter(Files.newBufferedWriter(output));
        try {
            decompiler.openProgram(currentProgram);
            out.println("PROGRAM " + currentProgram.getName() + " size=" + currentProgram.getMemory().getSize());
            String[] names = {
                "NtQuerySystemInformation", "NtQueryInformationProcess", "GetProcessTimes",
                "GetProcessInformation", "GetProcessorSystemCycleTime",
                "PdhGetRawCounterArrayW", "PdhGetFormattedCounterArrayW",
                "PerfQueryCounterData", "PerfAddCounters", "PdhCollectQueryData",
                "QueryPerformanceCounter", "QueryPerformanceFrequency"
            };
            for (String name : names) {
                out.println("\n### IMPORT " + name);
                SymbolIterator iter = currentProgram.getSymbolTable().getSymbols(name);
                while (iter.hasNext()) {
                    analyzeSymbol(iter.next());
                }
                out.flush();
            }
            out.println("COMPLETED " + seen.size() + " decompiled functions");
        } finally {
            out.close();
            decompiler.dispose();
        }
        println("Taskmgr CPU audit saved at " + output);
    }
}
