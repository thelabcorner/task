#!/usr/bin/env node
/**
 * Prepare a non-shipping LIVE normalized Task Monitor + real MCP benchmark
 * for the pinned W16 completion-bounds source. Unlike frozen oracle runs,
 * volatile Monitor fields are never claimed byte-identical.
 *
 * node scripts/prepare-vectoripc-bounded-live-parity.mjs
 *   --stage W:\Dev\task-vipc-014-tPwDgm --out <new-live-contract.json>
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const scripts=join(root,"scripts");
const argv=process.argv.slice(2);
function opt(name) {
  const idx=argv.indexOf(name);
  if(idx<0 || !argv[idx+1] || argv[idx+1].startsWith("--"))
    throw Error(name+" requires an argument");
  return resolve(argv[idx+1]);
}
const stage=opt("--stage"),out=opt("--out");
if (existsSync(out)) throw Error("output already exists; refusing overwrite");
const sha=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const json=p=>JSON.parse(readFileSync(p,"utf8").replace(/^\uFEFF/,""));
const check=(ok,message)=>{if(!ok)throw Error(message);};
const verified=JSON.parse(execFileSync(process.execPath,[
  join(scripts,"verify-vectoripc-w16-stage.mjs"),"--stage",stage
],{cwd:root,encoding:"utf8"}));
check(verified.checksPassed===31 && verified.checksFailed===0 &&
      verified.releaseCertified===false &&
      verified.hardenedNativeSha256===
       "02231a5afd6f7081156652657334aba0dfba43ccd798e3e86ae2d6ef6a508b37",
      "W16 stage source integrity failed");
const receipt=join(stage,"candidate-stage.json");
const fixture=join(stage,"src-tauri/target/debug/task-vectoripc-fixture.exe");
const client=join(stage,"agent-mcp/target/debug/task-mcp.exe");
const driver=join(scripts,"bench-vectoripc-native-parity-driver.mjs");
const holder=join(scripts,"bench-vectoripc-engaged-hold.mjs");
const harness=join(scripts,"bench-vectoripc-native-parity.ps1");
for(const path of [receipt,fixture,client,driver,holder,harness])
  check(existsSync(path),"missing W16 evidence input "+path);
const base=json(join(root,"docs/coordination/vectoripc/performance-fixture-contract.live-smoke.json"));
check(base.schema==="vectoripc-parity-fixture/1" &&
  base.dataset?.equalityMode==="normalized" &&
  base.dataset?.volatileFields?.length>0 &&
  base.workloads?.length===2 &&
  base.workloads.every(w=>!w.params?.benchExpectedDigests),
  "LIVE template has been changed into a frozen or unexpected contract");
base.client.argv[1]=driver;
for(const mode of ["legacy","vectoripc"]) {
  const cfg=base.modes[mode];
  cfg.server.argv[0]=fixture;
  cfg.env={...cfg.env,BENCH_MCP_EXE:client};
  check(base.idle.hold[mode].kind==="engaged-mcp",
    "expected real authenticated MCP session topology");
  base.idle.hold[mode].argv[1]=holder;
}
base.composition="W16 exact compiled candidate, real Task Monitor and AgentAccess; LIVE normalized separate-process MCP conformance, NEVER frozen equality or production release";
base.candidateProvenance={
  status:"EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE",
  sourceCommit:"940d7ce8c8487c655b66c8a504c85206a5802814",
  candidateBaseCommit:"ed040a3863985b13ce25989210472b4cab96bea7",
  stageVersion:"0.1.4",shippingVersion:"0.1.3",shippingUnchanged:true,
  nativeSha256:verified.hardenedNativeSha256,
  stageReceiptSha256:sha(receipt),
  fixtureExeSha256:sha(fixture),mcpExeSha256:sha(client),
  driverSha256:sha(driver),holderSha256:sha(holder),
  qualificationHarnessSha256:sha(harness),phaseTimingEnabled:false
};
writeFileSync(out,JSON.stringify(base,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({contract:out,workloads:base.workloads.map(w=>w.label),
  candidateNativeSha256:verified.hardenedNativeSha256,
  equalityMode:"normalized",exactFrozenEqualityClaim:false,
  releaseCertified:false},null,2));
