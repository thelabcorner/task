import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
const ROOT=fileURLToPath(new URL("../",import.meta.url));
const read=path=>readFileSync(join(ROOT,path),"utf8");
const sha="fab6e9397ddcdb63b2faa5a30742a42bb5514d67";
test("both shipping native and MCP builds default to VectorIPC",()=>{
 for(const crate of ["src-tauri","agent-mcp"]){
  const text=read(crate+"/Cargo.toml");
  assert.match(text,/\[features\]\s*default\s*=\s*\["vectoripc"\]/);
  assert.match(text,/vectoripc\s*=\s*\{[^}]*version\s*=\s*"0\.1\.4"/);
  const lock=read(crate+"/Cargo.lock");
  assert.match(lock,/name = "vectoripc"\s+version = "0\.1\.4"/);
  assert.match(lock,/name = "vectoripc-sys"\s+version = "0\.1\.4"/);
 }
});
test("server defaults to VectorIPC while preserving explicit legacy rollback",()=>{
 const source=read("src-tauri/src/agent_bridge.rs");
 assert.match(source,/None if cfg!\(feature = "vectoripc"\) => ServerTransport::VectorIpc/);
 assert.match(source,/None \| Some\("legacy"\) => ServerTransport::Legacy/);
 assert.match(source,/Some\(_\) => ServerTransport::Invalid/);
});
test("release certifies vendor source and explicitly enables both feature flags",()=>{
 const build=read("scripts/build-windows-mcp-release.mjs");
 for(const path of ["crates/vectoripc/src","crates/vectoripc-sys/src","crates/vectoripc-sys/vendor","crates/vectoripc-sys/build.rs"])
  assert(build.includes(path),"release source freeze omitted "+path);
 assert(build.includes('"--features", "vectoripc"'));
 assert(build.includes(sha));
 const manifest=read("crates/vectoripc-sys/vendor/MANIFEST.sha256");
 assert(manifest.includes("# upstream-commit: "+sha));
 assert.match(manifest,/f4bbbfe1682c7d6dd8ad4422aa9ef7568b15073e7968e2626ff038aa8867ce5a  src\/platform\/win\/vipc_win_pipe\.c/);
});
