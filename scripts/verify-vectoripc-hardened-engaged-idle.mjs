#!/usr/bin/env node
// Independent post-hoc authentication and sustained-session evidence verifier.
// Only qualifies the headless Task fixture; DOES NOT certify a hosted app.
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
const args=process.argv.slice(2);
const option=name=>{
  const i=args.indexOf(name);
  if(i<0 || !args[i+1]) throw Error(name+" required");
  return resolve(args[i+1]);
};
const requireThat=(ok,why)=>{if(!ok)throw Error("REJECTED: "+why);};
const sha=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const json=p=>JSON.parse(readFileSync(p,"utf8").replace(/^\uFEFF/,""));
const cpath=option("--contract"),rpath=option("--result"),out=option("--out");
requireThat(!existsSync(out),"output already exists");
const c=json(cpath),r=json(rpath);
const acceptedSources = new Map([
  ["05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76", null],
  ["34971616ec93c03b888fa8c45da083d5f7a6d2e46da44c4bbbfed41bc528dc51",
    "W14_CHANNEL_OWNED_IO_STAGING_AND_POST_BUSY_POISON_GATES"],
  ["19587dff6f65071b5ed47595603450f2dfab8ae2611a4a942984bc2a34e5d88a",
    "W15_BOUNDED_GEOMETRIC_STAGING_PREFLIGHT_OOM"],
  ["02231a5afd6f7081156652657334aba0dfba43ccd798e3e86ae2d6ef6a508b37",
    "W16_COMPLETION_BOUNDS_AND_HEADER_PREFLIGHT"],
  ["f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a",
    "W17_SETTLED_COMPLETION_FAIL_CLOSED"]
]);
requireThat(c.schema==="vectoripc-parity-fixture/1" && c.dataset?.equalityMode==="frozen" &&
  ["EXPERIMENTAL_UNCOMMITTED_NOT_UPSTREAM_RELEASE",
    "EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE"].includes(c.candidateProvenance?.status) &&
  acceptedSources.has(c.candidateProvenance.nativeSha256),
  "not a known hardened frozen candidate");
requireThat(r.schema==="vectoripc-parity-performance/1" && r.correctnessGatePass===true &&
  r.crossTransportResponseEqualityVerified===true &&
  Array.isArray(r.failures) && r.failures.length===0,
  "incorrect run or unverified exact parity");
requireThat(r.contract.sha256===sha(cpath) &&
  r.contract.repetitions>=1 && r.contract.datasetEqualityMode==="frozen" &&
  r.contract.fixtureTopology==="separate-server-and-client-processes",
  "mismatched contract or fixture topology");
// Correlate the test evidence to the exact compiled fixture/client and
// native stage. An old contract cannot certify newly modified scripts.
const fixture=c.modes?.legacy?.server?.argv?.[0];
const client=c.modes?.legacy?.env?.BENCH_MCP_EXE;
requireThat(fixture && fixture===c.modes?.vectoripc?.server?.argv?.[0] &&
  client && client===c.modes?.vectoripc?.env?.BENCH_MCP_EXE &&
  existsSync(fixture) && existsSync(client) &&
  sha(fixture)===c.candidateProvenance.fixtureExeSha256 &&
  sha(client)===c.candidateProvenance.mcpExeSha256,"executable drift");
const root=resolve(dirname(fixture),"../../..");
const receipt=json(join(root,"candidate-stage.json"));
requireThat((receipt.hardeningKind??null)===
  acceptedSources.get(c.candidateProvenance.nativeSha256),
  "hardening kind and candidate source hash disagree");
requireThat(c.candidateProvenance.status===receipt.status &&
  c.candidateProvenance.sourceCommit===
    (receipt.sourceCommit??receipt.basedOnUpstreamCommit) &&
  (receipt.sourceCommit===undefined ||
    c.candidateProvenance.candidateBaseCommit===receipt.basedOnUpstreamCommit),
  "contract claims incorrect committed source or base commit");
requireThat(sha(join(root,"candidate-stage.json"))===c.candidateProvenance.stageReceiptSha256 &&
  sha(join(root,"crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c"))===
    c.candidateProvenance.nativeSha256,"stage receipt or native source drift");
const scriptsRoot=dirname(fileURLToPath(import.meta.url));
for(const [name,key] of [
  ["bench-vectoripc-native-parity-driver.mjs","driverSha256"],
  ["bench-vectoripc-engaged-hold.mjs","holderSha256"],
  ["bench-vectoripc-native-parity.ps1","qualificationHarnessSha256"]
]) requireThat(sha(join(scriptsRoot,name))===c.candidateProvenance[key],
  "qualification script drift: "+name);
requireThat(r.idleSecondsRequested>=300 &&
  Array.isArray(r.idleResults) && r.idleResults.length===2,
  "both real >=300-second transport holds required");
requireThat(Array.isArray(r.runs) &&
  r.runs.length===r.contract.repetitions*4*c.workloads.length &&
  r.runs.every(x=>x.correct===true && x.parityClaim==="exact-frozen" &&
    x.exitCode===0 && x.timedOut===false),
  "ABBA workload correctness or completeness missing");
for(const run of r.runs) {
  const workload=c.workloads.find(w=>w.op===run.op && w.label===run.label);
  requireThat(workload && Array.isArray(run.driverSampleDigests) &&
    run.driverSampleDigests.length===workload.count &&
    run.driverSampleDigests.every((digest,i)=>digest===workload.params.benchExpectedDigests[i]),
    "exact frozen per-sample equality missing for "+run.label);
}
const modes=new Set();
const holds=[];
for(const item of r.idleResults) {
  requireThat(["legacy","vectoripc"].includes(item.mode) && !modes.has(item.mode),
    "duplicate or unknown transport");
  modes.add(item.mode);
  const hold=c.idle?.hold?.[item.mode];
  requireThat(hold?.kind==="engaged-mcp" &&
    item.kind==="engaged-mcp" && item.engagedAuthenticated===true &&
    item.qualifying===true && item.requestedSeconds>=300 && item.wallMs>=300000,
    item.mode+" did not complete authentic engaged hold");
  requireThat(item.heartbeatIntervalMs===hold.intervalMs &&
    item.heartbeatIntervalMs>0 && item.heartbeatIntervalMs<=20000,
    item.mode+" heartbeat interval changed");
  const required=Math.max(2,Math.floor(1000*item.requestedSeconds/item.heartbeatIntervalMs)-2);
  requireThat(Number.isInteger(item.successfulHeartbeats) &&
    item.successfulHeartbeats>=required &&
    item.lastHeartbeatAgeMs>=0 &&
    item.lastHeartbeatAgeMs<=2*item.heartbeatIntervalMs+8000 &&
    item.maxHeartbeatAgeMs<=2*item.heartbeatIntervalMs+8000 &&
    item.proofReadFailures===0,
    item.mode+" heartbeat proof incomplete/stale/unreadable");
  requireThat(item.sampleCount>=Math.floor(item.requestedSeconds*.95) &&
    [item.serverCpuDeltaSec,item.holdCpuDeltaSec,item.mcpClientCpuDeltaSec,
      item.serverMaxWorkingSetBytes,item.serverMaxPrivateBytes,
      item.holdMaxWorkingSetBytes,item.holdMaxPrivateBytes,
      item.mcpClientMaxWorkingSetBytes].every(x=>Number.isFinite(x) && x>=0),
    item.mode+" resource sampling missing");
  holds.push({mode:item.mode,wallMs:item.wallMs,heartbeats:item.successfulHeartbeats,
    heartbeatIntervalMs:item.heartbeatIntervalMs,maxHeartbeatAgeMs:item.maxHeartbeatAgeMs,
    sampleCount:item.sampleCount,serverCpuSec:item.serverCpuDeltaSec,
    holderCpuSec:item.holdCpuDeltaSec,mcpCpuSec:item.mcpClientCpuDeltaSec,
    serverMaxWorkingSetBytes:item.serverMaxWorkingSetBytes,
    mcpMaxWorkingSetBytes:item.mcpClientMaxWorkingSetBytes});
}
const report={
  schema:"task-vectoripc-hardened-headless-idle-acceptance/1",
  verdict:"HEADLESS_SUSTAINED_AUTHENTICATION_VALIDATED_NOT_APP_RELEASE_CERTIFIED",
  releaseCertified:false,applicationLevel300sVerified:false,
  source:{contractPath:cpath,contractSha256:sha(cpath),resultPath:rpath,resultSha256:sha(rpath),
    nativeSha256:c.candidateProvenance.nativeSha256},
  holds,limits:[
    "Headless Task fixture plus real MCP stdio child, not the shipped Tauri/WebView application.",
    "Authenticated keepalives every interval are not zero-traffic channel idle.",
    "Source and binary build identity and upstream promotion require independent verification.",
    "H5/H6 shutdown deadlines and deliberate disconnect/recovery fault injection are separate gates."
  ]};
writeFileSync(out,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({out,holds,releaseCertified:false},null,2));
