#!/usr/bin/env node
/**
 * B4 source-bound Task × VectorIPC native + real AgentAccess lifecycle
 * qualification. Only evaluates an isolated W17 derivative. No installed
 * Task process, shipping vendor, installer, release tag or user credential
 * is touched. This is NOT a production app E2E certificate.
 *
 * node scripts/qualify-vectoripc-b4-lifecycle.mjs
 *   --stage W:\Dev\task-vipc-014-XXXXX
 *   --target-dir W:\Dev\task-vipc-cargo-cache
 *   --out docs/coordination/vectoripc/<new>.json
 */
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");
const hash=path=>sha(readFileSync(path));
const json=path=>JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,""));
const check=(cond,message)=>{if(!cond)throw Error(message);};
function opt(argv,name) {
  const at=argv.indexOf(name);
  check(at>=0 && argv[at+1] && !argv[at+1].startsWith("--"),
    name+" requires an existing absolute path");
  return resolve(argv[at+1]);
}
function requireTestResult(result,name,minPass,expectedIgnored=0) {
  const stdout=result.stdout??"",stderr=result.stderr??"";
  const combined=stdout+"\n"+stderr;
  const m=/test result: ok\. (\d+) passed; (\d+) failed; (\d+) ignored; (\d+) measured; (\d+) filtered out;/.exec(combined);
  check(result.status===0 && !result.error && !!m,
    name+" cargo suite did not complete successfully (exit="+result.status+"): "+
    combined.slice(-1500));
  const [passed,failed,ignored,measured,filtered]=m.slice(1).map(Number);
  check(failed===0 && passed>=minPass && ignored===expectedIgnored,
    name+" suite count mismatch or unexpected ignores: "+m[0]);
  const tested=[...combined.matchAll(/^test ([\w:]+) \.\.\. ok$/gm)].map(x=>x[1]);
  check(tested.length===passed && new Set(tested).size===tested.length,
    name+" pass count does not match distinct executed test names");
  const testRun=/Running unittests .* \(([^\r\n]+\.exe)\)/.exec(combined);
  const exe=testRun?.[1]??null;
  check(exe && existsSync(exe),name+" actual executable path not present in Cargo output");
  return {
    suite:name,passed,failed,ignored,measured,filtered,
    testExecutable:exe,testExecutableSha256:hash(exe),
    stdoutSha256:sha(stdout),stderrSha256:sha(stderr),
    // Store complete, inspectable Cargo evidence; a hash without its
    // original log cannot be independently replay-verified or audited.
    // Test commands run only synthetic credentials / isolated endpoints.
    capturedStdout:stdout,capturedStderr:stderr,
    executedTests:tested
  };
}
function main() {
  const argv=process.argv.slice(2);
  const stage=realpathSync(opt(argv,"--stage"));
  const targetDir=realpathSync(opt(argv,"--target-dir"));
  const out=opt(argv,"--out");
  check(!existsSync(out),"refusing to overwrite immutable lifecycle evidence");
  check(stage.toLowerCase()!==realpathSync(root).toLowerCase(),
    "cannot run lifecycle certification on the shipping Task checkout");
  check(targetDir.toLowerCase()!==realpathSync(root).toLowerCase(),
    "target directory cannot be the shipping Task checkout");
  const receiptPath=join(stage,"candidate-stage.json");
  const receipt=json(receiptPath);
  const verify=JSON.parse(execFileSync(process.execPath,[
    join(root,"scripts/verify-vectoripc-w17-stage.mjs"),"--stage",stage],
    {cwd:root,windowsHide:true,encoding:"utf8",timeout:60000}));
  check(verify.checksFailed===0 && verify.checksPassed>=35 &&
    verify.lifecycleSourceBound===true &&
    verify.releaseCertified===false &&
    receipt.lifecycleInputSchema==="task-vectoripc-w17-lifecycle-inputs/1",
    "W17 candidate lacks three independently pinned Task lifecycle entrypoints");
  const exactSource=Object.fromEntries(receipt.lifecycleInputs.map(x=>[x.rel,x.sha256]));
  check(Object.keys(exactSource).length===3 &&
    Object.entries(exactSource).every(([rel,digest])=>
      /^[a-f0-9]{64}$/.test(digest) &&
      hash(join(stage,rel))===digest &&
      verify.lifecycleSourceInputSha256[rel]===digest),
    "Task lifecycle source digests changed after creating the stage");
  const tests=[
    {suite:"real-agent-access",manifest:join(stage,"src-tauri/Cargo.toml"),
      filter:"agent_bridge::tests::",minPass:29,ignored:0},
    {suite:"native-server-integration",manifest:join(stage,"src-tauri/Cargo.toml"),
      filter:"vectoripc_server::tests::",minPass:5,ignored:0},
    {suite:"native-fault-resilience",manifest:join(stage,"tests/vectoripc-server-adapter-fixture/Cargo.toml"),
      filter:null,minPass:84,ignored:1}
  ];
  const suites=[];
  for(const t of tests) {
    const args=["test","--offline","--locked","--jobs","1",
      "--manifest-path",t.manifest,"--target-dir",targetDir];
    if(t.suite!=="native-fault-resilience")args.push("--features","vectoripc","--lib",t.filter);
    else args.push("--lib");
    args.push("--","--test-threads=1");
    // Direct Windows PE executable; Node cannot reliably spawn .cmd wrappers.
    const result=spawnSync("cargo.exe",args,{cwd:stage,
      env:{...process.env,CARGO_BUILD_JOBS:"1"},encoding:"utf8",
      timeout:360000,windowsHide:true,maxBuffer:32*1024*1024});
    const s=requireTestResult(result,t.suite,t.minPass,t.ignored);
    s.command={executable:"cargo",argv:args,cwd:stage};
    suites.push(s);
    if(t.suite==="real-agent-access"){
      for(const required of [
        "agent_bridge::tests::actual_agent_access_four_clients_fifth_fenced_and_token_rotated",
        "agent_bridge::tests::concurrent_stop_start_never_races_native_endpoint_release",
        "agent_bridge::tests::stale_generation_start_and_cleanup_cannot_revoke_new_listener",
        "agent_bridge::tests::production_adapter_dispatch_parity_over_pipe",
      ]) check(s.executedTests.includes(required),"missing real Task test "+required);
    }
    if(t.suite==="native-fault-resilience"){
      for(const required of [
        "resilience::fifth_request_never_dispatches_while_four_engaged_channels_hold_capacity",
        "resilience::abrupt_separate_server_process_death_never_silently_recovers_old_request",
        "h6_sla::bounded_inflight_dispatch_disable_under_3500ms_and_no_stale_reply",
        "h6_sla::h6_busy_partial_native_header_disable_stays_within_3500ms",
        "r1_deadline::staged_native_frame_and_slow_dispatch_share_one_three_second_deadline",
      ]) check(s.executedTests.includes(required),"missing lifecycle fault test "+required);
    }
  }
  // Reread source after running all tests to detect an in-place mutation.
  check(Object.entries(exactSource).every(([rel,digest])=>hash(join(stage,rel))===digest),
    "source changed while the B4 tests executed");
  const summary={
    schema:"task-vectoripc-b4-lifecycle-source-bound/1",
    verdict:"EXPERIMENTAL_NATIVE_AND_TASK_LIFECYCLE_VERIFIED_NOT_APP_RELEASE",
    releaseCertified:false,
    packagedAppE2E:false,
    hostedTaskCiVerified:false,
    upstreamTagVerified:false,
    sourceBound:true,
    nativeSourceSha256:verify.hardenedNativeSha256,
    upstreamBranchCommit:receipt.sourceCommit,
    stage,
    stageReceiptSha256:hash(receiptPath),
    stageVerifierSha256:hash(join(root,"scripts/verify-vectoripc-w17-stage.mjs")),
    fullTestLogIncluded:true,
    lifecycleVerifierSha256:hash(fileURLToPath(import.meta.url)),
    pinnedLifecycleInputs:exactSource,
    totalPassed:suites.reduce((sum,s)=>sum+s.passed,0),
    totalFailed:suites.reduce((sum,s)=>sum+s.failed,0),
    totalIgnored:suites.reduce((sum,s)=>sum+s.ignored,0),
    suites,
    remaining:[
      "Actual shipped Task Tauri/WebView2 bundle on exact W17 candidate",
      "Hostile four-client load in packaged Task with real reconnection and H5/H6 deadlines",
      "Ratified native upstream tag; Task vendor pin and hosted CI/installer attestation",
      "Qualified production p99, CPU, allocation, memory and rollback under load"
    ]
  };
  check(summary.totalPassed>=118 && summary.totalFailed===0 &&
    summary.totalIgnored===1,
    "B4 aggregation failed independent suite checks");
  writeFileSync(out,JSON.stringify(summary,null,2)+"\n",{flag:"wx"});
  console.log(JSON.stringify({
    path:out,verdict:summary.verdict,nativeSha256:summary.nativeSourceSha256,
    taskLifecycleInputsPinned:Object.keys(exactSource).length,
    totalPassed:summary.totalPassed,totalIgnored:summary.totalIgnored,
    releaseCertified:false
  },null,2));
}
try{main()}catch(error){console.error(String(error));process.exitCode=1;}
