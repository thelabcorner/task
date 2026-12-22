#!/usr/bin/env node
// Isolated hardened candidate only. Generate an oracle-pinned four-workload
// contract for the real headless Task + MCP executables, never promote vendor.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, realpathSync, lstatSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scripts = join(root, "scripts");
const [stageFlag, stageArg, outFlag, outArg, flag] = process.argv.slice(2);
if (![6,7].includes(process.argv.length) || stageFlag !== "--stage" || outFlag !== "--out" ||
  (flag !== undefined && flag !== "--phase-timing"))
  throw Error("usage: --stage <hardened stage> --out <new contract.json> [--phase-timing]");
const phaseTimingEnabled = flag === "--phase-timing";
const stage = realpathSync(stageArg);
const out = resolve(outArg);
const sha = b => createHash("sha256").update(b).digest("hex");
const hashFile = p => sha(readFileSync(p));
const json = p => JSON.parse(readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
const check = (ok, msg) => { if (!ok) throw Error(msg); };
const receipt = join(stage, "candidate-stage.json");
const hardening = json(receipt);
const stages = {
  W17_SETTLED_COMPLETION_FAIL_CLOSED: {
    nativeSha:"f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a",
    verifier:"verify-vectoripc-w17-stage.mjs"
  },
  W16_COMPLETION_BOUNDS_AND_HEADER_PREFLIGHT: {
    nativeSha:"02231a5afd6f7081156652657334aba0dfba43ccd798e3e86ae2d6ef6a508b37",
    verifier:"verify-vectoripc-w16-stage.mjs"
  },
  W15_BOUNDED_GEOMETRIC_STAGING_PREFLIGHT_OOM: {
    nativeSha:"19587dff6f65071b5ed47595603450f2dfab8ae2611a4a942984bc2a34e5d88a",
    verifier:"verify-vectoripc-bounded-stage.mjs"
  },
  W14_CHANNEL_OWNED_IO_STAGING_AND_POST_BUSY_POISON_GATES: {
    nativeSha:"34971616ec93c03b888fa8c45da083d5f7a6d2e46da44c4bbbfed41bc528dc51",
    verifier:"verify-vectoripc-buffer-safe-stage.mjs"
  },
  W12_HANDLE_LIFETIME_CLOSEOUT: {
    nativeSha:"05007d5ba7f4d7bfd5de6baf1a962394e1e6db1057a4ceaa3d5049bfa6889a76",
    verifier:"verify-vectoripc-hardened-stage.mjs"
  }
};
const selected = hardening.hardeningKind ? stages[hardening.hardeningKind] : stages.W12_HANDLE_LIFETIME_CLOSEOUT;
check(selected, "unknown hardening kind");
const expectedNative = selected.nativeSha;
const verified = JSON.parse(execFileSync(process.execPath, [
  join(scripts, selected.verifier), "--stage", stage
], {encoding:"utf8"}));
check(verified.checksFailed === 0 && verified.releaseCertified === false &&
  verified.hardenedNativeSha256 === expectedNative,
  "hardened stage provenance rejected");
const oracle = join(root, "docs/coordination/vectoripc/integration-wave11-frozen-expected.json");
const oracleSha = hashFile(oracle);
check(oracleSha === "72904c32a77762ba3372ee1bc3647da6b61233dfae1ba8f115c3112f434245d1",
  "frozen oracle changed; independent review required");
const expected = json(oracle).expectedDigestsSha256;
const fixture = join(stage, "src-tauri/target/debug/task-vectoripc-fixture.exe");
const client = join(stage, "agent-mcp/target/debug/task-mcp.exe");
for (const p of [fixture, client]) check(lstatSync(p).isFile(), "missing executable: "+p);
const driver = join(scripts, "bench-vectoripc-native-parity-driver.mjs");
const holder = join(scripts, "bench-vectoripc-engaged-hold.mjs");
const base = json(join(root, "docs/coordination/vectoripc/performance-fixture-contract.live-smoke.json"));
base.dataset = { seed:"0x5EED202612130001", generation:"424242", equalityMode:"frozen",
  volatileFields:[], fingerprint:oracleSha };
base.composition = "Isolated hardened 0.1.4 derivative; real frozen Task Monitor, separate MCP client; experimental only, not upstream release or hosted Task.";
base.client.argv[1] = driver;
for (const mode of ["legacy","vectoripc"]) {
  const cfg = base.modes[mode];
  cfg.server.argv[0] = fixture;
  cfg.server.argv.push("--dataset","frozen");
  cfg.env = {...cfg.env, BENCH_MCP_EXE:client,
    ...(phaseTimingEnabled && mode === "vectoripc" ? {TASK_MCP_PHASE_TIMING:"1"} : {})};
  base.idle.hold[mode].argv[1] = holder;
}
const workloads = [
  ["status","status",30,{},"status"],
  ["findProcesses","findProcesses-proc-01",20,{query:"proc-01"},"findProcesses proc-01"],
  ["inspectProcess","inspectProcess-5119",20,{pid:5119,expectedCreationTicks:"133500000070000133"},"inspectProcess pid5119"],
  ["recentHistory","recentHistory-1",20,{limit:1},"recentHistory limit1"]
];
base.workloads = workloads.map(([op,label,count,params,key])=>{
  check(/^[a-f0-9]{64}$/.test(expected[key]),"missing expected digest "+key);
  return {op,label,count,params:{...params,benchEquality:"frozen",benchVolatileKeys:[],
    benchExpectedDigests:Array(count).fill(expected[key])}};
});
base.candidateProvenance = {
  status:hardening.status,
  sourceCommit:hardening.sourceCommit ?? verified.candidateBaseCommit,
  candidateBaseCommit:verified.candidateBaseCommit,
  stageVersion:"0.1.4",shippingVersion:"0.1.3",
  shippingUnchanged:true,nativeSha256:verified.hardenedNativeSha256,
  stageReceiptSha256:hashFile(receipt),oracleSha256:oracleSha,
  fixtureExeSha256:hashFile(fixture),mcpExeSha256:hashFile(client),
  driverSha256:hashFile(driver),holderSha256:hashFile(holder),
  qualificationHarnessSha256:hashFile(join(scripts,"bench-vectoripc-native-parity.ps1")),
  phaseTimingEnabled
};
writeFileSync(out,JSON.stringify(base,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({contract:out,provenance:base.candidateProvenance,
  workloads:base.workloads.length,releaseCertified:false},null,2));
