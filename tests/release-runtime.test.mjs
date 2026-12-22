import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertReleaseRuntime } from "../scripts/assert-release-runtime.mjs";

test("release-build guard rejects React development JSX runtime", () => {
  const dir=mkdtempSync(join(tmpdir(),"task-release-guard-"));
  try{
    const assets=join(dir,"assets");
    mkdirSync(assets);
    assert.throws(()=>assertReleaseRuntime(dir),/no JavaScript assets/);
    writeFileSync(join(assets,"index.js"),"function mount(){return React.jsx('div',{})}");
    assert.equal(assertReleaseRuntime(dir),1);
    writeFileSync(join(assets,"lazy.js"),"exports.jsxDEV=function jsxDEV(){}");
    assert.throws(()=>assertReleaseRuntime(dir),/Development-only React JSX runtime/);
    rmSync(join(assets,"lazy.js"));
    assert.equal(assertReleaseRuntime(dir),1);
  }finally{rmSync(dir,{recursive:true,force:true});}
});
