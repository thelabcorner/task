#!/usr/bin/env node
/**
 * Prepare a LIVE real-Task dispatcher benchmark contract for the ISOLATED
 * uncommitted SRWLOCK hardening experiment. Refuses ordinary candidate and
 * shipping stages; does not build, launch Task, change a vendor pin or issue
 * an adoption verdict.
 *
 * node scripts/prepare-vectoripc-hardened-parity.mjs
 *   --stage W:\Dev\task-vipc-014-XXXX --out %TEMP%\test.json
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const scriptDir=join(root,"scripts");
const args=process.argv.slice(2);
function opt(name) {
  const i=args.indexOf(name);
  if(i<0||!args[i+1])throw Error(name+" path required");
  return resolve(args[i+1]);
}
function requireThat(condition,message){if(!condition)throw Error(message);}
const sha=b=>createHash("sha256").update(b).digest("hex");
const stage=opt("--stage"),out=opt("--out");
requireThat(!existsSync(out),"refusing to overwrite existing result/contract");
const verification=spawnSync(process.execPath,
  [join(scriptDir,"verify-vectoripc-hardened-stage.mjs"),"--stage",stage],
  {encoding:"utf8",cwd:root,timeout:30000});
requireThat(verification.status===0,
  "isolated hardening receipt rejected: "+(verification.stderr??"").slice(-600));
const source=json(join(root,"docs/coordination/vectoripc/performance-fixture-contract.live-smoke.json"));
function json(path){return JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,""));}
requireThat(source.schema==="vectoripc-parity-fixture/1" &&
  source.dataset.equalityMode==="normalized",
"benchmark contract must remain live/normalized (not frozen evidence)");
const contract=structuredClone(source);
const fixture=join(stage,"src-tauri/target/debug/task-vectoripc-fixture.exe");
const mcp=join(stage,"agent-mcp/target/debug/task-mcp.exe");
const driver=join(scriptDir,"bench-vectoripc-native-parity-driver.mjs");
const hold=join(scriptDir,"bench-vectoripc-engaged-hold.mjs");
for(const path of [fixture,mcp,driver,hold]){
  requireThat(existsSync(path),"missing real native test binary/driver: "+path);
}
requireThat(contract.client.argv[0]==="node", "unexpected MCP client launcher");
contract.client.argv[1]=driver;
for(const mode of ["legacy","vectoripc"]){
  contract.modes[mode].server.argv[0]=fixture;
  contract.modes[mode].env={
    ...contract.modes[mode].env,BENCH_MCP_EXE:mcp
  };
  requireThat(contract.idle.hold[mode].kind==="engaged-mcp",
    "real authenticated engaged hold required");
  contract.idle.hold[mode].argv[1]=hold;
}
contract.composition="W12 isolated uncommitted SRWLOCK handle-lifetime native hardening; REAL Task Monitor/AgentAccess and MCP; LIVE normalized conformance only; no upstream release, no frozen equality or production Task adoption.";
contract.hardeningProvenance={
  status:"UNCOMMITTED_EXPERIMENT_NO_RELEASE",
  sourceCommit:"ed040a3863985b13ce25989210472b4cab96bea7",
  nativeSha256:"05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76",
  TaskShippingVersion:"0.1.3",
  TaskShippingVendorUnchanged:true,
  hardeningStage:stage,
  fixtureExeSha256:sha(readFileSync(fixture)),
  mcpExeSha256:sha(readFileSync(mcp))
};
writeFileSync(out,JSON.stringify(contract,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({
  contract:out,stage,fixtureExeSha256:contract.hardeningProvenance.fixtureExeSha256,
  mcpExeSha256:contract.hardeningProvenance.mcpExeSha256,
  frozenEqualityVerified:false,releaseCertified:false,
  verdict:"isolated_real_Task_parity_contract_prepared"
},null,2));
