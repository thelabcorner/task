import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,rmSync,writeFileSync,symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {verifyPriorSidecar} from "../scripts/vectoripc-sidecar-preimage.mjs";

const hash=x=>createHash("sha256").update(x).digest("hex");
const old=Buffer.from("independently built legacy Task MCP sidecar before replacement");
const newMcp=hash(Buffer.from("W17 sidecar different bytes"));
const oldDigest=hash(old);
function scratch(run){
  const dir=mkdtempSync(join(tmpdir(),"task-w17-preimage-"));
  try{return run(dir);}finally{rmSync(dir,{recursive:true,force:true});}
}
const v1={schema:"task-vectoripc-w17-matched-sidecar-staging/1",
  replacedOldStagedSidecarSha256:oldDigest};
const v2={schema:"task-vectoripc-w17-matched-sidecar-staging/2",
  replacedOldStagedSidecarSha256:oldDigest,shippingAtStagingSha256:oldDigest};

test("historical v1 pair remains valid but NEVER claims missing baseline provenance",()=>scratch(dir=>{
  assert.deepEqual(verifyPriorSidecar(dir,v1,newMcp),{
    previousSidecarPreimageVerified:false,previousSidecarSourceHistoryVerified:false,
  });
}));
test("v2 source-bound preimage attests original stage bytes, independently of mutable shipping binaries",()=>scratch(dir=>{
  writeFileSync(join(dir,"vectoripc-prior-stage-sidecar.bin"),old);
  assert.deepEqual(verifyPriorSidecar(dir,v2,newMcp),{
    previousSidecarPreimageVerified:true,previousSidecarSourceHistoryVerified:true,
  });
}));
test("v2 rejects missing or altered original bytes, wrong shipping-at-staging digest, and symlink substitutions",()=>scratch(dir=>{
  const name=join(dir,"vectoripc-prior-stage-sidecar.bin");
  assert.throws(()=>verifyPriorSidecar(dir,v2,newMcp),/missing or tampered/);
  writeFileSync(name,Buffer.from("modified"));
  assert.throws(()=>verifyPriorSidecar(dir,v2,newMcp),/missing or tampered/);
  writeFileSync(name,old);
  assert.throws(()=>verifyPriorSidecar(dir,{...v2,shippingAtStagingSha256:newMcp},newMcp),/missing or tampered/);
  rmSync(name);
  const target=join(dir,"other.bin");
  writeFileSync(target,old);
  symlinkSync(target,name);
  assert.throws(()=>verifyPriorSidecar(dir,v2,newMcp),/missing or tampered/);
}));
test("v1 cannot be silently upgraded into a v2 certificate; invalid digests fail closed",()=>scratch(dir=>{
  const name=join(dir,"vectoripc-prior-stage-sidecar.bin");
  writeFileSync(name,old);
  assert.throws(()=>verifyPriorSidecar(dir,v1,newMcp),/legacy receipt/);
  assert.throws(()=>verifyPriorSidecar(dir,{...v1,schema:"arbitrary"},newMcp),/unrecognized/);
  assert.throws(()=>verifyPriorSidecar(dir,{...v1,replacedOldStagedSidecarSha256:"0"},newMcp),/historical digest/);
  assert.throws(()=>verifyPriorSidecar(dir,{...v1,replacedOldStagedSidecarSha256:newMcp},newMcp),/historical digest/);
}));
