#!/usr/bin/env node
/**
 * Independent, strict qualifier of Task's opt-in Windows GetPackage* census.
 * Per-PID package identity is Windows evidence, not a Task Manager "Apps"
 * membership contract. It cannot assign unknown package identities to None.
 */
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { qualifyAppOwnership } from "./validate-task-app-ownership.mjs";

const token = (pid, birth) => JSON.stringify([pid, birth]);
const birthValid = v => typeof v === "string" &&
  /^[1-9][0-9]{0,19}$/.test(v) &&
  BigInt(v) <= 18446744073709551615n;
const positivePid = v => Number.isSafeInteger(v) && v > 4 && v <= 0xffffffff;
const quantity = v => Number.isSafeInteger(v) && v >= 0;
const optionalIdentity = v => v === null ||
  (typeof v === "string" && v.length > 0 && v.length <= 512);

export function qualifyTaskPackageCensus(doc) {
  const base = qualifyAppOwnership(doc);
  const errors = [...base.errors];
  const fail = message => errors.push(message);
  if (!base.passed) return {passed:false,errors};
  if (doc.processPackageEvidenceIncluded !== true ||
      doc.membersIncluded !== true ||
      !Array.isArray(doc.candidateProcessPackageEvidence)) {
    return {passed:false,errors:[
      ...errors,"Explicit, complete member and process-package evidence required"
    ]};
  }
  const members = new Map(doc.candidateMembers.map(m=>
    [token(m.pid,m.creationTicks),m]));
  if (doc.candidateProcessPackageEvidence.length !== members.size)
    fail("Package census is missing process identities");
  const statusCounts = {packaged:0,unpackaged:0,unavailable:0};
  const reasons=new Map();
  const allowedReasons=new Set([
    "open_process_failed",
    "creation_identity_mismatch",
    "process_times_unavailable",
    "package_api_failed_or_inconsistent",
    "generation_changed_between_rosters"
  ]);
  const seen = new Set();
  let lastPid = 0;
  let packageFamilies = new Map();
  for (const item of doc.candidateProcessPackageEvidence) {
    if (!item || !positivePid(item.pid) || !birthValid(item.creationTicks)) {
      fail("Malformed candidate package identity");continue;
    }
    const key = token(item.pid,item.creationTicks);
    if (!members.has(key)) fail("Package census references unobserved or recycled PID");
    if (seen.has(key)) fail("Duplicate candidate package identity");
    seen.add(key);
    if (item.pid <= lastPid) fail("Package census is not ordered by PID");
    lastPid = item.pid;
    if (!Object.hasOwn(statusCounts,item.status)) {
      fail("Unknown or unverifiable package status");continue;
    }
    statusCounts[item.status]++;
    if(item.status==="unavailable") {
      if(!allowedReasons.has(item.unavailableReason))
        fail("Unavailable package provenance is missing a bounded reason");
      else reasons.set(item.unavailableReason,(reasons.get(item.unavailableReason)??0)+1);
    } else if(item.unavailableReason!==null)
      fail("Verified package status cannot claim an unavailable reason");
    for (const field of ["packageFamily","packageFullName","applicationUserModelId"])
      if (!optionalIdentity(item[field])) fail("Invalid "+field);
    if (item.status !== "packaged") {
      if (item.packageFamily !== null || item.packageFullName !== null ||
          item.applicationUserModelId !== null)
        fail("Unpackaged or unverified PID incorrectly acquired an application identity");
      continue;
    }
    if (typeof item.packageFamily !== "string" ||
        typeof item.packageFullName !== "string") {
      fail("Packaged PID must have both Windows-owned package identities");
      continue;
    }
    const delimiter = item.packageFamily.lastIndexOf("_");
    if (delimiter < 1 || delimiter === item.packageFamily.length - 1) {
      fail("Malformed package family identity");continue;
    }
    const name = item.packageFamily.slice(0,delimiter);
    const publisher = item.packageFamily.slice(delimiter+1);
    if (!item.packageFullName.startsWith(name+"_") ||
        !item.packageFullName.endsWith("__"+publisher)) {
      fail("Package full name and package family mismatch");
    }
    const list = packageFamilies.get(item.packageFamily) ?? [];
    list.push(item.pid);
    packageFamilies.set(item.packageFamily,list);
  }
  if (seen.size !== members.size) fail("Package evidence omitted a candidate process");
  if (!quantity(doc.packagedCandidateCount) ||
      !quantity(doc.unpackagedCandidateCount) ||
      !quantity(doc.unavailableCandidatePackageCount) ||
      doc.packagedCandidateCount !== statusCounts.packaged ||
      doc.unpackagedCandidateCount !== statusCounts.unpackaged ||
      doc.unavailableCandidatePackageCount !== statusCounts.unavailable ||
      Object.values(statusCounts).reduce((a,b)=>a+b,0)!==doc.candidateAssociatedProcessCount)
    fail("Package counters or statuses do not reconcile");
  if(typeof doc.candidatePackageQueryMs!=="number" ||
      !Number.isFinite(doc.candidatePackageQueryMs) ||
      doc.candidatePackageQueryMs < 0 ||
      doc.candidatePackageQueryMs > doc.totalDiagnosticMs+0.01)
    fail("Unbounded or impossible package acquisition cost");
  return {passed:errors.length===0,errors,summary:{
    candidates:doc.candidateAssociatedProcessCount,
    ...statusCounts,
    distinctPackageFamilies:packageFamilies.size,
    packageFamilyMembers:[...packageFamilies].sort((a,b)=>a[0].localeCompare(b[0]))
      .map(([family,pids])=>({family,memberCount:pids.length})),
    unavailableReasons:Object.fromEntries([...reasons].sort((a,b)=>a[0].localeCompare(b[0]))),
    packageQueryMs:doc.candidatePackageQueryMs,
    acquisitionMs:doc.totalDiagnosticMs,
    limitation:"Verified package identity is not automatic Windows Task Manager app membership."
  }};
}

async function main(){
  if(process.argv.length !== 3)throw Error("Usage: node validate-task-package-census.mjs evidence.json");
  const doc=JSON.parse(await readFile(process.argv[2],"utf8"));
  const result=qualifyTaskPackageCensus(doc);
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
  if(!result.passed)process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(e=>{console.error(e.message);process.exitCode=1;});
