/**
 * Source-bound W17 sidecar preimage attestation. Purely local, non-shipping.
 * The current Task shipping binary is deliberately NOT consulted by this
 * verifier: its hash changes when Task is rebuilt, independently of the
 * historical isolated-stage evidence. No schema is release-certified.
 */
import {createHash} from "node:crypto";
import {existsSync, lstatSync, readFileSync} from "node:fs";
import {join} from "node:path";

const DIGEST=/^[0-9a-f]{64}$/;
const hash=path=>createHash("sha256").update(readFileSync(path)).digest("hex");

export function verifyPriorSidecar(stage, receipt, releaseMcpDigest) {
  const before=receipt.replacedOldStagedSidecarSha256;
  if (!DIGEST.test(before??"") || before===releaseMcpDigest) {
    throw Error("missing or invalid previous-sidecar historical digest");
  }
  const preimage=join(stage,"vectoripc-prior-stage-sidecar.bin");
  const exists=existsSync(preimage);
  switch (receipt.schema) {
    case "task-vectoripc-w17-matched-sidecar-staging/1":
      if (exists) throw Error("legacy receipt cannot claim a v2 sidecar preimage");
      return {previousSidecarPreimageVerified:false,
        previousSidecarSourceHistoryVerified:false};
    case "task-vectoripc-w17-matched-sidecar-staging/2":
      if (!exists || !lstatSync(preimage).isFile() || lstatSync(preimage).isSymbolicLink()
        || hash(preimage)!==before || receipt.shippingAtStagingSha256!==before) {
        throw Error("source-bound prior sidecar preimage is missing or tampered");
      }
      return {previousSidecarPreimageVerified:true,
        previousSidecarSourceHistoryVerified:true};
    default:
      throw Error("unrecognized sidecar receipt schema");
  }
}
