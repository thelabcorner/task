#!/usr/bin/env node
/**
 * Turn a real Task fixture parity contract into the immutable Wave11
 * four-operation frozen-oracle benchmark. The oracle digests are imported
 * from the independently pinned integration manifest; the driver is NOT
 * allowed to learn the digest from its own measured response.
 *
 * Usage: node scripts/prepare-vectoripc-frozen-parity.mjs
 *    --contract <stage-generated-live.json> --out <new-frozen.json>
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const args=process.argv.slice(2);
function opt(name){const i=args.indexOf(name);if(i<0||!args[i+1])throw Error(name+" path is required");return resolve(args[i+1]);}
function check(x,msg){if(!x)throw Error(msg);}
function json(path){return JSON.parse(readFileSync(path,"utf8").replace(/^\uFEFF/,""));}
const input=opt("--contract"),output=opt("--out");
check(!existsSync(output),"will not overwrite a prior benchmark contract");
const base=json(input);
const oracle=json(join(root,"docs/coordination/vectoripc/integration-wave11-frozen-expected.json"));
check(base.schema==="vectoripc-parity-fixture/1" &&
  base.fixtureKind==="headless-process-fixture" &&
  base.topology==="separate-server-and-client-processes" &&
  base.dataset.equalityMode==="normalized",
  "source contract must be an existing real Task live dispatcher fixture");
check(oracle.schema==="task-vectoripc-frozen-expected/1" &&
  oracle.dataset==="frozen" && oracle.seedIdentity.snapshotSequence===424242 &&
  oracle.seedIdentity.rows===120 &&
  oracle.seedIdentity.row17CreationTicks==="133500000070000133",
  "frozen oracle provenance/seed changed; require independent acceptance review");
const pairs=[
  ["status","status",30,{},oracle.expectedDigestsSha256.status],
  ["findProcesses","findProcesses proc-01",20,{query:"proc-01"},
    oracle.expectedDigestsSha256["findProcesses proc-01"]],
  ["inspectProcess","inspectProcess pid5119",20,
    {pid:5119,expectedCreationTicks:"133500000070000133"},
    oracle.expectedDigestsSha256["inspectProcess pid5119"]],
  ["recentHistory","recentHistory limit1",20,{limit:1},
    oracle.expectedDigestsSha256["recentHistory limit1"]]
];
const c=structuredClone(base);
c.dataset={
  seed:"frozen-snapshot-424242",
  generation:"fixed-fixture-2000000000000",
  equalityMode:"frozen",
  volatileFields:[],
  fingerprint: "task-vectoripc-frozen-expected/1",
  frozenCapturedAt:2000000000000,
  frozenRowCount:120
};
c.workloads=pairs.map(([op,label,count,params,digest])=>{
  check(typeof digest==="string"&&/^[0-9a-f]{64}$/.test(digest),
    "oracle expected digest invalid: "+label);
  return {op,label,count,params:{
    ...params,
    benchEquality:"frozen",
    benchVolatileKeys:[],
    benchExpectedDigests:Array(count).fill(digest)
  }};
});
for(const mode of ["legacy","vectoripc"]){
  const srv=c.modes[mode].server;
  check(Array.isArray(srv.argv)&&srv.argv.includes("--transport") &&
    srv.argv.includes(mode),"missing real Task transport launcher");
  check(!srv.argv.includes("--dataset"),"source contract unexpectedly already selects dataset");
  srv.argv.push("--dataset","frozen");
}
c.composition="W12 actual Task diagnostics frozen_snapshot through real Monitor+AgentAccess, independent MCP client, four SHA-pinned responses identical across both transports, no volatile-field normalization. Isolated hardening candidate is NOT official upstream release.";
c.oracleProvenance={
  schema:oracle.schema,seedIdentity:oracle.seedIdentity,
  expectedDigestsSha256:oracle.expectedDigestsSha256,
  noVolatileNormalization:true,
  expectedPerSampleDigests: pairs.map(x=>({label:x[1],digest:x[4],count:x[2]}))
};
writeFileSync(output,JSON.stringify(c,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify({
  contract:output,oracleSchema:oracle.schema,
  workloads:c.workloads.map(x=>({op:x.op,label:x.label,count:x.count})),
  sourceMode:"real Task fixture",
  candidateStatus:c.hardeningProvenance?.status??"shipping pinned",
  exactFrozenEquality:"not verified until running both real arms",
  releaseCertified:false
},null,2));
