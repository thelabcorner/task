#!/usr/bin/env node
/**
 * Read-only replay verification of B4 Task × VectorIPC lifecycle attestation.
 * Does not spawn tests or mutate any sources. Returns nonzero on tampering,
 * missing logs, changed test binaries, changed stage source or fake release.
 */
import {createHash} from "node:crypto";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,realpathSync} from "node:fs";
import {resolve,dirname,join} from "node:path";
import {fileURLToPath} from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const h=x=>createHash("sha256").update(x).digest("hex");
const fileHash=p=>h(readFileSync(p));
const assert=(x,m)=>{if(!x)throw Error(m)};
const optional=(a,k)=>{const i=a.indexOf(k);assert(i>=0&&a[i+1]&&!a[i+1].startsWith("--"),"missing "+k);return resolve(a[i+1])};
const REQUIRED={
  "real-agent-access":{
    min:29,ignored:0,
    names:[
      "agent_bridge::tests::actual_agent_access_four_clients_fifth_fenced_and_token_rotated",
      "agent_bridge::tests::concurrent_stop_start_never_races_native_endpoint_release",
      "agent_bridge::tests::stale_generation_start_and_cleanup_cannot_revoke_new_listener",
      "agent_bridge::tests::production_adapter_dispatch_parity_over_pipe"
    ]},
  "native-server-integration":{
    min:5,ignored:0,
    names:["vectoripc_server::tests::capture_rejects_disabled_and_zero_generation"]},
  "native-fault-resilience":{
    min:84,ignored:1,
    names:[
      "resilience::fifth_request_never_dispatches_while_four_engaged_channels_hold_capacity",
      "resilience::abrupt_separate_server_process_death_never_silently_recovers_old_request",
      "h6_sla::bounded_inflight_dispatch_disable_under_3500ms_and_no_stale_reply",
      "h6_sla::h6_busy_partial_native_header_disable_stays_within_3500ms",
      "r1_deadline::staged_native_frame_and_slow_dispatch_share_one_three_second_deadline"
    ]},
};
export function verifyB4Evidence(reportPath){
  const report=JSON.parse(readFileSync(reportPath,"utf8").replace(/^\uFEFF/,""));
  assert(report.schema==="task-vectoripc-b4-lifecycle-source-bound/1"&&
    report.verdict==="EXPERIMENTAL_NATIVE_AND_TASK_LIFECYCLE_VERIFIED_NOT_APP_RELEASE" &&
    report.releaseCertified===false&&report.packagedAppE2E===false &&
    report.upstreamTagVerified===false&&report.hostedTaskCiVerified===false &&
    report.fullTestLogIncluded===true,
    "report incorrectly claims shipped or official certification");
  const stage=realpathSync(report.stage);
  assert(stage.toLowerCase()!==realpathSync(root).toLowerCase(),
    "B4 evidence points to shipping Task checkout");
  assert(fileHash(join(stage,"candidate-stage.json"))===report.stageReceiptSha256,
    "source receipt changed since B4 execution");
  assert(fileHash(join(root,"scripts/verify-vectoripc-w17-stage.mjs"))===
    report.stageVerifierSha256,"stage verifier source changed");
  assert(fileHash(join(root,"scripts/qualify-vectoripc-b4-lifecycle.mjs"))===
    report.lifecycleVerifierSha256,"B4 qualifier source changed");
  const verifier=JSON.parse(execFileSync(process.execPath,[
    join(root,"scripts/verify-vectoripc-w17-stage.mjs"),"--stage",stage
  ],{cwd:root,encoding:"utf8",timeout:120000,windowsHide:true}));
  assert(verifier.checksFailed===0&&verifier.lifecycleSourceBound===true &&
    verifier.hardenedNativeSha256===report.nativeSourceSha256,
    "W17 source binding no longer validates");
  const receipt=JSON.parse(readFileSync(join(stage,"candidate-stage.json"),"utf8"));
  assert(receipt.sourceCommit===report.upstreamBranchCommit &&
    receipt.status==="EXPERIMENTAL_COMMITTED_BRANCH_NOT_RELEASE",
    "W17 source commit is not the experimental committed branch");
  const expected=verifier.lifecycleSourceInputSha256;
  assert(Object.keys(expected).length===3 &&
    Object.keys(report.pinnedLifecycleInputs??{}).length===3 &&
    Object.entries(expected).every(([path,hash])=>
      report.pinnedLifecycleInputs[path]===hash &&
      fileHash(join(stage,path))===hash),
    "Task lifecycle source drifted since B4 run");
  assert(report.totalPassed>=118 && report.totalFailed===0 &&
    report.totalIgnored===1&&report.sourceBound===true,
    "B4 suite totals are invalid");
  const suites=report.suites??[];
  assert(suites.length===3 && new Set(suites.map(s=>s.suite)).size===3,
    "B4 suite identity incomplete");
  for(const [suiteName,contract] of Object.entries(REQUIRED)){
    const s=suites.find(x=>x.suite===suiteName);
    assert(s && s.passed>=contract.min&&s.failed===0 &&
      s.ignored===contract.ignored,
      suiteName+" passed/ignored counts invalid");
    assert(s.command?.executable==="cargo" && s.command.cwd===stage &&
      s.command.argv?.includes("--offline") && s.command.argv.includes("--locked") &&
      s.command.argv.includes("--test-threads=1"),
      suiteName+" command not offline, locked, one-test-thread Cargo invocation");
    const commandManifest=s.command.argv[s.command.argv.indexOf("--manifest-path")+1];
    assert(commandManifest===join(stage,
      suiteName==="native-fault-resilience"
        ?"tests/vectoripc-server-adapter-fixture/Cargo.toml"
        :"src-tauri/Cargo.toml"),
      suiteName+" manifest not the source-bound stage");
    assert(s.capturedStdout!=null && s.capturedStderr!=null &&
      h(s.capturedStdout)===s.stdoutSha256 && h(s.capturedStderr)===s.stderrSha256,
      suiteName+" raw Cargo output missing or forged");
    const raw=s.capturedStdout+"\n"+s.capturedStderr;
    const line=/test result: ok\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out;/.exec(raw);
    assert(line && Number(line[1])===s.passed && Number(line[2])===0 &&
      Number(line[3])===s.ignored,
      suiteName+" Cargo output does not confirm counts");
    const executed=[...raw.matchAll(/^test ([\w:]+) \.\.\. ok$/gm)].map(m=>m[1]);
    assert(executed.length===s.passed &&
      new Set(executed).size===executed.length &&
      executed.length===s.executedTests?.length &&
      executed.every(name=>s.executedTests.includes(name)) &&
      contract.names.every(name=>executed.includes(name)),
      suiteName+" required executed test names missing or mismatched");
    assert(existsSync(s.testExecutable) &&
      fileHash(s.testExecutable)===s.testExecutableSha256,
      suiteName+" test binary missing or tampered after run");
    const expectedExe=/Running unittests .* \(([^\r\n]+\.exe)\)/.exec(raw);
    assert(expectedExe?.[1]===s.testExecutable,
      suiteName+" Cargo test output points to different test executable");
  }
  assert(suites.reduce((n,s)=>n+s.passed,0)===report.totalPassed &&
    suites.reduce((n,s)=>n+s.ignored,0)===report.totalIgnored,
    "suites do not reconcile with B4 totals");
  return {
    verdict:"B4_NATIVE_AND_REAL_AGENT_ACCESS_EVIDENCE_REPLAY_VERIFIED_NOT_PACKAGED",
    sourceBound:true,fullLogsReplayed:true,
    totalPassed:report.totalPassed,totalIgnored:report.totalIgnored,
    nativeSourceSha256:report.nativeSourceSha256,
    lifecycleInputsVerified:3,releaseCertified:false,
    packagedTaskAppE2E:false
  };
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const path=optional(process.argv.slice(2),"--report");
    console.log(JSON.stringify(verifyB4Evidence(path),null,2));
  }catch(e){console.error(String(e));process.exitCode=1}
}
