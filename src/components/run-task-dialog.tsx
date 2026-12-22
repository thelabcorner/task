import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { ChevronDown, ChevronRight, CircleAlert, Play, Shield, X } from "lucide-react";
import { IconButton, Kbd, Spinner, WbButton } from "./ui/workbench";
import {
  RUN_TASK_COMMAND,
  buildRunTaskRequest,
  formatLaunchNotice,
  isWorkingDirectoryError,
  runTaskExecutableHint,
  runTaskWorkingDirectoryHint,
  type LaunchOutcome,
} from "../lib/run-task-request";
import {
  filterRunHistory,
  loadAdvancedOpen,
  loadRunHistory,
  pushRunHistory,
  removeRunHistory,
  saveAdvancedOpen,
  saveRunHistory,
} from "../lib/run-task-history";
import "./run-task-dialog.css";

type RunTaskDialogProps = {
  open: boolean;
  nativeRuntime: boolean;
  onClose: () => void;
  onStarted: (message: string) => void;
};

type FieldError = { field: "executable" | "directory" | "launch"; message: string };

const TABBABLE = 'input:not(:disabled),button:not(:disabled):not([tabindex="-1"])';

/**
 * Task's Run dialog: Windows Run (Win+R) plus Task Manager's "Create new task".
 * Open is an ARIA combobox over a bounded MRU of programs that launched
 * successfully. Elevation is never silent: Windows shows its own UAC consent
 * prompt and declining it starts nothing. No shell is ever added.
 */
export function RunTaskDialog({ open, nativeRuntime, onClose, onStarted }: RunTaskDialogProps) {
  const [executable, setExecutable] = useState("");
  const [argumentsText, setArgumentsText] = useState("");
  const [workingDirectory, setWorkingDirectory] = useState("");
  const [elevated, setElevated] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<FieldError | null>(null);
  const [history, setHistory] = useState<string[]>([]);
  const [listOpen, setListOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const executableRef = useRef<HTMLInputElement>(null);
  const argumentsRef = useRef<HTMLInputElement>(null);
  const directoryRef = useRef<HTMLInputElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const launchingRef = useRef(false);
  const uid = useId();
  const titleId = "run-task-title";
  const descriptionId = "run-task-description";
  const listId = `${uid}-mru`;
  const errorId = `${uid}-error`;
  const optionId = (index: number) => `${uid}-opt-${index}`;

  const suggestions = useMemo(() => filterRunHistory(history, executable), [history, executable]);
  const showList = listOpen && suggestions.length > 0;

  useEffect(() => {
    if (!open) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setHistory(loadRunHistory());
    setAdvancedOpen(loadAdvancedOpen());
    const root = document.getElementById("root");
    // The dialog is portalled to <body>, so marking the application root inert
    // removes the background from the tab order and accessibility tree without
    // inerting the modal itself.
    root?.setAttribute("inert", "");
    const frame = requestAnimationFrame(() => executableRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      root?.removeAttribute("inert");
      previousFocus.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (open) return;
    setExecutable("");
    setArgumentsText("");
    setWorkingDirectory("");
    setElevated(false);
    setLaunching(false);
    launchingRef.current = false;
    setError(null);
    setListOpen(false);
    setActiveIndex(-1);
  }, [open]);

  useEffect(() => {
    if (!showList || activeIndex < 0) return;
    document.getElementById(`${uid}-opt-${activeIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [showList, activeIndex, uid]);

  const toggleAdvanced = () => {
    setAdvancedOpen(current => {
      saveAdvancedOpen(!current);
      return !current;
    });
  };

  const pick = (value: string) => {
    setExecutable(value);
    setListOpen(false);
    setActiveIndex(-1);
    setError(null);
    executableRef.current?.focus();
  };

  const forget = (value: string) => {
    const next = removeRunHistory(history, value);
    setHistory(next);
    saveRunHistory(next);
    setActiveIndex(-1);
    executableRef.current?.focus();
  };

  const submit = async (forceElevated = false) => {
    if (launchingRef.current || !nativeRuntime) return;
    const wantElevated = elevated || forceElevated;
    const request = buildRunTaskRequest({
      executable,
      arguments: argumentsText,
      workingDirectory,
      elevated: wantElevated,
    });
    if (!request) {
      setError({ field: "executable", message: "Enter a program name or executable path." });
      executableRef.current?.focus();
      return;
    }
    const programHint = runTaskExecutableHint(request.executable);
    if (programHint) {
      setError({ field: "executable", message: programHint });
      executableRef.current?.focus();
      return;
    }
    const directoryHint = runTaskWorkingDirectoryHint(workingDirectory);
    if (directoryHint) {
      setAdvancedOpen(true);
      setError({ field: "directory", message: directoryHint });
      requestAnimationFrame(() => directoryRef.current?.focus());
      return;
    }
    if (forceElevated) setElevated(true);
    launchingRef.current = true;
    setLaunching(true);
    setListOpen(false);
    setError(null);
    try {
      const outcome = await invoke<LaunchOutcome>(RUN_TASK_COMMAND, { request });
      // Only a launch Windows accepted is remembered.
      saveRunHistory(pushRunHistory(loadRunHistory(), request.executable));
      onStarted(formatLaunchNotice(request, outcome));
      onClose();
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      launchingRef.current = false;
      setLaunching(false);
      if (isWorkingDirectoryError(message)) {
        setAdvancedOpen(true);
        setError({ field: "directory", message });
        requestAnimationFrame(() => directoryRef.current?.focus());
      } else {
        setError({ field: "launch", message });
        requestAnimationFrame(() => executableRef.current?.focus());
      }
    }
  };

  const onComboKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && event.ctrlKey && event.shiftKey) {
      event.preventDefault();
      void submit(true);
      return;
    }
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        if (history.length === 0 || event.altKey) return;
        event.preventDefault();
        const count = suggestions.length;
        if (!showList) {
          if (count === 0) return;
          setListOpen(true);
          setActiveIndex(event.key === "ArrowDown" ? 0 : count - 1);
          return;
        }
        const step = event.key === "ArrowDown" ? 1 : -1;
        setActiveIndex(current => {
          const next = current + step;
          return next < 0 ? count - 1 : next >= count ? 0 : next;
        });
        return;
      }
      case "Enter":
        if (showList && activeIndex >= 0 && suggestions[activeIndex]) {
          event.preventDefault();
          pick(suggestions[activeIndex]);
        }
        return;
      case "Delete":
        if (showList && activeIndex >= 0 && suggestions[activeIndex]) {
          event.preventDefault();
          forget(suggestions[activeIndex]);
        }
        return;
      case "Escape":
        if (showList) {
          event.preventDefault();
          event.stopPropagation();
          setListOpen(false);
          setActiveIndex(-1);
        }
        return;
      case "Tab":
        setListOpen(false);
        setActiveIndex(-1);
        return;
    }
  };

  const busy = launching;
  const close = useCallback(() => {
    if (!launchingRef.current) onClose();
  }, [onClose]);

  if (!open) return null;

  const canRun = nativeRuntime && executable.trim().length > 0;
  const executableInvalid = error?.field === "executable" || error?.field === "launch";
  const directoryInvalid = error?.field === "directory";
  const hasAdvancedValues = argumentsText.trim().length > 0 || workingDirectory.trim().length > 0;
  const advancedId = `${uid}-advanced`;

  return createPortal(
    <div
      className="dialog-scrim run-dialog-scrim"
      onMouseDown={event => {
        if (event.currentTarget === event.target) close();
      }}
    >
      <form
        className="run-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        aria-busy={busy}
        noValidate
        onSubmit={event => {
          event.preventDefault();
          void submit();
        }}
        onKeyDown={event => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            return;
          }
          if (event.key === "Enter" && event.ctrlKey && event.shiftKey) {
            // Ctrl+Shift+Enter from any field: Windows Run's "as administrator".
            event.preventDefault();
            void submit(true);
            return;
          }
          if (event.key !== "Tab") return;
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(TABBABLE));
          if (controls.length === 0) return;
          const first = controls[0];
          const last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <header className="run-dialog-head">
          <Play size={12} aria-hidden="true" className="run-dialog-glyph" />
          <h2 id={titleId}>Run new task</h2>
          <IconButton label="Close" size="sm" tabIndex={-1} disabled={busy} onClick={close}>
            <X />
          </IconButton>
        </header>

        <div className="run-dialog-body">
          <p id={descriptionId} className="run-dialog-lede">
            Type the name of a program or the path to an executable, and Task will start it.
            No command shell is added.
          </p>

          <div className="run-field">
            <label htmlFor={`${uid}-open`}>Open</label>
            <div className="run-combo">
              <input
                id={`${uid}-open`}
                ref={executableRef}
                className="run-input"
                role="combobox"
                aria-expanded={showList}
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={showList && activeIndex >= 0 ? optionId(activeIndex) : undefined}
                aria-invalid={executableInvalid || undefined}
                aria-describedby={executableInvalid ? errorId : undefined}
                required
                maxLength={4096}
                readOnly={busy}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="notepad.exe or C:\Path\app.exe"
                value={executable}
                onChange={event => {
                  setExecutable(event.target.value);
                  setListOpen(true);
                  setActiveIndex(-1);
                  if (error?.field === "executable" || error?.field === "launch") setError(null);
                }}
                onKeyDown={onComboKeyDown}
                onBlur={() => {
                  setListOpen(false);
                  setActiveIndex(-1);
                }}
              />
              <button
                type="button"
                tabIndex={-1}
                className="run-combo-toggle"
                aria-label="Show recent programs"
                aria-expanded={showList}
                aria-controls={listId}
                disabled={busy || history.length === 0}
                onMouseDown={event => event.preventDefault()}
                onClick={() => {
                  executableRef.current?.focus();
                  setActiveIndex(-1);
                  setListOpen(current => !current);
                }}
              >
                <ChevronDown />
              </button>
              {showList && (
                <ul id={listId} role="listbox" aria-label="Recent programs" className="run-list"
                  onMouseDown={event => event.preventDefault()}>
                  {suggestions.map((item, index) => (
                    <li
                      key={item}
                      id={optionId(index)}
                      role="option"
                      aria-selected={index === activeIndex}
                      data-active={index === activeIndex || undefined}
                      className="run-option"
                      title={item}
                      onMouseDown={event => event.preventDefault()}
                      onMouseMove={() => index !== activeIndex && setActiveIndex(index)}
                      onClick={() => pick(item)}
                    >
                      <span className="run-option-text">{item}</span>
                      <span
                        className="run-option-forget"
                        aria-hidden="true"
                        title="Remove from history (Delete)"
                        onMouseDown={event => event.preventDefault()}
                        onClick={event => {
                          event.stopPropagation();
                          forget(item);
                        }}
                      >
                        <X />
                      </span>
                    </li>
                  ))}
                  <li className="run-list-foot" aria-hidden="true">
                    <Kbd>↑</Kbd>
                    <Kbd>↓</Kbd> select <Kbd>Del</Kbd> forget
                  </li>
                </ul>
              )}
            </div>
          </div>

          <div className="run-advanced">
            <button
              type="button"
              className="run-disclosure"
              aria-expanded={advancedOpen}
              aria-controls={advancedOpen ? advancedId : undefined}
              onClick={toggleAdvanced}
            >
              {advancedOpen ? <ChevronDown /> : <ChevronRight />}
              <span>Advanced</span>
              {!advancedOpen && (
                <span className="run-disclosure-meta">
                  {hasAdvancedValues ? "Arguments or folder set" : "Arguments, working directory"}
                </span>
              )}
            </button>
            {advancedOpen && (
              <div id={advancedId} className="run-advanced-body">
                <div className="run-field">
                  <label htmlFor={`${uid}-args`}>Arguments</label>
                  <input
                    id={`${uid}-args`}
                    ref={argumentsRef}
                    className="run-input"
                    maxLength={8192}
                    readOnly={busy}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={'--flag "quoted argument"'}
                    value={argumentsText}
                    onChange={event => setArgumentsText(event.target.value)}
                  />
                </div>
                <div className="run-field">
                  <label htmlFor={`${uid}-cwd`}>Working directory</label>
                  <input
                    id={`${uid}-cwd`}
                    ref={directoryRef}
                    className="run-input"
                    maxLength={4096}
                    readOnly={busy}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={directoryInvalid || undefined}
                    aria-describedby={directoryInvalid ? errorId : undefined}
                    placeholder="Absolute folder; blank inherits Task's"
                    value={workingDirectory}
                    onChange={event => {
                      setWorkingDirectory(event.target.value);
                      if (error?.field === "directory") setError(null);
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <label className="run-elevate" data-busy={busy || undefined}>
            <input
              type="checkbox"
              checked={elevated}
              disabled={busy}
              onChange={event => setElevated(event.target.checked)}
            />
            <Shield aria-hidden="true" />
            <span className="run-elevate-text">Run with administrative privileges</span>
            <span className="run-elevate-meta">Windows asks for consent; declining starts nothing</span>
          </label>

          {error && (
            <div id={errorId} className="run-error" role="alert">
              <CircleAlert aria-hidden="true" />
              <span>{error.message}</span>
            </div>
          )}
        </div>

        <footer className="run-dialog-foot">
          <span className="run-hint" aria-hidden="true">
            <Kbd>Ctrl</Kbd>
            <Kbd>Shift</Kbd>
            <Kbd>Enter</Kbd>
            <span>runs as administrator</span>
          </span>
          <WbButton variant="outline" aria-disabled={busy || undefined} onClick={close}>
            Cancel
          </WbButton>
          <WbButton
            type="submit"
            variant="primary"
            disabled={!canRun}
            aria-disabled={busy || undefined}
            aria-busy={busy}
            aria-keyshortcuts="Control+Shift+Enter"
          >
            {busy ? <Spinner /> : elevated ? <Shield /> : <Play />}
            {busy ? "Starting…" : elevated ? "Run elevated" : "Run"}
          </WbButton>
        </footer>
      </form>
    </div>,
    document.body,
  );
}
