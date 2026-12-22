#!/usr/bin/env node
/** Read-only verification of a matched *isolated* W17 Task+MCP externalBin slot. */
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {readFileSync,realpathSync,existsSync} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {verifyPriorSidecar} from "./vectoripc-sidecar-preimage.mjs";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const digest=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const check=(ok,msg)=>{if(!ok)throw Error(msg)};
const a=process.argv.slice(2),i=a.indexOf("--stage");
check(i>=0&&a[i+1]&&!a[i+1].startsWith("--"),"usage: --stage <isolated-W17-stage>");
const stage=realpathSync(resolve(a[i+1]));
check(stage.toLowerCase()!==realpathSync(root).toLowerCase(),"shipping Task cannot be an isolated stage");
const path=join(stage,"vectoripc-matched-release-sidecar.json");
check(existsSync(path),"source-matched sidecar receipt absent");
const s=JSON.parse(readFileSync(path,"utf8"));
check(["task-vectoripc-w17-matched-sidecar-staging/1","task-vectoripc-w17-matched-sidecar-staging/2"].includes(s.schema)&&
  s.status==="ISOLATED_SOURCE_MATCHED_EXTERNAL_BIN_NOT_INSTALLER_CERTIFIED" &&
  s.releaseCertified===false &&s.packedInstallerVerified===false&&
  s.signingVerified===false &&s.installerUpgradeUninstallVerified===false &&
  s.shippingTaskCheckoutModified===false,
  "staged sidecar receipt contains unverified production certification");
const v=JSON.parse(execFileSync(process.execPath,[
  join(root,"scripts/verify-vectoripc-w17-stage.mjs"),"--stage",stage],
  {cwd:root,encoding:"utf8",timeout:120000,windowsHide:true}));
check(v.checksFailed===0&&v.lifecycleSourceBound===true&&
  v.hardenedNativeSha256===s.nativeSourceSha256,
  "W17 native/Task source hashes changed");
check(s.sourceStage===stage &&
  s.stageReceiptSha256===digest(join(stage,"candidate-stage.json"))&&
  s.sourceCommit==="2589c9c7ffddbdcc2206b50d48a37abc0a2257d3",
  "W17 candidate source provenance mismatch");
check(Object.entries(v.lifecycleSourceInputSha256).every(([k,val])=>s.taskLifecycleInputs[k]===val),
  "Task lifecycle source provenance mismatched");
const app=join(stage,"src-tauri/target/release/task.exe");
const mcp=join(stage,"agent-mcp/target/release/task-mcp.exe");
const external=join(stage,"src-tauri/binaries/task-mcp-x86_64-pc-windows-msvc.exe");
check([app,mcp,external].every(existsSync),"release app/MCP pair or externalBin missing");
const currentTaskSha256=digest(app);
const taskRecompiledByBundle=currentTaskSha256!==s.sourceTaskExeSha256;
const expectedIsolatedNsis=join(stage,
  "src-tauri/target/release/bundle/nsis/Task_0.1.0_x64-setup.exe");
// Tauri rebuilds the main executable when producing an NSIS bundle; the
// pre-bundle Task SHA in the source-matched pair receipt is intentionally
// immutable. A changed Task hash MUST be independently compared to bytes
// extracted from the actual NSIS package; this checker never self-attests
// that new executable to be equivalent to the source receipt.
check(s.sourceTaskExecutable===app&&
  (!taskRecompiledByBundle||existsSync(expectedIsolatedNsis)),
  "Task release binary changed without an actual staged NSIS bundle");
check(s.sourceMcpExecutable===mcp&&s.sourceMcpExeSha256===digest(mcp)&&
  s.stagedExternalBin===external&&s.stagedExternalBinSha256===digest(external)&&
  digest(external)===digest(mcp),
  "Tauri externalBin is not exactly the compiled W17 MCP byte sequence");
const historical=verifyPriorSidecar(stage,s,digest(mcp));
check(s.releaseConfigSha256===digest(join(stage,"src-tauri/tauri.release.conf.json")),
  "NSIS externalBin configuration modified after sidecar staging");
console.log(JSON.stringify({
  verdict:"ISOLATED_EXACT_W17_TASK_MCP_PAIR_VERIFIED_NOT_INSTALLER_CERTIFIED",
  releaseCertified:false,nativeSourceSha256:s.nativeSourceSha256,
  originalTaskSha256:s.sourceTaskExeSha256,
  currentTaskSha256,taskRecompiledByBundle,
  currentTaskRequiresEmbeddedArchiveComparison:taskRecompiledByBundle,
  mcpSha256:s.sourceMcpExeSha256,
  exactStagedSidecarEquality:true,
  ...historical,
  stage
},null,2));
