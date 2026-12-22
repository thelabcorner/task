/**
 * A truth-preserving application-membership evidence model for Task.
 *
 * NEVER interpret a candidate visible-owner ancestry, package family, or
 * explicit HWND AppUserModelID as a certified Microsoft Task Manager Apps/
 * Background/Windows classification. All are separate independent signals.
 *
 * No Win32 calls, no sampler and no time-based caches. Input is a qualified,
 * immutable native observation; the caller owns freshness and source checks.
 */
export type PackageStatus = "packaged" | "unpackaged" | "unavailable";
export type WindowOwnerEvidence = {
  pid: number; creationTicks: string; sessionId: number;
  packageFamily: string | null;
  windowExplicitAppUserModelIds: string[];
};
export type ProcessAncestryEvidence = {
  pid: number; creationTicks: string; parentPid: number;
  anchorPid: number; anchorCreationTicks: string;
};
export type ProcessPackageEvidence = {
  pid: number; creationTicks: string; status: PackageStatus;
  packageFamily: string | null; packageFullName: string | null;
};
export type NativeApplicationEvidence = {
  membersIncluded: boolean; processPackageEvidenceIncluded: boolean;
  anchors: WindowOwnerEvidence[];
  candidateMembers: ProcessAncestryEvidence[];
  candidateProcessPackageEvidence: ProcessPackageEvidence[];
};
export type ProcessMembershipEvidence = {
  processKey: string;
  visibleOwnerKey: string;
  sessionId: number;
  packageStatus: PackageStatus;
  packageFamily: string | null;
  packagePartitionKey: string | null;
  /** A package relationship, not a guaranteed UI application relationship. */
  packageRelationship: "same" | "different" | "unpackaged" | "unavailable";
  /** Exact window properties belonging to the visible owner; *not* a
   * claim that this descendant process owns all these app windows. */
  ownerWindowAppIds: readonly string[];
  /** Cannot attribute a process's complete CPU/memory to multiple AppIDs. */
  singleWindowAppAttribution: string | null;
  ambiguousWindowAttribution: boolean;
  appCategory: "unverified";
};
export type EvidencePartition = {
  key: string;
  members: string[];
  /** Intentionally not eligible for unconditional Apps resource summation. */
  certifiedTaskManagerGroup: false;
};
export type MembershipEvidenceResult = {
  processes: ProcessMembershipEvidence[];
  visibleOwnerPartitions: EvidencePartition[];
  packagePartitions: EvidencePartition[];
  ambiguousWindowCandidateProcesses: number;
  packageConflicts: number;
  unverifiedPackagePids: number;
};
const MAX_BIRTH = (1n << 64n) - 1n;
const validBirth = (s: string) =>
  typeof s === "string" && /^[1-9][0-9]{0,19}$/.test(s) && BigInt(s) <= MAX_BIRTH;
const validPid = (v: number) => Number.isSafeInteger(v) && v > 4 && v <= 0xffffffff;
const identity = (pid: number, birth: string) => JSON.stringify([pid, birth]);
const partition = (session: number, id: string) => JSON.stringify([session, id]);
const compareKeys = (a: EvidencePartition, b: EvidencePartition) => a.key.localeCompare(b.key);

function toPartitions(source: Map<string, string[]>): EvidencePartition[] {
  return [...source].map(([key, members]) => ({
    key,
    members: members.sort(),
    certifiedTaskManagerGroup: false as const,
  })).sort(compareKeys);
}
export function reconcileApplicationMembershipEvidence(
  observation: NativeApplicationEvidence,
): MembershipEvidenceResult {
  if (!observation.membersIncluded || !observation.processPackageEvidenceIncluded ||
      !Array.isArray(observation.anchors) ||
      !Array.isArray(observation.candidateMembers) ||
      !Array.isArray(observation.candidateProcessPackageEvidence)) {
    throw new Error("Full identity-pinned native member and package observations required");
  }
  const anchors = new Map<string, WindowOwnerEvidence>();
  for (const anchor of observation.anchors) {
    if (!validPid(anchor.pid) || !validBirth(anchor.creationTicks) ||
        !Number.isSafeInteger(anchor.sessionId) || anchor.sessionId < 0 ||
        !Array.isArray(anchor.windowExplicitAppUserModelIds) ||
        anchor.windowExplicitAppUserModelIds.some(id => typeof id !== "string" || !id) ||
        new Set(anchor.windowExplicitAppUserModelIds).size !== anchor.windowExplicitAppUserModelIds.length) {
      throw new Error("Malformed or conflicting visible-window owner evidence");
    }
    const key = identity(anchor.pid, anchor.creationTicks);
    if (anchors.has(key)) throw new Error("Duplicate visible-window owner identity");
    anchors.set(key, anchor);
  }
  const packages = new Map<string, ProcessPackageEvidence>();
  for (const pkg of observation.candidateProcessPackageEvidence) {
    if (!validPid(pkg.pid) || !validBirth(pkg.creationTicks) ||
        !["packaged", "unpackaged", "unavailable"].includes(pkg.status) ||
        (pkg.status === "packaged" && (!pkg.packageFamily || !pkg.packageFullName)) ||
        (pkg.status !== "packaged" && (pkg.packageFamily !== null || pkg.packageFullName !== null))) {
      throw new Error("Malformed or falsely asserted Windows package provenance");
    }
    const key = identity(pkg.pid, pkg.creationTicks);
    if (packages.has(key)) throw new Error("Duplicate process package identity");
    packages.set(key, pkg);
  }
  if (packages.size !== observation.candidateMembers.length) {
    throw new Error("Package census does not cover the complete candidate roster");
  }
  const ownerPartitions = new Map<string, string[]>();
  const packagePartitions = new Map<string, string[]>();
  const seen = new Set<string>();
  const processes: ProcessMembershipEvidence[] = [];
  let ambiguous = 0, conflicts = 0, unavailable = 0;
  for (const member of observation.candidateMembers) {
    if (!validPid(member.pid) || !validBirth(member.creationTicks) ||
        !validPid(member.anchorPid) || !validBirth(member.anchorCreationTicks) ||
        !Number.isSafeInteger(member.parentPid) || member.parentPid < 0) {
      throw new Error("Malformed or unverified process ancestry identity");
    }
    const processKey = identity(member.pid, member.creationTicks);
    const ownerKey = identity(member.anchorPid, member.anchorCreationTicks);
    if (seen.has(processKey)) throw new Error("Candidate process attributed twice");
    seen.add(processKey);
    const owner = anchors.get(ownerKey);
    const pkg = packages.get(processKey);
    if (!owner || !pkg) throw new Error("Unmatched or recycled owner/process package identity");
    const ids = owner.windowExplicitAppUserModelIds;
    const ambiguousWindows = ids.length > 1;
    if (ambiguousWindows) ambiguous++;
    const packageGroup = pkg.status === "packaged" && pkg.packageFamily
      ? partition(owner.sessionId, pkg.packageFamily) : null;
    const relationship = pkg.status === "unavailable" ? "unavailable" as const
      : pkg.status === "unpackaged" ? "unpackaged" as const
      : pkg.packageFamily === owner.packageFamily ? "same" as const
      : "different" as const;
    if (relationship === "different") conflicts++;
    if (relationship === "unavailable") unavailable++;
    processes.push({
      processKey, visibleOwnerKey: ownerKey, sessionId: owner.sessionId,
      packageStatus: pkg.status, packageFamily: pkg.packageFamily,
      packagePartitionKey: packageGroup,
      packageRelationship: relationship,
      ownerWindowAppIds: [...ids],
      // Only the HWND owner itself has the directly verified window identity.
      singleWindowAppAttribution: member.pid === owner.pid &&
        member.creationTicks === owner.creationTicks && ids.length === 1
        ? partition(owner.sessionId, ids[0]) : null,
      ambiguousWindowAttribution: ambiguousWindows, appCategory: "unverified",
    });
    const ownerRows = ownerPartitions.get(ownerKey) ?? [];
    ownerRows.push(processKey);
    ownerPartitions.set(ownerKey, ownerRows);
    if (packageGroup !== null) {
      const packagedRows = packagePartitions.get(packageGroup) ?? [];
      packagedRows.push(processKey);
      packagePartitions.set(packageGroup, packagedRows);
    }
  }
  processes.sort((a, b) => a.processKey.localeCompare(b.processKey));
  return {
    processes,
    visibleOwnerPartitions: toPartitions(ownerPartitions),
    packagePartitions: toPartitions(packagePartitions),
    ambiguousWindowCandidateProcesses: ambiguous,
    packageConflicts: conflicts,
    unverifiedPackagePids: unavailable,
  };
}
