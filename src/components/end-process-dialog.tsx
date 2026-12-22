import {AlertCircle, CheckCircle2, ShieldAlert, Square, X, RefreshCw} from "lucide-react";
import {Button} from "./ui/button";
import {Spinner,ProgressLine} from "./ui/workbench";
import {ProcessIcon} from "./process-icon";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import {bytes, type ProcessRow} from "../lib/processes";
import {QUICK_END_SHORTCUT} from "../lib/process-termination";
import type {BulkProcessProgress} from "../lib/process-bulk-actions";
import "./end-process-dialog.css";

type Props={
  row:ProcessRow; live:boolean; verified:boolean; verifying:boolean; busy:boolean;
  verificationError:string|null; mutationError:string|null;
  onClose:()=>void; onRetry:()=>void; onEnd:()=>void;
};
export function EndProcessDialog({row,live,verified,verifying,busy,verificationError,mutationError,onClose,onRetry,onEnd}:Props){
  const modal=useModalInteraction(true,onClose,busy,"[data-modal-cancel]");
  const status=busy?"Requesting termination…":!live?"Process is no longer in the live inventory":verificationError?"Identity verification failed":verifying?"Verifying process identity…":verified?"Process identity verified":"Identity unavailable";
  const canEnd=live&&verified&&!busy&&!verifying&&!verificationError;
  const canRetry=live&&!busy&&!verifying&&!!verificationError;
  return <div className="dialog-scrim end-process-scrim" onMouseDown={event=>{if(event.target===event.currentTarget&&!busy)onClose();}}>
    <section ref={modal} tabIndex={-1} className="end-process-dialog" role="alertdialog" aria-modal="true" aria-busy={busy||undefined} aria-labelledby="confirm-title" aria-describedby="confirm-description">
      <header className="end-process-header">
        <ShieldAlert size={17} className="end-process-alert" aria-hidden="true"/>
        <h2 id="confirm-title">End process?</h2>
        <Button size="icon-sm" variant="ghost" aria-label="Close termination dialog" disabled={busy} onClick={onClose}><X size={14}/></Button>
      </header>
      <div className="end-process-body">
        <div className="end-process-target">
          <ProcessIcon executable={row.executable} name={row.name} large/>
          <div className="end-process-identity">
            <strong title={row.name}>{row.name}</strong>
            <small>PID <span>{row.pid}</span><span className="end-process-dot">·</span>{Number.isFinite(row.memory)?bytes(row.memory):"Memory unavailable"}</small>
          </div>
        </div>
        <div className="end-process-path" title={row.executable??"Executable path unavailable"}><span>Executable</span><code>{row.executable??"Unavailable"}</code></div>
        <p id="confirm-description" className="end-process-warning">Ends this process immediately. Unsaved work may be lost and dependent applications may be interrupted.</p>
        <div className="end-process-verification" data-state={busy||live&&verifying?"pending":live&&verified&&!verificationError?"ready":"unavailable"} role="status">
          {busy||live&&verifying?<Spinner size={13}/>:live&&verified&&!verificationError?<CheckCircle2 size={14}/>:<AlertCircle size={14}/>}
          <span>{status}</span>
          {canRetry&&<Button size="sm" variant="ghost" onClick={onRetry}><RefreshCw size={12}/> Retry</Button>}
        </div>
        {(verificationError||mutationError)&&<div className="end-process-error" role="alert">{verificationError??mutationError}</div>}
      </div>
      <footer className="end-process-footer">
        <div className="end-process-shortcut" title="From the live process grid, Shift+Delete skips this dialog for one visible process with an exact identity."><kbd>Shift</kbd><kbd>Del</kbd><span>Quick end</span></div>
        <div className="end-process-actions">
          <Button size="sm" variant="outline" data-modal-cancel disabled={busy} onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="destructive" disabled={!canEnd} onClick={onEnd}>{busy?<Spinner size={13}/>:<Square size={13}/>} {busy?"Ending…":"End process"}</Button>
        </div>
      </footer>
      <span className="sr-only">Quick end uses {QUICK_END_SHORTCUT} in the live process grid. Windows checks the exact process identity and protects restricted processes.</span>
    </section>
  </div>;
}

type BulkProps={
  rows:readonly ProcessRow[]; treeName?:string; busy:boolean; stopping:boolean;
  progress:BulkProcessProgress|null; onClose:()=>void; onStop:()=>void; onEnd:()=>void;
};
export function BulkEndProcessDialog({rows,treeName,busy,stopping,progress,onClose,onStop,onEnd}:BulkProps){
  const modal=useModalInteraction(true,onClose,busy,"[data-modal-cancel]");
  const eligible=rows.filter(row=>row.pid>4).length;
  const title=treeName?"End process tree?":"End "+eligible.toLocaleString()+" processes?";
  return <div className="dialog-scrim end-process-scrim" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)onClose();}}>
    <section ref={modal} tabIndex={-1} className="end-process-dialog end-process-bulk" role="alertdialog" aria-modal="true" aria-busy={busy||undefined} aria-labelledby="bulk-confirm-title" aria-describedby="bulk-confirm-description">
      <header className="end-process-header"><ShieldAlert size={17} className="end-process-alert" aria-hidden="true"/><h2 id="bulk-confirm-title">{title}</h2><Button size="icon-sm" variant="ghost" aria-label="Close termination dialog" disabled={busy} onClick={onClose}><X size={14}/></Button></header>
      <div className="end-process-body">
        {treeName&&<div className="end-process-tree-label"><strong>{treeName}</strong><small>Captured descendants · children first</small></div>}
        <p id="bulk-confirm-description" className="end-process-warning">Unsaved work may be lost. Each process is checked against Windows before termination.{treeName?" Newly created descendants are not included.":""}</p>
        <div className="end-process-bulk-summary"><strong>{eligible.toLocaleString()} targets</strong>{rows.length>eligible&&<span>{rows.length-eligible} system PIDs skipped</span>}<span>{rows.length.toLocaleString()} selected</span></div>
        <div className="end-process-target-list" role="list" aria-label="Captured process targets" tabIndex={0}>
          {rows.map(row=><div role="listitem" key={row.pid+":"+(row.creationTicks??row.startedAt)}><ProcessIcon executable={row.executable} name={row.name}/><strong title={row.executable??row.name}>{row.name}</strong><span>PID {row.pid}</span>{row.pid<=4&&<small>Skip</small>}</div>)}
        </div>
        {busy&&<div className="end-process-progress" role="status"><span>{stopping?"Stopping after current process…":"Processed "+(progress?.processed??0)+" / "+rows.length}</span><ProgressLine label="Process termination progress" value={(progress?.processed??0)/Math.max(1,rows.length)*100}/><small>{progress?.success??0} requested · {progress?.failed??0} failed · {progress?.skipped??0} skipped</small></div>}
      </div>
      <footer className="end-process-footer"><span className="end-process-shortcut">Confirmation required for bulk actions</span><div className="end-process-actions">
        <Button size="sm" variant="outline" data-modal-cancel disabled={stopping} onClick={busy?onStop:onClose}>{stopping?"Stopping…":busy?"Stop remaining":"Cancel"}</Button>
        <Button size="sm" variant="destructive" disabled={busy||!eligible} onClick={onEnd}>{busy?<Spinner size={13}/>:<Square size={13}/>} {busy?"Ending…":treeName?"End tree":"End "+eligible.toLocaleString()}</Button>
      </div></footer>
    </section>
  </div>;
}
