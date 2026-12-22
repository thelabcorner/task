import {useId, useState} from "react";
import {useModalInteraction} from "../hooks/use-modal-interaction";
import {AlertTriangle, Plus, Save, Trash2, X} from "lucide-react";
import {Button} from "./ui/button";
import {Spinner} from "./ui/workbench";
import {CompactSelect} from "./compact-select";
import type {StartupRow} from "../lib/startup-inventory";

export type StartupDestination = "userRun" | "machineRun" | "userOnce" | "machineOnce"
  | "machineRun32" | "machineOnce32";
export type StartupChange = {
  action:"create" | "update" | "delete" | "toggle";
  id?:string; expectedCommand?:string; expectedEnabled?:boolean;
  name?:string; command?:string; target?:StartupDestination;
};
export type StartupEditorMode = "create" | "update" | "delete";
type Props = {
  mode:StartupEditorMode;
  row:StartupRow | null;
  busy:boolean;
  error:string | null;
  onClose:()=>void;
  onSubmit:(change:StartupChange)=>void;
};
const DESTINATIONS:{value:StartupDestination;label:string;description:string}[]=[
  {value:"userRun",label:"Current user · Every sign-in",description:"HKCU Run · no elevation required"},
  {value:"userOnce",label:"Current user · Next sign-in only",description:"HKCU RunOnce"},
  {value:"machineRun",label:"All users · Every sign-in",description:"HKLM Run · requires administrator rights"},
  {value:"machineOnce",label:"All users · Next sign-in only",description:"HKLM RunOnce · requires elevation"},
  {value:"machineRun32",label:"All users · 32-bit Run",description:"HKLM Run · WOW64 32-bit view, admin required"},
  {value:"machineOnce32",label:"All users · 32-bit RunOnce",description:"HKLM RunOnce · WOW64 32-bit view, admin required"},
];

/** Transactional, explicit editing—never mutate merely by selecting an entry. */
export function StartupMutationDialog({mode,row,busy,error,onClose,onSubmit}:Props){
  const [name,setName]=useState(mode==="create"?"":row?.name??"");
  const [command,setCommand]=useState(mode==="create"?"":row?.command??"");
  const [target,setTarget]=useState<StartupDestination>("userRun");
  const heading=mode==="create"?"Add startup entry":mode==="update"?"Edit startup entry":"Delete startup entry";
  const nameId=useId(),commandId=useId();
  const invalid=mode!=="delete" && (
    !name.trim() || name.length>160 || /[\u0000-\u001f]/.test(name) ||
    !command.trim() || command.length>4096 || /[\u0000-\u001f]/.test(command)
  );
  const modal=useModalInteraction(true,onClose,busy,mode==="delete"?'button[data-modal-cancel]':"input");
  const submit=()=>{
    if(busy||invalid)return;
    if(mode==="create")onSubmit({action:"create",name:name.trim(),command:command.trim(),target});
    else if(row&&mode==="update")onSubmit({
      action:"update",id:row.id,expectedCommand:row.command,expectedEnabled:row.enabled,
      name:name.trim(),command:command.trim(),
    });
    else if(row)onSubmit({action:"delete",id:row.id,expectedCommand:row.command,
      expectedEnabled:row.enabled});
  };
  return <div className="startup-modal-backdrop" role="presentation"
    onPointerDown={event=>{if(event.target===event.currentTarget&&!busy)onClose();}}>
    <section ref={modal} tabIndex={-1} role="dialog" aria-modal="true" aria-label={heading} className="startup-editor">
      <header className="startup-editor-heading">
        <div><strong>{heading}</strong><small>{mode==="create"
          ?"Register a Windows startup command"
          :mode==="update"?"Update the selected registry startup value"
          :"Permanently remove this source entry"}</small></div>
        <Button size="icon-sm" variant="ghost" aria-label="Close dialog" disabled={busy}
          onClick={onClose}><X size={14}/></Button>
      </header>
      {mode!=="delete"?<form onSubmit={event=>{event.preventDefault();submit();}}>
        <label className="startup-editor-label" htmlFor={nameId}>Application name</label>
        <input id={nameId} className="startup-editor-input" value={name}
          maxLength={160} placeholder="My application" onChange={event=>setName(event.target.value)}
          required disabled={busy}/>
        <label className="startup-editor-label" htmlFor={commandId}>Startup command</label>
        <textarea id={commandId} className="startup-editor-input startup-editor-command"
          value={command} rows={3} maxLength={4096} spellCheck={false}
          placeholder={'"C:\\Program Files\\Example\\example.exe" --background'}
          onChange={event=>setCommand(event.target.value)} required disabled={busy}/>
        <div className="startup-editor-hint">The command is stored as-is and runs on sign-in. It is never executed by Task when you save it.</div>
        {mode==="create"&&<div className="startup-editor-destination">
          <label className="startup-editor-label">Startup location</label>
          <CompactSelect ariaLabel="Startup entry destination" value={target}
            options={DESTINATIONS} onChange={setTarget} disabled={busy}/>
          <small>{DESTINATIONS.find(item=>item.value===target)?.description}</small>
        </div>}
        {mode==="update"&&<p className="startup-editor-source" title={row?.location}>{row?.location}</p>}
        {error&&<p className="startup-editor-error" role="alert">{error}</p>}
        <footer className="startup-editor-actions">
          <Button variant="ghost" type="button" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button type="submit" className="startup-editor-busy" aria-busy={busy||undefined} disabled={Boolean(invalid)||busy}>
            {busy?<Spinner size={13}/>:mode==="create"?<Plus size={13}/>:<Save size={13}/>}
            {busy?"Saving…":mode==="create"?"Add entry":"Save changes"}
          </Button>
        </footer>
      </form>:<>
        <div className="startup-delete-warning">
          <AlertTriangle size={20}/>
          <div><strong>Remove “{row?.name}” from startup?</strong>
            <p>This removes the actual registry value or shortcut. The application itself is not uninstalled. This action cannot be automatically undone.</p>
            <code>{row?.location}</code></div>
        </div>
        {error&&<p className="startup-editor-error" role="alert">{error}</p>}
        <footer className="startup-editor-actions">
          <Button variant="ghost" data-modal-cancel onClick={onClose} disabled={busy}>Cancel</Button>
          <Button variant="destructive" className="startup-editor-busy" aria-busy={busy||undefined} disabled={busy} onClick={submit}>
            {busy?<Spinner size={13}/>:<Trash2 size={13}/>}
            {busy?"Removing…":"Delete entry"}
          </Button>
        </footer>
      </>}
    </section>
  </div>;
}
