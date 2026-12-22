import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixtureDir=join(root,"docs/coordination/vectoripc");
const baseContract=join(fixtureDir,"wave14-buffer-safe-300s-contract.json");
const baseResult=join(fixtureDir,"wave14-buffer-safe-300s-result.json");
const analyzer=join(root,"scripts/analyze-vectoripc-hardened-phases.mjs");
const sha=p=>createHash("sha256").update(readFileSync(p)).digest("hex");
const parse=p=>JSON.parse(readFileSync(p,"utf8"));
// W14's sealed stage/receipt is the base for synthetic negative testing.
// The older mutable W12 sandbox had a legitimate receipt drift and must not
// silently invalidate a current verifier regression test.
const stage=String.raw`W:\Dev\task-vipc-014-ss5Bmy`;

// These fixtures are deliberately SYNTHETIC, used only to exercise the
// evidence verifier. Never publish their fabricated timing as a measurement.
test("phase evidence refuses falsified or incomplete captures", t => {
  if (!existsSync(baseContract) || !existsSync(baseResult) ||
      !existsSync(join(stage,"candidate-stage.json"))) {
    t.skip("isolated Windows hardened stage and archived comparison unavailable");
    return;
  }
  const tmp=mkdtempSync(join(tmpdir(),"task-vipc-phase-negative-tests-"));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const c=parse(baseContract);
  const r=parse(baseResult);
  c.candidateProvenance.phaseTimingEnabled=true;
  c.candidateProvenance.driverSha256=sha(join(root,"scripts/bench-vectoripc-native-parity-driver.mjs"));
  c.candidateProvenance.qualificationHarnessSha256=sha(join(root,"scripts/bench-vectoripc-native-parity.ps1"));
  c.modes.vectoripc.env.TASK_MCP_PHASE_TIMING="1";
  for(const run of r.runs) {
    run.requestBytesMedian=200;
    run.responseBytesMedian=400;
    run.driverClientCpuUs=1500;
    if(run.mode==="vectoripc") {
      run.driverPhaseTimingRequested=true;
      run.driverPhaseTimingCount=run.latenciesUs.length;
      run.driverSamplePhases=run.latenciesUs.map(()=>({
        gateUs:10,queueUs:5,sendUs:20,recvUs:30,replyUs:5,totalUs:71
      })); // +1 us is valid integral-microsecond rounding.
    } else {
      run.driverPhaseTimingRequested=false;
      run.driverPhaseTimingCount=0;
    }
  }
  const cpath=join(tmp,"synthetic-contract.json");
  const rpath=join(tmp,"synthetic-result.json");
  writeFileSync(cpath,JSON.stringify(c));
  r.contract.sha256=sha(cpath);
  let attempt=0;
  function verify(replace,expectPass) {
    const doc=structuredClone(r);
    if(replace) replace(doc);
    writeFileSync(rpath,JSON.stringify(doc));
    const out=join(tmp,`out-${++attempt}.json`);
    const result=spawnSync(process.execPath,[analyzer,"--contract",cpath,"--result",rpath,"--out",out],{
      cwd:root,encoding:"utf8",timeout:10000
    });
    assert.equal(result.status,expectPass?0:1,
      "unexpected verdict: "+(result.stderr??"").slice(0,900));
    if(expectPass) {
      const report=parse(out);
      assert.equal(report.releaseCertified,false);
      assert.equal(report.samplesValidated,1080);
      assert.equal(report.phaseSamplesValidated,540);
      assert.equal(report.workloadResults.length,4);
      assert.equal(report.workloadResults[0].perCycle.length,3);
    } else {
      assert.match(result.stderr,/REJECTED:/);
      assert.equal(existsSync(out),false);
    }
  }
  verify(null,true);
  verify(doc=>{doc.runs.find(x=>x.mode==="vectoripc").driverSamplePhases[0].totalUs=200;},false);
  verify(doc=>{doc.runs.find(x=>x.mode==="vectoripc").driverPhaseTimingCount=0;},false);
  verify(doc=>{doc.runs.find(x=>x.mode==="vectoripc").driverSampleDigests[0]="0".repeat(64);},false);
  verify(doc=>{doc.runs[0].responseBytesMedian=0;},false);
  verify(doc=>{doc.crossTransportResponseEqualityVerified=false;},false);
});
