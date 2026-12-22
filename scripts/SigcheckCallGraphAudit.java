// Ghidra 12+; dependency graph inventory for Sigcheck interoperability.
//@category Task
// Reports metadata: internal function offsets, callers/callees, named Win32
// imports and graph connectivity. Never decompiles, reads strings, extracts
// credentials, or reproduces HTTP requests or proprietary protocol payloads.
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.*;
import java.io.*;
import java.util.*;

public class SigcheckCallGraphAudit extends GhidraScript {
    private static final String[] FAMILIES = {
        "WinHttp", "Crypt", "BCrypt", "Cert", "Trust", "CreateFile", "ReadFile",
        "CreateFileMapping", "MapView", "GetFile", "LoadLibrary", "GetProcAddress"
    };

    private static String family(String name) {
        for (String f : FAMILIES) {
            if (name.toLowerCase(Locale.ROOT).contains(f.toLowerCase(Locale.ROOT))) return f;
        }
        return null;
    }

    private static String loc(Function f) {
        return f.getEntryPoint().toString();
    }

    @Override public void run() throws Exception {
        String[] args = getScriptArgs();
        if (args.length != 1) throw new IllegalArgumentException("usage: SigcheckCallGraphAudit <absolute output.tsv>");
        List<Function> all = new ArrayList<>();
        for (Function f : currentProgram.getFunctionManager().getFunctions(true)) all.add(f);
        Map<Function,Set<Function>> outgoing = new HashMap<>();
        Map<Function,Set<Function>> incoming = new HashMap<>();
        Map<String,Set<Function>> familyCallers = new TreeMap<>();
        Map<String,Set<String>> importCalls = new TreeMap<>();
        for (String family : FAMILIES) {
            familyCallers.put(family, new LinkedHashSet<>());
            importCalls.put(family, new TreeSet<>());
        }
        for (Function f : all) {
            if (monitor.isCancelled()) break;
            Set<Function> calls = f.getCalledFunctions(monitor);
            outgoing.put(f, calls);
            for (Function to : calls) {
                incoming.computeIfAbsent(to,k->new LinkedHashSet<>()).add(f);
                if (to.isExternal()) {
                    String family=family(to.getName());
                    if (family != null) {
                        familyCallers.get(family).add(f);
                        importCalls.get(family).add(to.getName());
                    }
                }
            }
        }

        try (PrintWriter out = new PrintWriter(new FileWriter(args[0]))) {
            out.println("TYPE\tFAMILY\tOFFSET_OR_NAME\tDIRECT_CALLERS\tDIRECT_CALLEES\tDETAIL");
            out.println("SUMMARY\tprogram\t"+currentProgram.getName()+"\t"+all.size()+"\t"+outgoing.size()+"\tstatic metadata only");
            for(String family : FAMILIES) {
                Set<Function> first=familyCallers.get(family);
                Set<Function> second=new LinkedHashSet<>();
                for(Function f:first) {
                    for(Function caller : incoming.getOrDefault(f,Collections.emptySet())) {
                        if(!caller.isExternal()) second.add(caller);
                    }
                }
                Set<Function> third=new LinkedHashSet<>();
                for(Function f:second) {
                    for(Function caller:incoming.getOrDefault(f,Collections.emptySet())) {
                        if(!caller.isExternal())third.add(caller);
                    }
                }
                out.println("FAMILY\t"+family+"\t"+String.join(",",importCalls.get(family))+"\t"+first.size()+"\t"+second.size()+"\tthird-level="+third.size());
                List<Function> ordered=new ArrayList<>(first);
                ordered.sort(Comparator.comparing(SigcheckCallGraphAudit::loc));
                for(Function f:ordered) {
                    int in=incoming.getOrDefault(f,Collections.emptySet()).size();
                    int outDegree=outgoing.getOrDefault(f,Collections.emptySet()).size();
                    // Report only structural node identity, no internal function bodies.
                    out.println("DIRECT\t"+family+"\t"+loc(f)+"\t"+in+"\t"+outDegree+"\t"+f.getName());
                }
            }
            // Enumerate structural neighborhood around the seven observed
            // WinHTTP entry points. No data-flow, strings or credentials.
            List<Function> network = new ArrayList<>(familyCallers.get("WinHttp"));
            network.sort(Comparator.comparing(SigcheckCallGraphAudit::loc));
            for(Function f:network) {
                List<Function> callers = new ArrayList<>(incoming.getOrDefault(f,Collections.emptySet()));
                List<Function> callees = new ArrayList<>(outgoing.getOrDefault(f,Collections.emptySet()));
                callers.sort(Comparator.comparing(SigcheckCallGraphAudit::loc));
                callees.sort(Comparator.comparing(SigcheckCallGraphAudit::loc));
                for(Function caller:callers) {
                    out.println("NETWORK_CALLER\tWinHttp\t"+loc(f)+"\t"+loc(caller)+"\t"+incoming.getOrDefault(caller,Collections.emptySet()).size()+"\t"+caller.getName());
                    for(Function ancestor:incoming.getOrDefault(caller,Collections.emptySet())) {
                        if(!ancestor.isExternal()) {
                            out.println("NETWORK_ANCESTOR\tWinHttp\t"+loc(caller)+"\t"+loc(ancestor)+"\t"+incoming.getOrDefault(ancestor,Collections.emptySet()).size()+"\t"+ancestor.getName());
                        }
                    }
                }
                for(Function callee:callees) {
                    out.println("NETWORK_CALLEE\tWinHttp\t"+loc(f)+"\t"+loc(callee)+"\t"+callee.isExternal()+"\t"+callee.getName());
                }
            }
        }
        println("Sigcheck structural callgraph audit complete: "+all.size()+" nodes");
    }
}