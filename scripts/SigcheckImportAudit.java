// Ghidra 12+; static architecture inventory of Microsoft Sysinternals Sigcheck.
//@category Task
// Produces only counts/API names/caller offsets, not private protocol material.
// Never executes Sigcheck, logs secrets, or exports proprietary decompilation.
import ghidra.app.script.GhidraScript;
import ghidra.program.model.listing.*;
import ghidra.program.model.symbol.*;
import java.io.*;
import java.util.*;

public class SigcheckImportAudit extends GhidraScript {
  @Override public void run() throws Exception {
    String[] args=getScriptArgs();
    if(args.length!=1) throw new IllegalArgumentException("report path");
    String[] probes={
      "Crypt", "BCrypt", "Hash", "Sign", "Cert", "Trust", "WinHttp", "WinInet",
      "Http", "Internet", "Socket", "TLS", "QueryFullProcess", "GetFileVersion",
      "CreateFile", "ReadFile", "GetFile", "MapView", "CreateFileMapping",
      "LoadLibrary", "GetProcAddress", "GetProcessTimes", "GetTickCount"
    };
    try(PrintWriter out=new PrintWriter(new FileWriter(args[0],false))){
      Program pgm=currentProgram;
      FunctionManager fm=pgm.getFunctionManager();
      ReferenceManager refs=pgm.getReferenceManager();
      out.println("PROGRAM\t"+pgm.getName());
      out.println("LANGUAGE\t"+pgm.getLanguageID());
      out.println("FUNCTION_COUNT\t"+fm.getFunctionCount());
      int total=0,matched=0;
      Set<String> imported=new HashSet<>();
      for(Symbol symbol:pgm.getSymbolTable().getExternalSymbols()){
        total++;
        String name=symbol.getName();
        String ns=symbol.getParentNamespace().getName();
        imported.add(name.toLowerCase(Locale.ROOT));
        boolean match=false;
        for(String probe:probes) if(name.toLowerCase(Locale.ROOT).contains(probe.toLowerCase(Locale.ROOT))){match=true;break;}
        if(!match) continue;
        matched++;
        int calls=0;
        StringBuilder sites=new StringBuilder();
        for(Reference ref:refs.getReferencesTo(symbol.getAddress())){
          calls++;
          if(calls<=8){
            if(sites.length()!=0)sites.append(",");
            sites.append(ref.getFromAddress().toString());
          }
        }
        out.println("IMPORT\t"+ns+"\t"+name+"\t"+calls+"\t"+sites);
      }
      out.println("EXTERNAL_COUNT\t"+total);
      out.println("MATCHED_IMPORTS\t"+matched);
      for(String probe:probes){
        boolean found=false;
        for(String entry:imported) if(entry.contains(probe.toLowerCase(Locale.ROOT))){found=true;break;}
        out.println("HAS_IMPORT_CATEGORY\t"+probe+"\t"+found);
      }
      println("Sigcheck import architecture audit completed: "+total+" external, "+matched+" matching");
    }
  }
}
