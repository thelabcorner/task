// Read-only caller map of Task Manager CPU and processor-cycle collectors.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.symbol.Reference;
import ghidra.program.model.listing.Function;
import java.io.PrintWriter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;

public class TaskmgrCpuCallGraph extends GhidraScript {
  private PrintWriter out;
  private final DecompInterface decoder = new DecompInterface();
  private final Set<String> printed = new HashSet<>();
  private int decompCount = 0;
  private void callers(String address, int depth) {
    Function function = getFunctionAt(toAddr(address));
    if (function == null) { out.println("MISSING " + address); return; }
    out.println("\nTARGET " + function.getName() + "@" + address + " depth=" + depth);
    int count = 0;
    for (Reference ref : currentProgram.getReferenceManager().getReferencesTo(function.getEntryPoint())) {
      Function caller = getFunctionContaining(ref.getFromAddress());
      if (caller == null || caller.getEntryPoint().equals(function.getEntryPoint())) continue;
      String entry = caller.getEntryPoint().toString();
      out.println("  CALL " + ref.getFromAddress() + " " + caller.getName() + " @ " + entry
        + " size=" + caller.getBody().getNumAddresses());
      if (printed.add(entry) && decompCount++ < 28) {
        DecompileResults d = decoder.decompileFunction(caller, 16, monitor);
        if (d.decompileCompleted() && d.getDecompiledFunction() != null) {
          String text = d.getDecompiledFunction().getC();
          out.println("    DECOMP " + text.substring(0, Math.min(text.length(), 32000)));
        } else {
          out.println("    DECOMP FAILED " + d.getErrorMessage());
        }
      }
      if (depth > 1 && count < 4) callers(entry, depth - 1);
      count++;
      if (count >= 32) break;
      out.flush();
    }
  }
  @Override public void run() throws Exception {
    Path output = Path.of("W:/Temp/taskmgr-cpu-callgraph.txt");
    out = new PrintWriter(Files.newBufferedWriter(output));
    try {
      decoder.openProgram(currentProgram);
      for (String address : new String[] {
        "140025b70","140025ec0","14002b8fc","140014570","140063674","14005b724","140051ce0"
      }) callers(address, 2);
      out.println("\nCOMPLETE decompiled="+decompCount);
    } finally {
      out.close();
      decoder.dispose();
    }
  }
}
