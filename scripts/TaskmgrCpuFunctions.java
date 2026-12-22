// Focused read-only decompilation of Taskmgr CPU accounting helpers.
import ghidra.app.script.GhidraScript;
import ghidra.app.decompiler.DecompInterface;
import ghidra.app.decompiler.DecompileResults;
import ghidra.program.model.listing.Function;
import java.nio.file.Files;
import java.nio.file.Path;
import java.io.PrintWriter;
public class TaskmgrCpuFunctions extends GhidraScript {
 @Override public void run() throws Exception {
   Path file=Path.of("W:/Temp/taskmgr-cpu-functions.txt");
   PrintWriter out=new PrintWriter(Files.newBufferedWriter(file));
   DecompInterface di=new DecompInterface();
   try {
     di.openProgram(currentProgram);
     for(String address : new String[]{"140025640","140029810","140029c50","14002b73c","140038230","140025700","1400259d0"}) {
       Function f=getFunctionAt(toAddr(address));
       out.println("\n### "+address+" "+(f==null?"missing":f.getName()));
       if(f!=null){
         DecompileResults d=di.decompileFunction(f,60,monitor);
         if(d.decompileCompleted()&&d.getDecompiledFunction()!=null){
           out.println(d.getDecompiledFunction().getC());
         }else out.println("ERROR "+d.getErrorMessage());
       }
       out.flush();
     }
   }finally{di.dispose();out.close();}
 }
}
