#!/usr/bin/env node
/**
 * Construct a SOURCE-PINNED, release-binary, 1,000+ sample/arm/workload
 * Task × VectorIPC frozen benchmark contract.
 *
 * No builds or promotion happen here. Missing binaries FAIL CLOSED.
 * Use -Repetitions 5 in bench-vectoripc-native-parity.ps1: its ABBA
 * sequence runs each arm twice per cycle, and the 100-request blocks
 * therefore produce 1,000 samples per arm per workload.
 *
 * Deliberately separate from the 30/20-request historical W17 contract.
 * Does NOT assert that release build provenance was independently audited.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, realpathSync, lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const argv=process.argv.slice(2);
function opt(name){
  const i=argv.indexOf(name);
  if(i<0||!argv[i+1]||argv[i+1].startsWith("--"))throw Error(name+" requires a path");
  return resolve(argv[i+1]);
}
const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
const sha=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const json=path=>JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,""));
const stage=realpathSync(opt("--stage")),out=opt("--out");
assert(!existsSync(out),"output already exists; refusing to overwrite benchmark provenance");
const receiptPath=join(stage,"candidate-stage.json"),receipt=json(receiptPath);
const requiredCommit="2589c9c7ffddbdcc2206b50d48a37abc0a2257d3";
const requiredNativeSha="f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a";
assert(receipt.status==="EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE" &&
  receipt.sourceCommit===requiredCommit && receipt.hardenedNativeSha256===requiredNativeSha &&
  receipt.shippingUnchanged===true,
  "stage is not the immutable non-shipping W17 source");
const verifier=jsonFromChild(join(root,"scripts/verify-vectoripc-w17-stage.mjs"));
function jsonFromChild(script){
  return JSON.parse(execFileSync(process.execPath,[script,"--stage",stage],
    {cwd:root,encoding:"utf8",timeout:120000,windowsHide:true}));
}
assert(verifier.checksPassed>=31 && verifier.checksFailed===0 &&
  verifier.releaseCertified===false && verifier.hardenedNativeSha256===requiredNativeSha,
  "W17 stage verifier failed");
const fixture=join(stage,"src-tauri/target/release/task-vectoripc-fixture.exe");
const mcp=join(stage,"agent-mcp/target/release/task-mcp.exe");
for(const bin of [fixture,mcp]) {
  assert(existsSync(bin),"missing RELEASE binary; build pinned W17 first: "+bin);
  assert(lstatSync(bin).isFile() && lstatSync(bin).size>0,"empty or non-regular release binary: "+bin);
  assert(realpathSync(bin).toLowerCase()===bin.toLowerCase(),
    "release binary must not resolve through symlinks or redirects");
}
const historical=join(root,"docs/coordination/vectoripc/wave17-frozen-contract.json");
const base=json(historical);
assert(base.schema==="vectoripc-parity-fixture/1" &&
  base.dataset?.equalityMode==="frozen" && base.workloads?.length===4 &&
  base.candidateProvenance?.sourceCommit===requiredCommit &&
  base.candidateProvenance?.nativeSha256===requiredNativeSha &&
  base.candidateProvenance?.stageReceiptSha256===sha(receiptPath),
  "historical W17 frozen contract differs from verified source");
const oracle=join(root,"docs/coordination/vectoripc/integration-wave11-frozen-expected.json");
assert(base.dataset.fingerprint===sha(oracle),"frozen oracle changed");
const sampleCount=100, requiredRepetitions=5;
for(const mode of ["legacy","vectoripc"]) {
  const cfg=base.modes[mode];
  assert(cfg.server?.argv?.[0] && cfg.env?.BENCH_MCP_EXE,"missing source contract mode");
  cfg.server.argv[0]=fixture;
  cfg.env.BENCH_MCP_EXE=mcp;
}
for(const w of base.workloads){
  assert(w.params?.benchEquality==="frozen" && w.params.benchVolatileKeys?.length===0 &&
    w.params.benchExpectedDigests?.length===w.count &&
    new Set(w.params.benchExpectedDigests).size===1,
    "frozen workload contains mismatched or volatile expected digests");
  w.params.benchExpectedDigests=Array(sampleCount).fill(w.params.benchExpectedDigests[0]);
  w.count=sampleCount;
}
base.composition="Immutable W17 hardened native source, release-target Task fixture and MCP client, frozen exact Task Monitor. Experimental SOURCE only; build authenticity and installer not independently attested.";
base.candidateProvenance={
  ...base.candidateProvenance,
  fixtureExeSha256:sha(fixture),mcpExeSha256:sha(mcp),
  stageReceiptSha256:sha(receiptPath),
  driverSha256:sha(join(root,"scripts/bench-vectoripc-native-parity-driver.mjs")),
  holderSha256:sha(join(root,"scripts/bench-vectoripc-engaged-hold.mjs")),
  qualificationHarnessSha256:sha(join(root,"scripts/bench-vectoripc-native-parity.ps1")),
  releaseOptimizedPaths:true,releaseBuildIndependentlyAttested:false,
  lifecycleSourceBound:verifier.lifecycleSourceBound===true,
  lifecycleSourceInputSha256:verifier.lifecycleSourceInputSha256,
  performancePolicy:"task-vectoripc-performance-acceptance/2"
};
base.performancePlan={
  schema:"task-vectoripc-release-quality-plan/1",
  minimumRepetitions:requiredRepetitions,
  blocksPerModePerWorkload:requiredRepetitions*2,
  samplesPerBlock:sampleCount,
  targetSamplesPerModePerWorkload:sampleCount*requiredRepetitions*2,
  pairedOrder:"ABBA",
  sourceStatus:"EXPERIMENTAL_NON_SHIPPING_NOT_CERTIFIED",
  independentReleaseBuildAttestationRequired:true,
  quietHostAndCPUAllocationEvidenceRequired:true,
  note:"After five ABBA cycles: use pooled p99 from raw latencies, not 100-sample block p99, and independently review cycle stability. Nothing here signs or promotes the source."
};
writeFileSync(out,JSON.stringify(base,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({
  path:out,sourceCommit:requiredCommit,nativeSha256:requiredNativeSha,
  fixtureExeSha256:base.candidateProvenance.fixtureExeSha256,
  mcpExeSha256:base.candidateProvenance.mcpExeSha256,
  samplesPerArmPerWorkload:sampleCount*requiredRepetitions*2,
  releaseCertified:false,requiresIndependentAttestation:true
},null,2));
