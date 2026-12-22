import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Fail closed if the production WebView accidentally bundles the JSX
 * development runtime. This happened when an IDE inherited
 * NODE_ENV=development into the normal "vite build" command.
 */
export function assertReleaseRuntime(directory) {
  const assets=resolve(directory,"assets");
  const bundles=readdirSync(assets).filter(name=>name.endsWith(".js"));
  if(!bundles.length)throw new Error("Release build contains no JavaScript assets");
  const offenders=bundles.filter(name=>
    /\bjsxDEV\b/.test(readFileSync(resolve(assets,name),"utf8")));
  if(offenders.length){
    throw new Error("Development-only React JSX runtime found in release bundles: "+offenders.join(", "));
  }
  return bundles.length;
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const count=assertReleaseRuntime(resolve(process.argv[2]??"dist"));
  console.log("Validated production React runtime in "+count+" JavaScript chunks.");
}
