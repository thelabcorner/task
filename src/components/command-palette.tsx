import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, Command, CornerDownLeft, Search, X } from "lucide-react";
import { matchCommands, matchProcesses, type CommandId, type TaskCommand } from "../lib/command-registry";
import type { ProcessRow } from "../lib/processes";
import { bytes } from "../lib/processes";
import { ProcessIcon } from "./process-icon";

type Props = {
  open: boolean;
  onClose: () => void;
  rows: readonly ProcessRow[];
  selected: ProcessRow | null;
  nativeMode: boolean;
  onCommand: (id: CommandId) => void;
  onChooseProcess: (key: string) => void;
};

export function CommandPalette({ open, onClose, rows, selected, nativeMode, onCommand, onChooseProcess }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const processesMode = query.trimStart().startsWith("@");
  const processMatches = useMemo(() =>
    processesMode ? matchProcesses(query, rows, 12) : [], [query, rows, processesMode]);
  const matches = useMemo(() => processesMode ? [] : matchCommands(query, undefined, 12)
    .filter(result => (result.command.id !== "copy-pid" || selected !== null)
      && (result.command.id !== "find-window-process" || nativeMode)),
    [query, processesMode, selected, nativeMode]);
  const count = processesMode ? processMatches.length : matches.length;
  const index = count > 0 ? Math.min(active, count - 1) : -1;
  useEffect(() => {
    if (!open) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setQuery("");
    setActive(0);
    // Initial focus after modal mount, no timer/polling.
    requestAnimationFrame(() => inputRef.current?.focus());
    return () => { returnFocus.current?.focus({ preventScroll: true }); };
  }, [open]);
  if (!open) return null;

  const choose = (at: number) => {
    if (at < 0) return;
    if (processesMode) {
      const match = processMatches[at];
      if (match) { onChooseProcess(match.key); onClose(); }
    } else {
      const match = matches[at];
      if (match) { onCommand(match.command.id); onClose(); }
    }
  };
  const grouped = matches.reduce<Array<{ category: TaskCommand["category"]; indexes: number[] }>>(
    (groups, item, i) => {
      const existing = groups.find(g => g.category === item.command.category);
      if (existing) existing.indexes.push(i);
      else groups.push({ category: item.command.category, indexes: [i] });
      return groups;
    }, []);

  return <div className="task-palette-scrim" role="presentation" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section className="task-palette" role="dialog" aria-modal="true" aria-label="Task command menu"
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.stopPropagation(); return; }
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
        if (event.key === "ArrowDown") { event.preventDefault(); setActive(n => count ? (n + 1) % count : 0); }
        if (event.key === "ArrowUp") { event.preventDefault(); setActive(n => count ? (n + count - 1) % count : 0); }
        if (event.key === "Enter") { event.preventDefault(); choose(index); }
        if (event.key === "Tab") { event.preventDefault(); inputRef.current?.focus(); }
      }}>
      <div className="task-palette-search">
        <Command size={16} strokeWidth={1.8} aria-hidden="true"/>
        <input ref={inputRef} role="combobox" aria-autocomplete="list" aria-expanded="true"
          aria-controls="task-palette-options"
          aria-activedescendant={index < 0 ? undefined : "task-palette-option-" + index}
          spellCheck={false} autoComplete="off" placeholder="Run a command…  @ to open a process"
          value={query} onChange={event => { setQuery(event.target.value); setActive(0); }}
          aria-label="Type a command or @process"/>
        <kbd>Ctrl Shift P</kbd>
        <button type="button" className="task-palette-dismiss" aria-label="Close command menu" onClick={onClose}><X size={15}/></button>
      </div>
      <div id="task-palette-options" className="task-palette-results" role="listbox"
        aria-label={processesMode ? "Processes" : "Commands"}>
        {count === 0 && <div className="task-palette-empty"><Search size={21}/>
          <strong>No matching {processesMode ? "processes" : "commands"}</strong>
          <span>{processesMode ? "Search by executable name or PID." : "Try a different command or type @ to find a process."}</span>
        </div>}
        {processesMode && <div className="task-palette-group">
          <div className="task-palette-label">Running processes <span>{processMatches.length} results</span></div>
          {processMatches.map((item, i) => <button key={item.key} type="button" role="option"
            aria-selected={index === i} id={"task-palette-option-" + i}
            className="task-palette-option" onMouseEnter={() => setActive(i)}
            onClick={() => choose(i)}>
            <ProcessIcon executable={item.row.executable} name={item.row.name}/>
            <span className="task-palette-result-text"><strong>{item.row.name}</strong>
              <small>PID {item.row.pid} · {item.row.executable || "Executable unavailable"}</small></span>
            <span className="task-palette-meta">{bytes(item.row.memory)}</span>
            {index === i && <ArrowRight size={14}/>}
          </button>)}
        </div>}
        {!processesMode && grouped.map(group => <div className="task-palette-group" key={group.category}>
          <div className="task-palette-label">{group.category}</div>
          {group.indexes.map(i => {
            const { command } = matches[i];
            return <button key={command.id} type="button" role="option"
              id={"task-palette-option-" + i} aria-selected={index === i}
              className="task-palette-option" onMouseEnter={() => setActive(i)}
              onClick={() => choose(i)}>
              <span className="task-palette-result-icon"><Command size={14}/></span>
              <span className="task-palette-result-text"><strong>{command.label}</strong>
                <small>{command.description}</small></span>
              {command.shortcut && <kbd>{command.shortcut}</kbd>}
              {index === i && <ArrowRight size={14}/>}
            </button>;
          })}
        </div>)}
      </div>
      <div className="task-palette-footer">
        <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
        <span><CornerDownLeft size={13}/> Execute</span>
        <span><kbd>@</kbd> Quick Open process</span>
        <span className="task-palette-footer-end"><kbd>Esc</kbd> Dismiss</span>
      </div>
    </section>
  </div>;
}
