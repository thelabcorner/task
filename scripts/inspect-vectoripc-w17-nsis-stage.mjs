#!/usr/bin/env node
/**
 * Experimental W17-only NSIS artifact inspector. It verifies the installer
 * against the exact pinned source-matched sidecar receipt in a non-shipping
 * stage, WITHOUT adding arbitrary --sidecar override to the production
 * Task NSIS verifier (which must remain anchored to the shipping checkout).
 *
 * No installer execution, no installation, no writes except optional new
 * JSON report. A valid unsigned experimental bundle is NOT release-certified.
 */
import {createHash} from "node:crypto";
import {spawnSync,execFileSync} from "node:child_process";
import {existsSync,readFileSync,realpathSync,statSync,writeFileSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {evaluateArtifactHash,inspectEntries,parseArchivePaths,resolveEntry,freshnessReport}
  from "./verify-windows-mcp-installer.mjs";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const sha=x=>createHash("sha256").update(x).digest("hex");
const hashFile=p=>sha(readFileSync(p));
const check=(x,msg)=>{if(!x)throw Error(msg)};
const argv=process.argv.slice(2);
const allowedFlags=new Set(["--stage","--installer","--seven-zip","--out"]);
const seen=new Set();
for(let i=0;i<argv.length;i+=2){
  const key=argv[i];
  check(allowedFlags.has(key)&&!seen.has(key)&&argv[i+1]&&!argv[i+1].startsWith("--"),
    "unknown, duplicated, or missing W17 NSIS inspector argument: "+key);
  seen.add(key);
}
function option(name,required=true){
  const idx=argv.indexOf(name);
  if(idx<0){if(required)throw Error(name+" requires a value");return null}
  check(idx+1<argv.length&&!argv[idx+1].startsWith("--"),name+" requires a path");
  return resolve(argv[idx+1]);
}
function runSevenZip(exe,args,binary=false){
  const p=spawnSync(exe,args,{encoding:binary?null:"utf8",windowsHide:true,
    timeout:30000,maxBuffer:64*1024*1024});
  check(!p.error&&p.status===0,"NSIS inspection 7-Zip failure: "+
    (p.error?.message||p.stderr?.toString()||"exit="+p.status));
  return p.stdout;
}
function main(){
  check(process.platform==="win32","NSIS inspection requires Windows");
  const stage=realpathSync(option("--stage"));
  check(stage.toLowerCase()!==realpathSync(root).toLowerCase(),
    "cannot inspect experimental NSIS against shipping Task checkout");
  const attestationPath=join(stage,"vectoripc-matched-release-sidecar.json");
  check(existsSync(attestationPath),"exact W17 matched-binary staging receipt missing");
  const verified=JSON.parse(execFileSync(process.execPath,[
    join(root,"scripts/verify-vectoripc-w17-sidecar-staging.mjs"),"--stage",stage],
    {cwd:root,encoding:"utf8",timeout:120000,windowsHide:true}));
  check(verified.exactStagedSidecarEquality===true&&verified.releaseCertified===false,
    "stage Task/MCP binary provenance is not valid");
  const rec=JSON.parse(readFileSync(attestationPath,"utf8"));
  const releaseDir=join(stage,"src-tauri/target/release");
  const installer=option("--installer",false)||
    join(releaseDir,"bundle/nsis/Task_0.1.0_x64-setup.exe");
  const sevenZip=option("--seven-zip",false)||
    ["C:\\Program Files\\7-Zip\\7z.exe",
     "C:\\Program Files (x86)\\7-Zip\\7z.exe"].find(existsSync);
  check(sevenZip&&existsSync(sevenZip),"7-Zip inspector unavailable");
  check(existsSync(installer),"isolated W17 NSIS package not produced: "+installer);
  // Inputs MUST be stage-local and source-bound. No arbitrary user-provided
  // reference executable paths allowed.
  const files={
    task:{path:join(releaseDir,"task.exe"),embedded:"task.exe"},
    mcp:{path:join(stage,"src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe"),embedded:"task-mcp.exe"},
    bridge:{path:join(releaseDir,"TaskManagerBridge.exe"),embedded:"TaskManagerBridge.exe"}
  };
  for(const [name,f] of Object.entries(files))
    check(existsSync(f.path),name+" release input absent: "+f.path);
  check(hashFile(files.mcp.path)===rec.sourceMcpExeSha256 &&
    hashFile(files.mcp.path)===rec.stagedExternalBinSha256,
    "staged sidecar changed after W17 source-bound receipt");
  const listing=parseArchivePaths(runSevenZip(sevenZip,["l","-slt",installer]));
  const inventory=inspectEntries(listing);
  check(inventory.passed,
    "NSIS bundle missing approved executables or includes diagnostic Task executables: "+
    JSON.stringify(inventory));
  const comparison={};
  for(const [name,ref] of Object.entries(files)){
    const entry=resolveEntry(listing,ref.embedded);
    check(entry,name+" executable not directly extractable from NSIS archive");
    const embedded=runSevenZip(sevenZip,["e","-so",installer,entry],true);
    comparison[name]={entry,sourcePath:ref.path,
      ...evaluateArtifactHash(embedded,readFileSync(ref.path),
        {allowTauriNsisBundleMarker:name==="task"})};
    check(comparison[name].hashMatches,
      "NSIS-embedded "+name+" executable differs from stage release file");
  }
  const stat=statSync(installer);
  const fresh=freshnessReport({
    installerMtimeMs:stat.mtimeMs,
    sources:Object.entries(files).map(([name,ref])=>({
      name,path:ref.path,mtimeMs:statSync(ref.path).mtimeMs
    }))
  });
  check(fresh.fresh,"NSIS installer predates source binaries: "+JSON.stringify(fresh.stale));
  const report={
    schema:"task-vectoripc-w17-nsis-isolated-inspection/1",
    verdict:"ISOLATED_UNSIGNED_NSIS_BINARY_EQUIVALENCE_VERIFIED_NOT_RELEASE_CERTIFIED",
    releaseCertified:false,
    installed:false,upgradeUninstallTested:false,signingVerified:false,
    upstreamTagRatified:false,hostedTaskCiVerified:false,fullWebView2E2EVerified:false,
    isolatedStage:stage,
    nativeSourceSha256:rec.nativeSourceSha256,
    sourceCommit:rec.sourceCommit,
    stageReceiptSha256:hashFile(attestationPath),
    installer,
    installerSha256:hashFile(installer),installerBytes:stat.size,
    allowedExecutableInventory:inventory,
    comparisons:comparison,
    freshness:fresh,
    limitations:[
      "Unsigned isolated NSIS archive binary inspection only, no installation",
      "No App UI/WebView2 native integration E2E, no upgrade/uninstall certification",
      "Official native 0.1.4 PR is not merged/tagged; Task source has no immutable hosted CI origin"
    ]
  };
  const out=option("--out",false);
  if(out){
    check(!existsSync(out),"refuse overwrite previous W17 NSIS evidence");
    writeFileSync(out,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
  }
  console.log(JSON.stringify(report,null,2));
}
try{main()}catch(e){console.error(String(e));process.exitCode=1}
