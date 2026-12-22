#!/usr/bin/env node
// Generate a non-shipping parity fixture contract for a pinned, isolated
// candidate stage. Never run/ship the candidate from this generator.
// Call: node scripts/prepare-vectoripc-candidate-parity.mjs
//   --stage <isolated stage> [--out <unused json file>]
import {createHash} from "node:crypto";
import {existsSync, lstatSync, realpathSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join, resolve, isAbsolute} from "node:path";
import {fileURLToPath} from "node:url";
import {tmpdir} from "node:os";

const root=resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scriptDir=join(root,"scripts");
const args=process.argv.slice(2);
function option(name) {
  const i=args.indexOf(name);
  if(i<0)return null;
  if(!args[i+1] || args[i+1].startsWith("--"))throw Error(name+" requires path");
  return resolve(args[i+1]);
}
function check(condition,message){if(!condition)throw Error(message);}
function file(p,label) {
  check(existsSync(p) && lstatSync(p).isFile(),label+" missing: "+p);
  return p;
}
function hash(b){return createHash("sha256").update(b).digest("hex");}
function json(p){return JSON.parse(readFileSync(p,"utf8").replace(/^\uFEFF/,""));}
function samePath(a,b){return realpathSync(a).toLowerCase()===realpathSync(b).toLowerCase();}
function safeRel(rel){
  return typeof rel==="string" && !isAbsolute(rel) &&
    !rel.includes("\\") && !rel.includes(":") &&
    rel.split("/").every(s=>s && s!=="." && s!=="..");
}
const stage=option("--stage");
check(stage && existsSync(stage) && lstatSync(stage).isDirectory(),
  "--stage must specify an existing isolated source snapshot");
check(!samePath(stage,root),"shipping Task source cannot be candidate stage");
const receipt=json(file(join(stage,"candidate-stage.json"),"stage receipt"));
const commit="ed040a3863985b13ce25989210472b4cab96bea7";
check(receipt.schema==="task-vectoripc-isolated-stage/1" &&
  receipt.upstreamCommit===commit && receipt.version==="0.1.4" &&
  receipt.shippingVersion==="0.1.3" && receipt.shippingModified===false &&
  samePath(stage,receipt.stage),"stage source identity/version mismatch");
const expected=new Map([
  ["src/platform/win/vipc_win_pipe.c","0ed3fb02dce683bf9f645dac5ca024a20a8af57ec7a31d2773f8a17048d49727"],
  ["include/vectoripc/vipc.h","c89f57e50396eb5a594332e2a6db65545799a5e491a8e8d3f33e6cd51d437441"]
]);
check(Array.isArray(receipt.blobs) && receipt.blobs.length===7,
  "candidate must carry seven source-digested vendor assets");
for(const blob of receipt.blobs) {
  check(blob && safeRel(blob.rel),"unsafe candidate vendor relative path");
  const p=file(join(stage,"crates","vectoripc-sys","vendor",blob.rel),"candidate native");
  check(hash(readFileSync(p))===blob.sha256,"candidate native digest mismatch: "+blob.rel);
  if(expected.has(blob.rel))
    check(expected.get(blob.rel)===blob.sha256,"candidate reviewed source changed: "+blob.rel);
}
check(Array.isArray(receipt.taskInputs) && receipt.taskInputs.length>=5,
  "stage Task source input receipts missing");
for(const entry of receipt.taskInputs) {
  check(safeRel(entry.rel),"unsafe Task receipt path");
  const p=file(join(stage,entry.rel),"Task stage input");
  check(hash(readFileSync(p))===entry.sha256,"staged Task input drift: "+entry.rel);
}
const shipping=join(root,"crates","vectoripc-sys","vendor");
const original=readFileSync(file(join(shipping,"MANIFEST.sha256"),"shipping source manifest"),"utf8");
const entries=original.split(/\r?\n/).map(x=>/^([a-f0-9]{64})  (.+)$/.exec(x)).filter(Boolean);
check(entries.length===7,"shipping inventory changed");
for(const [,digest,rel] of entries) {
  check(safeRel(rel),"unsafe shipping manifest path");
  const p=file(join(shipping,rel),"shipping source");
  check(hash(readFileSync(p))===digest,"shipping vendor drift: "+rel);
}
check(entries.some(([,digest,rel])=>rel==="src/platform/win/vipc_win_pipe.c" &&
  digest==="d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee"),
  "Task pinned v0.1.3 native source changed");

const fixture=file(join(stage,"src-tauri","target","debug","task-vectoripc-fixture.exe"),"candidate Task fixture binary");
const mcp=file(join(stage,"agent-mcp","target","debug","task-mcp.exe"),"candidate Task MCP client binary");
const fixtureSha=hash(readFileSync(fixture)),mcpSha=hash(readFileSync(mcp));
const base=json(file(join(root,"docs","coordination","vectoripc",
  "performance-fixture-contract.live-smoke.json"),"live smoke contract"));
check(base.schema==="vectoripc-parity-fixture/1" &&
  base.dataset.equalityMode==="normalized" &&
  base.fixtureKind==="headless-process-fixture",
  "benchmark must remain a LIVE non-frozen smoke");
const contract=structuredClone(base);
const clientScript=file(join(scriptDir,"bench-vectoripc-native-parity-driver.mjs"),"MCP stdio driver");
const holdScript=file(join(scriptDir,"bench-vectoripc-engaged-hold.mjs"),"authenticated MCP holder");
check(contract.client.argv[0]==="node" &&
  contract.client.argv[1].includes("bench-vectoripc-native-parity-driver.mjs"),
  "unexpected client argv shape");
contract.client.argv[1]=clientScript;
for(const mode of ["legacy","vectoripc"]) {
  const server=contract.modes[mode].server;
  check(server.argv[0].endsWith("task-vectoripc-fixture.exe"),"unexpected server argv");
  server.argv[0]=fixture;
  contract.modes[mode].env={...contract.modes[mode].env,BENCH_MCP_EXE:mcp};
  const hold=contract.idle.hold[mode];
  check(hold.kind==="engaged-mcp" &&
    hold.argv[1].includes("bench-vectoripc-engaged-hold.mjs"),
    "candidate cannot bypass engaged-client proof");
  hold.argv[1]=holdScript;
}
contract.composition="Candidate 0.1.4 isolated Task Monitor and AgentAccess with staged task-mcp; LIVE normalized conformance only. NOT official upstream release or production Task.";
contract.candidateProvenance={
  status:"LOCAL_CANDIDATE_ONLY_NO_RELEASE",sourceCommit:commit,
  stageVersion:"0.1.4",shippingVersion:"0.1.3",shippingUnchanged:true,
  nativeSha256:expected.get("src/platform/win/vipc_win_pipe.c"),
  headerSha256:expected.get("include/vectoripc/vipc.h"),
  fixtureExeSha256:fixtureSha,mcpExeSha256:mcpSha
};
const target=option("--out")??join(tmpdir(),"task-vipc-candidate-parity-"+process.pid+".json");
check(!existsSync(target),"will not overwrite candidate parity contract");
writeFileSync(target,JSON.stringify(contract,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({
  contract:target,sourceCommit:commit,candidateVersion:"0.1.4",
  officialRelease:false,shippingVersion:"0.1.3",shippingModified:false,
  fixtureSha256:fixtureSha,mcpSha256:mcpSha,crossTransportEquality:"UNVERIFIED",
  result:"prepared only; no binaries launched"
},null,2));
