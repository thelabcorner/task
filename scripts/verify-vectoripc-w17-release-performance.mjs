#!/usr/bin/env node
/**
 * Trust-bound experimental W17 release-binary B6 attestation.
 * No network, no builds, no installer or native vendor modification.
 *
 * Proves local release-path executable SHA256, immutable W17 native source,
 * 5-cycle 100-sample ABBA frozen Task response hashes, and independent raw
 * performance arithmetic. Does NOT prove official upstream release, Cargo
 * build command-line authenticity, quiet host, shipped Tauri app, CPU /
 * allocator or full production resource controls.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateFrozenPerformance } from "./vectoripc-performance-policy.mjs";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const EXPECTED_COMMIT="2589c9c7ffddbdcc2206b50d48a37abc0a2257d3";
const EXPECTED_NATIVE="f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a";
const SHIPPING_NATIVE="d387773a6ff510a866d5d4c3c1c768de4e7b19b359c67a8d161664aeb4def1ee";
const WORKLOADS={
  status:"status",
  "findProcesses-proc-01":"findProcesses proc-01",
  "inspectProcess-5119":"inspectProcess pid5119",
  "recentHistory-1":"recentHistory limit1"
};
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const hash=p=>sha(readFileSync(p));
const json=p=>JSON.parse(readFileSync(p,"utf8").replace(/^\uFEFF/,""));
const check=(assertion,message)=>{if(!assertion)throw Error(message);};
const norm=p=>realpathSync(p).toLowerCase();
const option=(argv,name)=>{
  const i=argv.indexOf(name);
  check(i>=0&&argv[i+1]&&!argv[i+1].startsWith("--"),"missing "+name);
  return resolve(argv[i+1]);
};
export function verifyW17ReleasePerformance({stage,contractPath,resultPath}) {
  stage=realpathSync(stage);
  contractPath=resolve(contractPath); resultPath=resolve(resultPath);
  check(norm(stage)!==norm(root),"production Task checkout is not an isolated W17 stage");
  const receiptPath=join(stage,"candidate-stage.json");
  const receipt=json(receiptPath);
  const verified=JSON.parse(execFileSync(process.execPath,[
    join(root,"scripts/verify-vectoripc-w17-stage.mjs"),"--stage",stage],
  {cwd:root,encoding:"utf8",timeout:120000,windowsHide:true}));
  check(verified.checksPassed===31 && verified.checksFailed===0 &&
    verified.releaseCertified===false &&
    verified.hardenedNativeSha256===EXPECTED_NATIVE,
    "W17 experimental stage verifier rejected source or vendor");
  check(receipt.sourceCommit===EXPECTED_COMMIT &&
    receipt.hardenedNativeSha256===EXPECTED_NATIVE &&
    receipt.status==="EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE" &&
    receipt.shippingVersion==="0.1.3"&&receipt.shippingUnchanged===true,
    "stage receipt not committed W17 experimental source");
  const candidateC=join(stage,"crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c");
  const shippingC=join(root,"crates/vectoripc-sys/vendor/src/platform/win/vipc_win_pipe.c");
  check(hash(candidateC)===EXPECTED_NATIVE && hash(shippingC)===SHIPPING_NATIVE,
    "native source identity or unchanged shipping vendor falsified");
  const fixture=join(stage,"src-tauri/target/release/task-vectoripc-fixture.exe");
  const mcp=join(stage,"agent-mcp/target/release/task-mcp.exe");
  for(const exe of [fixture,mcp]){
    check(existsSync(exe)&&norm(exe)===exe.toLowerCase(),
      "required W17 release-path binary missing or redirected: "+exe);
  }
  const oraclePath=join(root,"docs/coordination/vectoripc/integration-wave11-frozen-expected.json");
  const oracle=json(oraclePath);
  check(oracle.schema==="task-vectoripc-frozen-expected/1" &&
    Object.values(oracle.expectedDigestsSha256).every(x=>/^[a-f0-9]{64}$/.test(x)),
    "frozen oracle invalid");
  const contract=json(contractPath),result=json(resultPath);
  const prov=contract.candidateProvenance;
  const counts={};
  check(contract.schema==="vectoripc-parity-fixture/1" &&
    contract.dataset?.equalityMode==="frozen" &&
    contract.dataset?.fingerprint===hash(oraclePath) &&
    contract.performancePlan?.minimumRepetitions===5 &&
    contract.performancePlan?.targetSamplesPerModePerWorkload===1000 &&
    contract.performancePlan?.sourceStatus==="EXPERIMENTAL_NON_SHIPPING_NOT_CERTIFIED" &&
    contract.performancePlan?.independentReleaseBuildAttestationRequired===true,
    "release-quality frozen contract malformed or not opt-in non-shipping");
  check(prov?.sourceCommit===EXPECTED_COMMIT &&
    prov?.nativeSha256===EXPECTED_NATIVE &&
    prov?.status===receipt.status &&
    prov?.stageReceiptSha256===hash(receiptPath) &&
    prov?.fixtureExeSha256===hash(fixture) && prov?.mcpExeSha256===hash(mcp) &&
    prov?.releaseOptimizedPaths===true &&
    prov?.releaseBuildIndependentlyAttested===false &&
    prov?.qualificationHarnessSha256===hash(join(root,"scripts/bench-vectoripc-native-parity.ps1")) &&
    prov?.driverSha256===hash(join(root,"scripts/bench-vectoripc-native-parity-driver.mjs")) &&
    prov?.holderSha256===hash(join(root,"scripts/bench-vectoripc-engaged-hold.mjs")),
    "release executable or benchmark source SHA256 does not match pinned contract");
  for(const mode of ["legacy","vectoripc"]){
    const cfg=contract.modes?.[mode];
    check(cfg?.server?.argv?.[0]===fixture &&
      cfg?.env?.BENCH_MCP_EXE===mcp &&
      !cfg.env?.TASK_MCP_TOKEN &&
      cfg.server.argv.includes(mode) &&
      cfg.server.argv.includes("frozen"),
      mode+" mode is not configured for the exact candidate release binaries");
  }
  const labels=Object.keys(WORKLOADS);
  check(contract.workloads?.length===labels.length &&
    labels.every(label=>contract.workloads.some(w=>w.label===label)),
    "release frozen contract does not contain all required Task workloads");
  for(const label of labels){
    const w=contract.workloads.find(w=>w.label===label);
    const expectedDigest=oracle.expectedDigestsSha256[WORKLOADS[label]];
    check(w.count===100 && w.params?.benchEquality==="frozen" &&
      w.params?.benchVolatileKeys?.length===0 &&
      w.params?.benchExpectedDigests?.length===100 &&
      w.params.benchExpectedDigests.every(d=>d===expectedDigest),
      label+" sample request or frozen oracle changed");
    counts[label]=w.count;
  }
  check(result.schema==="vectoripc-parity-performance/1" &&
    result.correctnessGatePass===true &&
    result.crossTransportResponseEqualityVerified===true &&
    result.contract?.sha256===hash(contractPath) &&
    norm(result.contract.path)===norm(contractPath) &&
    result.contract.repetitions===5 &&
    result.contract.datasetEqualityMode==="frozen" &&
    Array.isArray(result.failures)&&result.failures.length===0 &&
    result.runs?.length===80,
    "bench artifact lacks 5-cycle ABBA source, exact equality or correctness");
  let exactSamples=0;
  for(const mode of ["legacy","vectoripc"])for(const label of labels){
    const expectedDigest=oracle.expectedDigestsSha256[WORKLOADS[label]];
    const blocks=result.runs.filter(r=>r.mode===mode&&r.label===label);
    check(blocks.length===10 && new Set(blocks.map(r=>r.cycle)).size===5,
      mode+"/"+label+" has incomplete ABBA cycles");
    for(const r of blocks){
      check(r.correct===true&&r.timedOut===false&&r.exitCode===0 &&
        r.parityClaim==="exact-frozen" &&
        r.driverSuccessCount===100 &&
        r.driverTypedErrorCount===0&&r.driverMalformedCount===0 &&
        (r.driverInvariantFailures==null||
          Object.keys(r.driverInvariantFailures).length===0) &&
        r.driverSampleDigests?.length===100 &&
        r.driverSampleDigests.every(d=>d===expectedDigest),
        mode+"/"+label+" has incomplete or forged exact frozen response samples");
      exactSamples+=100;
    }
  }
  check(exactSamples===8000,"expected 8,000 exact response samples");
  const performance=evaluateFrozenPerformance(result,{
    evidenceBound:true,releaseEvidenceVerified:false,
    expectedSamplesByWorkload:counts
  });
  check(performance.integrityPass===true,"recomputed raw 5-cycle timing failed evidence integrity");
  return {
    schema:"task-vectoripc-w17-release-exploratory-verification/1",
    verdict:performance.provisionalPass?"SOURCE_BOUND_PROVISIONAL_PASS_NOT_RELEASE_CERTIFIED":
      "SOURCE_BOUND_PROVISIONAL_FAIL_NOT_RELEASE_CERTIFIED",
    releaseCertified:false,
    shippingVendorModified:false,
    actualAppVerified:false,
    upstreamReleaseRatified:false,
    releaseBuildIndependentlyAttested:false,
    productionQuietHostCertified:false,
    sourceBound:true,
    exactSamplesVerified:exactSamples,
    verification:{
      stage,sourceCommit:EXPECTED_COMMIT,nativeSourceSha256:EXPECTED_NATIVE,
      shippingSourceSha256:SHIPPING_NATIVE,
      fixtureExecutableSha256:hash(fixture),mcpExecutableSha256:hash(mcp),
      contractSha256:hash(contractPath),resultSha256:hash(resultPath),
      policySourceSha256:hash(join(root,"scripts/vectoripc-performance-policy.mjs")),
      attestorSourceSha256:hash(fileURLToPath(import.meta.url))
    },
    performance,
    conditionsToClose:[
      "Quiet-host independent release-binary source and build recipe provenance",
      "Same-source contemporaneous LIVE normalized Task workloads",
      "Long-run CPU, client+server allocation counts, memory and p99 resource envelopes",
      "Four-client saturation plus H5/H6 and real Task WebView2 app E2E",
      "Ratified native upstream version/tag, vendor promotion and Task hosted CI/installer"
    ]
  };
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try {
    const argv=process.argv.slice(2);
    const out=option(argv,"--out");
    check(!existsSync(out),"refuse to overwrite previously minted source-bound attestation");
    const report=verifyW17ReleasePerformance({
      stage:option(argv,"--stage"),
      contractPath:option(argv,"--contract"),
      resultPath:option(argv,"--result")
    });
    writeFileSync(out,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
    console.log(JSON.stringify({
      path:out,verdict:report.verdict,verifiedSamples:report.exactSamplesVerified,
      integrity:report.performance.integrityPass,
      provisional:report.performance.provisionalPass,
      cycleStable:report.performance.cycleStable,
      releaseCertified:false
    },null,2));
  }catch(error){console.error(String(error));process.exitCode=1;}
}
