import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, ExternalLink, Fingerprint, ShieldAlert } from "lucide-react";
import { BusyLabel, EmptyRow, GroupHeader, PathValue, PropertyRow, Spinner, WbButton } from "./ui/workbench";
import { nativeRuntime } from "../hooks/use-monitor";
import type { ProcessRow } from "../lib/processes";
import { bytes, processKey } from "../lib/processes";
import { getProcessReputation, getReputationWorkState,
  setProcessReputation, subscribeReputationIdentity } from "../lib/process-reputation-store";
import { useWorkspacePreference } from "../lib/workspace-preferences";

type ImageMetadata = {
  pid: number; creationTicks: string; executablePath: string | null;
  commandLine: string | null; commandLineTruncated: boolean;
  companyName: string | null; fileDescription: string | null; productName: string | null;
  fileVersion: string | null; productVersion: string | null; originalFilename: string | null;
  publisherVerified: boolean; commandLineSource: string; versionSource: string;
  commandLineNote: string | null;
};
type HashResult = { sha256: string; fileSizeBytes: number; executablePath: string; fileMayHaveChanged: boolean };
type Report = { sha256: string; found: boolean; malicious: number; suspicious: number;
  harmless: number; undetected: number; engineTotal: number;
  lastAnalysisDate: number | null; permalink: string };

type CopyHandler = (value: string) => void;
const clipboardCopy: CopyHandler = value => { void navigator.clipboard?.writeText(value); };

/** One provenance fact in the shared PropertyRow grammar (hover copy lane). */
function CopyableField({ label, value, kind = "text", onCopy = clipboardCopy }: {
  label: string; value: string | number | null; kind?: "text" | "path" | "mono"; onCopy?: CopyHandler;
}) {
  const has = value != null && value !== "";
  const text = has ? String(value) : "Unavailable";
  return <PropertyRow label={label} stacked={kind !== "text"} copy={has ? text : undefined} onCopy={onCopy}
    title={text}>
    {!has ? <span className="wb-muted">Unavailable</span>
      : kind === "path" ? <PathValue path={text}/>
      : kind === "mono" ? <span className="wb-path provenance-multiline">{text}</span>
      : text}
  </PropertyRow>;
}

export function ProcessImageDetails({ row, onCopy }: { row: ProcessRow; onCopy?: CopyHandler }) {
  const identity = row.pid + ":" + (row.creationTicks ?? row.startedAt);
  const [imageState, setImageState] = useState<{ identity: string; data: ImageMetadata } | null>(null);
  const metadata = imageState?.identity === identity ? imageState.data : null;
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let alive = true;
    setImageState(null); setError(null); setLoading(true);
    if (!nativeRuntime) { setLoading(false); return; }
    void invoke<ImageMetadata>("get_process_metadata", {
      pid: row.pid, startedAt: row.startedAt, creationTicks: row.creationTicks ?? null,
    }).then(result => {
        if (!alive) return;
        if (row.creationTicks && result?.creationTicks !== row.creationTicks)
          throw new Error("Image identity changed; refresh the process selection.");
        setImageState({ identity, data: result });
      })
      .catch(cause => { if (alive) setError(String(cause)); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [row.pid, row.startedAt, row.creationTicks]);
  return <div className="provenance-panel" aria-label="Executable provenance">
    {loading && <BusyLabel reveal>Reading executable metadata</BusyLabel>}
    {error && <div className="wb-alert" role="alert"><AlertCircle aria-hidden="true"/><span>{error}</span></div>}
    {!nativeRuntime && <EmptyRow>Image metadata requires the Windows desktop app.</EmptyRow>}
    {metadata && <>
      <GroupHeader label="Executable identity" flush/>
      <CopyableField label="Image path" value={metadata.executablePath} kind="path" onCopy={onCopy}/>
      <CopyableField label="Command line" value={metadata.commandLine} kind="mono" onCopy={onCopy}/>
      {metadata.commandLineTruncated && <p className="wb-note provenance-note">Command line truncated at 32 KiB.</p>}
      {metadata.commandLineNote && <p className="wb-note provenance-note">{metadata.commandLineNote}</p>}
      <GroupHeader label="File version resource"/>
      <CopyableField label="Description" value={metadata.fileDescription} onCopy={onCopy}/>
      <CopyableField label="Company (unverified)" value={metadata.companyName} onCopy={onCopy}/>
      <CopyableField label="Product" value={metadata.productName} onCopy={onCopy}/>
      <CopyableField label="File version" value={metadata.fileVersion} onCopy={onCopy}/>
      <CopyableField label="Product version" value={metadata.productVersion} onCopy={onCopy}/>
      <CopyableField label="Original filename" value={metadata.originalFilename} onCopy={onCopy}/>
      <p className="wb-note provenance-note"><ShieldAlert aria-hidden="true"/>
        Company fields come from executable resources and can be spoofed. They do not prove digital signature or publisher authenticity.</p>
    </>}
  </div>;
}

export function ProcessReputation({ row, onCopy }: { row: ProcessRow; onCopy?: CopyHandler }) {
  // The sampler's exact FILETIME token is the store key. Using startedAt
  // seconds here made successful manual checks invisible in the VT column.
  const identity = processKey(row);
  const scoreIdentity=identity;
  const subscribe=useCallback((listener:()=>void)=>subscribeReputationIdentity(scoreIdentity,listener),[scoreIdentity]);
  const scoreSnapshot=useCallback(()=>getProcessReputation(scoreIdentity),[scoreIdentity]);
  const workSnapshot=useCallback(()=>getReputationWorkState(scoreIdentity),[scoreIdentity]);
  const columnScore=useSyncExternalStore(subscribe,scoreSnapshot);
  const columnWork=useSyncExternalStore(subscribe,workSnapshot);
  const selectedIdentity = useRef(identity);
  selectedIdentity.current = identity;
  const [hashState, setHashState] = useState<{ identity: string; data: HashResult } | null>(null);
  const [reportState, setReportState] = useState<{ identity: string; data: Report } | null>(null);
  const hash = hashState?.identity === identity ? hashState.data : null;
  const report = reportState?.identity === identity ? reportState.data : null;
  const [apiKey, setApiKey] = useState("");
  const [sigcheckPath, setSigcheckPath] = useState(""); // Optional manual override only.
  const [detectedSigcheck, setDetectedSigcheck] = useState<string | null>(null);
  const [acceptedTerms, setAcceptedTerms] = useWorkspacePreference("vtAcceptedTerms");
  const [, setVtAutoLookup] = useWorkspacePreference("vtAutoLookup");
  const [reportSource, setReportSource] = useState<"api"|"sigcheck">("api");
  const [busy, setBusy] = useState<"hash" | "lookup" | "install" | "sigcheck" | "open" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!nativeRuntime) return;
    let live = true;
    void invoke<string | null>("locate_sigcheck").then(path => {
      if (live) setDetectedSigcheck(path);
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  useEffect(() => { setHashState(null); setReportState(null); setBusy(null); setError(null); }, [identity]);
  const generateHash = async () => {
    if (busy) return;
    const requestedIdentity = identity;
    setBusy("hash"); setError(null); setReportState(null);
    try {
      const value = await invoke<HashResult>("hash_process_image", { pid: row.pid, startedAt: row.startedAt });
      if (selectedIdentity.current === requestedIdentity) setHashState({ identity: requestedIdentity, data: value });
    } catch (cause) { if (selectedIdentity.current === requestedIdentity) setError(String(cause)); }
    finally { if (selectedIdentity.current === requestedIdentity) setBusy(null); }
  };
  const query = async () => {
    if (busy || !apiKey.trim() || !nativeRuntime) return;
    const requestedIdentity = identity;
    setBusy("lookup"); setError(null);
    try {
      const value = await invoke<Report>("lookup_virustotal_process", {
        pid:row.pid, startedAt:row.startedAt, apiKey:apiKey.trim(),
      });
      if (hash && value.sha256 !== hash.sha256) {
        throw new Error("The on-disk executable changed since its last local hash");
      }
      if (selectedIdentity.current === requestedIdentity) {
        setReportState({ identity: requestedIdentity, data: value });setReportSource("api");
        setProcessReputation(requestedIdentity, {sha256:value.sha256, found:value.found,
          detections:value.malicious+value.suspicious, engines:value.engineTotal,provider:"api"});
      }
    } catch (cause) { if (selectedIdentity.current === requestedIdentity) setError(String(cause)); }
    finally { if (selectedIdentity.current === requestedIdentity) setBusy(null); }
  };
  const querySigcheck = async () => {
    if (busy || !acceptedTerms || !nativeRuntime) return;
    const requestedIdentity = identity;
    setBusy(sigcheckPath || detectedSigcheck ? "sigcheck" : "install");setError(null);
    try {
      // A single native request installs only when missing and authorized,
      // then verifies the signed tool and queries. No install/query IPC race.
      const value = await invoke<Report>("lookup_virustotal_sigcheck", {
        pid:row.pid, startedAt:row.startedAt, sigcheckPath, acceptedTerms,
      });
      if (!sigcheckPath && selectedIdentity.current === requestedIdentity) {
        void invoke<string | null>("locate_sigcheck").then(path => {
          if (selectedIdentity.current === requestedIdentity) setDetectedSigcheck(path);
        }).catch(() => {});
      }
      if (selectedIdentity.current === requestedIdentity) {
        setReportState({identity:requestedIdentity,data:value});setReportSource("sigcheck");
        setProcessReputation(requestedIdentity, {sha256:value.sha256,found:value.found,
          detections:value.malicious,engines:value.engineTotal,provider:"sigcheck"});
      }
    } catch(cause) {
      if(selectedIdentity.current===requestedIdentity){
        setError(String(cause));
        // A provider failure is not a reputation verdict. Retain the local
        // executable hash so the user can inspect the public report URL or
        // explicitly switch to the authorized Rust VirusTotal API path.
        if(!hashState || hashState.identity!==requestedIdentity){
          try {
            const value=await invoke<HashResult>("hash_process_image",
              {pid:row.pid,startedAt:row.startedAt});
            if(selectedIdentity.current===requestedIdentity){
              setHashState({identity:requestedIdentity,data:value});
            }
          } catch { /* Preserve the original provider error, not a guessed score. */ }
        }
      }
    }
    finally {if(selectedIdentity.current===requestedIdentity)setBusy(null);}
  };
  const openReport = async () => {
    const sha256=hash?.sha256??report?.sha256;
    if (!sha256 || busy) return;
    setBusy("open"); setError(null);
    try { await invoke("open_virustotal_file", { sha256 }); }
    catch (cause) { setError(String(cause)); }
    finally { setBusy(null); }
  };
  const detections = report ? report.malicious + report.suspicious : null;
  const evaluated = report?.engineTotal ?? null;
  return <div className="provenance-panel" aria-label="VirusTotal reputation">
    <GroupHeader label="Local SHA-256" flush/>
    <p className="wb-note provenance-note"><Fingerprint aria-hidden="true"/>
      Task never uploads executable contents or sends a process name or command line. A VirusTotal report lookup discloses the SHA-256 hash to VirusTotal and may be recorded there.</p>
    <div className="provenance-actions">
      <WbButton variant="outline" disabled={!nativeRuntime || !!busy} aria-busy={busy === "hash"} onClick={() => void generateHash()}>
        {busy === "hash" ? <Spinner/> : <Fingerprint aria-hidden="true"/>}
        {busy === "hash" ? "Hashing…" : hash ? "Recalculate hash" : "Calculate local SHA-256"}
      </WbButton>
    </div>
    {(hash || report) && <>
      {!hash && report && <CopyableField label="SHA-256" value={report.sha256} kind="mono" onCopy={onCopy}/>}
    {hash && <>
      <CopyableField label="SHA-256" value={hash.sha256} kind="mono" onCopy={onCopy}/>
      <CopyableField label="File size" value={bytes(hash.fileSizeBytes)} onCopy={onCopy}/>
      <p className="wb-note provenance-note">The hash describes the executable bytes read from disk, not the process's in-memory code or its behavior.</p>
    </>}
      <div className="provenance-actions">
        <WbButton variant="outline" onClick={() => void openReport()} disabled={!!busy}>
          <ExternalLink aria-hidden="true"/> Open VirusTotal report
        </WbButton>
      </div>
    </>}
    <GroupHeader label="Native VirusTotal API · Rust"/>
      <p className="wb-note provenance-note">One click hashes the selected executable locally, then queries the official HTTPS API. Requires an authorized API key; public API keys cannot be used in commercial integrations without suitable licensing.</p>
      <div className="provenance-key">
        <input type="password" aria-label="VirusTotal API key" autoComplete="off" spellCheck={false}
          placeholder="API key · this session only" value={apiKey}
          onChange={event => setApiKey(event.target.value)} maxLength={256}/>
        <WbButton variant="outline" disabled={!apiKey.trim() || !!busy} aria-busy={busy==="lookup"}
          onClick={() => void query()}>{busy==="lookup"&&<Spinner/>}{busy==="lookup"?"Checking…":"Check natively"}</WbButton>
      </div>
    <GroupHeader label="Keyless · Microsoft Sigcheck"/>
    <p className="wb-note provenance-note">Sigcheck is downloaded from Microsoft into Task's local app data on the first consented lookup if missing. Microsoft Authenticode verification runs before execution. Query-only (-v): never uploads file contents. Automatic hash-only queries can be enabled separately in Settings.</p>
    <div className="provenance-key">
      <input type="text" aria-label="Sigcheck executable path" spellCheck={false}
        placeholder="Automatic · Microsoft download or existing install" value={sigcheckPath}
        onChange={event=>setSigcheckPath(event.target.value)} maxLength={4096}/>
    </div>
    <label className="wb-note provenance-note provenance-consent">
      <input type="checkbox" checked={acceptedTerms} onChange={event=>{
        setAcceptedTerms(event.target.checked);
        if(!event.target.checked)setVtAutoLookup(false);
      }}/>
      <span>I accept VirusTotal's terms and Microsoft's Sysinternals license for this lookup.</span>
    </label>
    <div className="provenance-actions">
      <WbButton variant="outline" disabled={!nativeRuntime||!acceptedTerms||!!busy} aria-busy={busy==="install"||busy==="sigcheck"}
        onClick={()=>{void querySigcheck();}}>
        {busy==="install"||busy==="sigcheck"?<Spinner/>:<Fingerprint aria-hidden="true"/>}{busy==="install"?"Downloading & verifying Sigcheck…"
          :busy==="sigcheck"?"Checking…":(sigcheckPath||detectedSigcheck)?"Check with Sigcheck · no API key"
          :"Download Sigcheck & check · no API key"}
      </WbButton>
      <a className="wb-link" href="https://learn.microsoft.com/en-us/sysinternals/downloads/sigcheck"
        target="_blank" rel="noopener noreferrer">Get Sigcheck from Microsoft</a>
    </div>
      {report && <div className="provenance-reputation">
        {report.found ? <>
          <strong className={detections ? "detected" : undefined}>
            {detections} / {evaluated} detections or suspicions</strong>
           <span>{reportSource==="sigcheck"
             ?"Sigcheck detection ratio · detailed engine categories unavailable"
             :report.malicious+" malicious · "+report.suspicious+" suspicious · "+report.harmless+" harmless · "+report.undetected+" undetected"}</span>
          <small>{report.lastAnalysisDate ? "Last analysis: " + new Date(report.lastAnalysisDate * 1000).toLocaleString() : "Analysis date unavailable"}</small>
        </> : <span>No report found for this SHA-256. Unknown does not mean safe.</span>}
      </div>}
      {!report && columnScore && <div className="provenance-reputation">
        <strong className={columnScore.detections?"detected":undefined}>
          {columnScore.found?columnScore.detections+"/"+columnScore.engines+" detections":"Unknown · no VirusTotal report"}
        </strong>
        <span>Shared {columnScore.provider==="sigcheck"?"Sigcheck":"VirusTotal API"} lookup from the process column.</span>
      </div>}
      {!report && (columnWork?.status==="queued"||columnWork?.status==="checking") &&
        (columnWork.status==="checking"
          ? <BusyLabel className="provenance-note">Checking this executable's reputation</BusyLabel>
          : <p className="wb-note provenance-note">Queued for an automatic Sigcheck lookup…</p>)}
      {!report && columnWork?.status==="failed" &&
        <p className="wb-note provenance-note" role="alert">Automatic lookup failed: {columnWork.message}</p>}
    {error && <div className="wb-alert" role="alert"><AlertCircle aria-hidden="true"/><span>{error}</span></div>}
    <p className="wb-note provenance-note">No detections does not establish safety. Antivirus reputations are advisory, not a replacement for local security controls.</p>
  </div>;
}
