import { useEffect, useRef, useState } from "react";
import { CheckCheck, ChevronDown, Clock3, Copy, ListFilter, Pause, Play, X } from "lucide-react";
import { CompactSelect } from "./compact-select";
import { nativeRuntime } from "../hooks/use-monitor";
import type { PortSnapshot } from "../hooks/use-port-monitor";
import { clampDrawerHeight, readDrawerHeight } from "../lib/drawer-layout";
import { useWorkspacePreference } from "../lib/workspace-preferences";

type EventKind = "opened" | "closed" | "html" | "error";
type NetworkEvent = {
  id: number; at: number; kind: EventKind;
  pid: number | null; port: number | null; text: string;
};
const MAX_EVENTS = 200;
const keyOf = (pid: number, port: number, started: number | null) => pid + ":" + port + ":" + (started ?? "?");
type Props = {
  open: boolean; snapshot: PortSnapshot | null; onClose: () => void;
  onCopy: (value: string) => void;
  onOpenPorts: () => void;
};
export function DiagnosticDrawer({ open, snapshot, onClose, onCopy, onOpenPorts }: Props) {
  const [events, setEvents] = useState<NetworkEvent[]>([]);
  const [kind, setKind] = useWorkspacePreference("drawerKind");
  const [height, setHeight] = useState(readDrawerHeight);
  const [paused, setPaused] = useState(false);
  const previous = useRef<PortSnapshot | null>(null);
  const sequence = useRef(0);
  const resize = useRef<(() => void) | null>(null);
  const drawer = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!snapshot || snapshot.sequence === 0) return;
    const last = previous.current;
    previous.current = snapshot;
    if (!last || paused) return;
    const old = new Map(last.entries.map(row => [keyOf(row.pid, row.port, row.startedAt), row]));
    const next = new Map(snapshot.entries.map(row => [keyOf(row.pid, row.port, row.startedAt), row]));
    const pending: NetworkEvent[] = [];
    const add = (kind: EventKind, pid: number | null, port: number | null, text: string) => {
      if (pending.length >= 70) return;
      pending.push({ id: ++sequence.current, at: snapshot.capturedAt, kind, pid, port, text });
    };
    for (const [key, row] of next) {
      if (!old.has(key)) add("opened", row.pid, row.port, "Listener opened");
      const before = old.get(key)?.http?.state;
      if (row.http?.state === "html" && before !== "html") {
        add("html", row.pid, row.port, "HTML service identified" + (row.http.title ? " · " + row.http.title : ""));
      }
    }
    for (const [key, row] of old) {
      if (!next.has(key)) add("closed", row.pid, row.port, "Listener disappeared");
    }
    if (snapshot.error && snapshot.error !== last.error) {
      add("error", null, null, snapshot.error);
    }
    if (pending.length) setEvents(list => [...pending.reverse(), ...list].slice(0, MAX_EVENTS));
  }, [snapshot, paused]);
  useEffect(() => () => resize.current?.(), []);

  const onResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    resize.current?.();
    const original = height;
    const y = event.clientY;
    const prior = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    let next = original;
    const move = (e: PointerEvent) => {
      next = clampDrawerHeight(original - (e.clientY - y));
      drawer.current?.style.setProperty("height", next + "px");
    };
    const done = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", done);
      document.body.style.userSelect = prior;
      resize.current = null;
    };
    const up = (e: PointerEvent) => {
      move(e); done(); setHeight(next);
      try { localStorage.setItem("task.drawerHeight", String(next)); } catch { /* optional */ }
    };
    resize.current = done;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", done);
  };
  const shown = kind === "all" ? events : events.filter(item => item.kind === kind);
  return <section className={"task-debug-drawer" + (open ? " open" : "")} ref={drawer}
    style={{ height: open ? height + "px" : 0 }}
    aria-label="Diagnostic drawer" aria-hidden={!open}>
    {open && <>
      <div className="task-debug-resizer" role="separator" tabIndex={0}
        aria-orientation="horizontal" aria-label="Resize diagnostic drawer"
        aria-valuemin={140} aria-valuemax={500} aria-valuenow={height}
        onPointerDown={onResize}
        onKeyDown={event => {
          if (event.key === "Home") {
            event.preventDefault(); setHeight(230);
            try { localStorage.setItem("task.drawerHeight", "230"); } catch { /* optional */ }
            return;
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const next = clampDrawerHeight(height + (event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 40 : 10));
          setHeight(next);
          try { localStorage.setItem("task.drawerHeight", String(next)); } catch { /* optional */ }
        }}
      />
      <div className="task-debug-toolbar">
        <span className="task-debug-title"><Clock3 size={14}/> Activity</span>
        <span className="task-debug-count">{events.length} recorded events</span>
        <div className="task-debug-actions">
          <CompactSelect ariaLabel="Activity event type" value={kind} onChange={setKind}
            options={[{value:"all",label:"All events"},{value:"opened",label:"Opened"},{value:"closed",label:"Closed"},{value:"html",label:"HTML"},{value:"error",label:"Errors"}] as const}
            triggerContent={<><ListFilter size={12}/><span>{({all:"All events",opened:"Opened",closed:"Closed",html:"HTML",error:"Errors"})[kind]}</span><ChevronDown size={11}/></>}/>
          <button onClick={() => setPaused(value => !value)} title={paused ? "Resume recording" : "Pause recording"}
            aria-label={paused ? "Resume activity recording" : "Pause activity recording"}>
            {paused ? <Play size={13}/> : <Pause size={13}/>}</button>
          <button onClick={() => onCopy(JSON.stringify(events, null, 2))}
            title="Copy recorded event JSON" aria-label="Copy activity events"><Copy size={13}/></button>
          <button onClick={() => setEvents([])} title="Clear activity list" aria-label="Clear activity events"><CheckCheck size={13}/></button>
          <span className="toolbar-separator"/>
          <button onClick={onClose} title="Close drawer" aria-label="Close diagnostic drawer"><X size={14}/></button>
        </div>
      </div>
      <div className="task-debug-list" role="log" aria-live="off">
        {shown.map(event => <button type="button" key={event.id} className="task-debug-event"
          title={event.port ? "See port :" + event.port : event.text}
          onClick={() => { if (event.port) onOpenPorts(); }}>
          <span className={"task-debug-severity " + event.kind}>{event.kind.toUpperCase()}</span>
          <time>{new Date(event.at).toLocaleTimeString(undefined, { hour12: false })}</time>
          <span className="task-debug-event-text">{event.text}</span>
          <span className="task-debug-event-pid">{event.pid != null ? "PID " + event.pid : "System"}</span>
          <span className="task-debug-event-port">{event.port ? ":" + event.port : "—"}</span>
        </button>)}
        {shown.length === 0 && <div className="task-debug-empty">
          {nativeRuntime
            ? "No recorded changes yet. Task records new and closed listeners without storing an unbounded event history."
            : "The activity log requires native Windows instrumentation. Browser preview does not invent events."}
        </div>}
      </div>
      <div className="task-debug-footer">Local-only activity log · {MAX_EVENTS} events maximum · {paused ? "Recording paused" : "Recording live"} · no automatic export</div>
    </>}
  </section>;
}
