#!/usr/bin/env node
/**
 * Stage the EXACT source-bound W17 MCP release executable for an isolated
 * Task Tauri externalBin slot. Never touches shipping Task, does not
 * actually bundle, sign or install. Emits a source- and binary-bound receipt.
 *
 * Required inputs must already be independently built from the same
 * isolated W17 stage. A pre-existing sidecar in the stage snapshot may be
 * the SHIPPING 0.1.3 executable: that cannot be packaged alongside a 0.1.4
 * native-enabled Task release build.
 */
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,realpathSync,lstatSync,copyFileSync,renameSync,writeFileSync,unlinkSync,constants as fsConstants} from "node:fs";
import {resolve,dirname,join} from "node:path";
import {fileURLToPath} from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const h=x=>createHash("sha256").update(x).digest("hex");
const hf=p=>h(readFileSync(p));
const assert=(ok,m)=>{if(!ok)throw Error(m)};
const opts=process.argv.slice(2),idx=opts.indexOf("--stage");
assert(idx>=0&&opts[idx+1]&&!opts[idx+1].startsWith("--"),"usage: --stage <isolated-W17-stage>");
const stage=realpathSync(resolve(opts[idx+1]));
assert(stage.toLowerCase()!==realpathSync(root).toLowerCase() &&
  !stage.toLowerCase().startsWith(realpathSync(root).toLowerCase()+"\\"),
  "refusing to stage an experimental sidecar into the shipping Task checkout");
const receiptPath=join(stage,"vectoripc-matched-release-sidecar.json");
assert(!existsSync(receiptPath),"refuse overwrite of existing release-sidecar staging attestation");
const verifier=JSON.parse(execFileSync(process.execPath,[
  join(root,"scripts/verify-vectoripc-w17-stage.mjs"),"--stage",stage],
  {cwd:root,encoding:"utf8",timeout:120000,windowsHide:true}));
assert(verifier.checksFailed===0&&verifier.checksPassed>=35&&
  verifier.lifecycleSourceBound===true&&verifier.releaseCertified===false,
  "candidate native or Task lifecycle source lacks the required W17 binding");
const receipt=JSON.parse(readFileSync(join(stage,"candidate-stage.json"),"utf8"));
assert(receipt.hardeningKind==="W17_SETTLED_COMPLETION_FAIL_CLOSED"&&
  receipt.sourceCommit==="2589c9c7ffddbdcc2206b50d48a37abc0a2257d3" &&
  receipt.status==="EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE",
  "native upstream source not the selected non-shipping W17 branch");
const cargoTauri=readFileSync(join(stage,"src-tauri/Cargo.toml"),"utf8");
const cargoMcp=readFileSync(join(stage,"agent-mcp/Cargo.toml"),"utf8");
assert(/vectoripc = \{ version = "0\.1\.4"/.test(cargoTauri) &&
  /vectoripc = \{ version = "0\.1\.4"/.test(cargoMcp),
  "Task and MCP have mismatched native candidate vendor versions");
const conf=JSON.parse(readFileSync(join(stage,"src-tauri/tauri.release.conf.json"),"utf8"));
assert(conf.bundle?.externalBin?.length===1&&
  conf.bundle.externalBin[0]==="binaries/task-mcp",
  "Tauri NSIS sidecar externalBin contract does not match source code");
const app=join(stage,"src-tauri/target/release/task.exe");
const sourceMcp=join(stage,"agent-mcp/target/release/task-mcp.exe");
const dest=join(stage,"src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe");
for(const p of [app,sourceMcp,dest]){
  assert(existsSync(p)&&lstatSync(p).isFile()&&!lstatSync(p).isSymbolicLink(),
    "required ordinary stage-only executable absent: "+p);
}
const appSha=hf(app),mcpSha=hf(sourceMcp),beforeSha=hf(dest);
assert(mcpSha!==beforeSha,
  "staged sidecar already matches release executable; cannot mint duplicate receipt");
// A current mutable shipping executable cannot be the long-term witness for
// what was in the isolated stage at staging time. Record its original bytes
// here and validate that the baseline matched shipping *at this moment*.
// Subsequent Task release builds may replace the shipping file freely.
const shippingMcp=join(root,"src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe");
assert(hf(shippingMcp)===beforeSha,
  "original isolated-stage binary is not equal to the current shipping sidecar");
const preimage=join(stage,"vectoripc-prior-stage-sidecar.bin");
assert(!existsSync(preimage),"refuse to overwrite the prior stage-sidecar preimage");
copyFileSync(dest,preimage,fsConstants.COPYFILE_EXCL);
assert(hf(preimage)===beforeSha,"prior sidecar preimage changed during staging");
const tmp=dest+".w17-staging-"+process.pid+".tmp";
assert(!existsSync(tmp),"temporary staging collision");
try{
  copyFileSync(sourceMcp,tmp);
  assert(hf(tmp)===mcpSha,"copied sidecar hash mismatched compiled W17 MCP executable");
  renameSync(tmp,dest);
  assert(hf(dest)===mcpSha,"externalBin slot did not commit the exact W17 MCP bytes");
}catch(err){if(existsSync(tmp))unlinkSync(tmp);throw err}
const result={
  schema:"task-vectoripc-w17-matched-sidecar-staging/2",
  status:"ISOLATED_SOURCE_MATCHED_EXTERNAL_BIN_NOT_INSTALLER_CERTIFIED",
  releaseCertified:false,
  sourceStage:stage,
  shippingTaskCheckoutModified:false,
  nativeSourceSha256:verifier.hardenedNativeSha256,
  sourceCommit:receipt.sourceCommit,
  taskLifecycleInputs:verifier.lifecycleSourceInputSha256,
  stageReceiptSha256:hf(join(stage,"candidate-stage.json")),
  sourceTaskExecutable:app,
  sourceTaskExeSha256:appSha,
  sourceMcpExecutable:sourceMcp,
  sourceMcpExeSha256:mcpSha,
  stagedExternalBin:dest,
  stagedExternalBinSha256:hf(dest),
  replacedOldStagedSidecarSha256:beforeSha,
  shippingAtStagingSha256:beforeSha,
  releaseConfigSha256:hf(join(stage,"src-tauri/tauri.release.conf.json")),
  packedInstallerVerified:false,
  signingVerified:false,
  installerUpgradeUninstallVerified:false,
  note:"The pre-existing staged externalBin was not the freshly built W17 MCP executable. Replaced only the isolated snapshot with content-equal release MCP; Task shipping vendor and installed Task unchanged."
};
writeFileSync(receiptPath,JSON.stringify(result,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({
  stage,
  taskSha256:appSha,
  mcpSha256:mcpSha,
  priorStagedSidecarSha256:beforeSha,
  stagedSidecarNowMatchesRelease:true,
  receipt:receiptPath,
  releaseCertified:false
},null,2));
