import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { assertReleaseRuntime } from "./assert-release-runtime.mjs";

/**
 * NODE_ENV can be inherited from an IDE or an interactive shell. Vite's
 * --mode production does not necessarily override NODE_ENV=development.
 * Explicitly force production before importing/transpiling React, otherwise
 * its development JSX runtime and diagnostics leak into the shipped WebView.
 *
 * Run the local installed tool entrypoints directly, without shell-specific
 * set/export syntax; this works under Windows, macOS and Linux.
 */
const root=resolve(fileURLToPath(new URL("..",import.meta.url)));
const env={...process.env,NODE_ENV:"production",BABEL_ENV:"production"};
delete env.VITE_USER_NODE_ENV;
for(const [relative,args] of [
  ["node_modules/typescript/bin/tsc",[]],
  ["node_modules/vite/bin/vite.js",["build","--mode","production"]],
]){
  const executable=resolve(root,relative);
  const result=spawnSync(process.execPath,[executable,...args],{
    cwd:root,env,stdio:"inherit",windowsHide:false,
  });
  if(result.error)throw result.error;
  if(result.status!==0){
    process.exitCode=result.status??1;
    break;
  }
}
if(!process.exitCode){
  const chunks=assertReleaseRuntime(resolve(root,"dist"));
  console.log(`Verified production React runtime across ${chunks} JavaScript chunks.`);
}
