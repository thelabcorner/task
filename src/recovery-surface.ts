import { recoveryKinds, recoveryText, requestProcessesRecovery, type RecoveryReport } from "./lib/recovery-report";

const icons = {
  activity: "M2 12h5l3-7 4 14 3-7h5",
  warning: "M10.3 3.9 2.5 18a1.6 1.6 0 0 0 1.4 2.4h16.2a1.6 1.6 0 0 0 1.4-2.4L13.7 3.9a2 2 0 0 0-3.4 0Z",
  terminal: "m4 6 6 6-6 6m9 0h7",
  retry: "M20 7v5h-5M20 12a8 8 0 1 0-2 5",
  grid: "M3 5h18v14H3zM3 10h18M9 10v9",
  copy: "M8 8h12v12H8zM16 8V4H4v12h4",
  external: "M13 5h6v6m0-6-9 9M19 13v6H5V5h6",
  minus: "M5 12h14", square: "M6 6h12v12H6z", close: "m6 6 12 12M18 6 6 18",
} as const;
function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}
function icon(name: keyof typeof icons): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.7");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", icons[name]);
  svg.append(path);
  if (name === "warning") {
    const glyph = document.createElementNS(ns, "path");
    glyph.setAttribute("d", "M12 8.5v5.2m0 3v.15");
    svg.append(glyph);
  }
  return svg;
}
function button(label: string, symbol: keyof typeof icons, action: () => void, className = ""): HTMLButtonElement {
  const node = element("button", "tr-button " + className);
  node.type = "button";
  node.append(icon(symbol), document.createTextNode(label));
  node.addEventListener("click", action);
  return node;
}
let active: RecoveryReport["kind"] | undefined;
/** The recovery surface is a sibling of React's root, never a child owned by React. */
export function dismissStartupRecovery(): void {
  if (active === "render") return;
  document.getElementById("task-recovery")?.remove();
  const root = document.getElementById("root");
  if (root) root.inert = false;
  active = undefined;
}
export function presentRecovery(report: RecoveryReport): void {
  if (active === "render" && report.kind !== "render") return;
  if (active && active !== "timeout" && report.kind !== "render") return;
  if (active === "timeout" && report.kind === "timeout") return;
  const info = recoveryKinds[report.kind];
  const previous = document.getElementById("task-recovery");
  const root = document.getElementById("root");
  const shell = element("main", "tr-shell");
  shell.id = "task-recovery";
  shell.dataset.kind = report.kind;
  if (report.kind === "render") shell.dataset.taskRenderError = "";
  shell.setAttribute("aria-labelledby", "tr-title");

  const header = element("header", "tr-header");
  const brand = element("div", "tr-brand");
  brand.setAttribute("data-tauri-drag-region", "");
  const brandIcon = element("span", "tr-brand-icon");
  brandIcon.append(icon("activity"));
  brand.append(brandIcon, element("span", "tr-command-title", "Task Recovery"));
  header.append(brand);
  const feedback = element("div", "tr-feedback");
  feedback.setAttribute("role", "status");
  feedback.setAttribute("aria-live", "polite");
  const notify = (message: string) => { feedback.textContent = message; };
  if ("__TAURI_INTERNALS__" in window) {
    const controls = element("div", "tr-window-controls");
    const commands = [
      ["Minimize window", "minus", "minimize"], ["Maximize or restore window", "square", "toggleMaximize"], ["Close window", "close", "close"],
    ] as const;
    for (const [label, symbol, command] of commands) {
      const control = button("", symbol, () => {
        void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow()[command]())
          .catch(() => notify("Window command unavailable."));
      }, "tr-window-button");
      control.setAttribute("aria-label", label);
      control.title = label;
      controls.append(control);
    }
    header.append(controls);
  }
  const body = element("div", "tr-body");
  const content = element("div", "tr-content");
  const intro = element("section", "tr-intro");
  const mark = element("span", "tr-error-icon");
  mark.append(icon("warning"));
  const titleGroup = element("div", "tr-title-group");
  const title = element("h1", "", info.title);
  title.id = "tr-title";
  title.tabIndex = -1;
  const code = element("span", "tr-code", info.code);
  titleGroup.append(title, code);
  intro.append(mark, titleGroup);
  intro.setAttribute("role", "alert");

  const workspace = element("div", "tr-workspace");
  const diagnostics = element("section", "tr-pane");
  const diagHeader = element("div", "tr-pane-heading");
  const diagTitle = element("h2", "", "Diagnostics");
  diagHeader.append(diagTitle);
  const fields = element("dl", "tr-fields");
  const field = (label: string, value: string, tone?: "error" | "unknown") => {
    const row = element("div", "tr-field");
    row.append(element("dt", "", label), element("dd", tone ? "tr-value-" + tone : "", value));
    fields.append(row);
  };
  field("Stage", info.stage);
  if (report.elapsedMs !== undefined) field("Elapsed", (report.elapsedMs / 1000).toFixed(2) + " s" +
    (report.kind === "timeout" ? " / 10 s" : ""), report.kind === "timeout" ? "error" : undefined);
  field("Native sampler", "Not verified", "unknown");
  const detailHeading = element("div", "tr-detail-heading");
  const outputLabel = element("span", "tr-output-label");
  outputLabel.append(icon("terminal"), document.createTextNode("Error output"));
  detailHeading.append(outputLabel);
  const details = element("pre", "tr-details");
  details.append(element("code", "", report.detail || "No additional error details were reported."));
  details.tabIndex = 0;
  details.setAttribute("aria-label", "Error details");
  const copyText = async (value: string, control: HTMLButtonElement, label: string) => {
    if (control.disabled) return;
    control.disabled = true;
    try {
      let copied = false;
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(value);
          copied = true;
        }
      } catch { /* WebView clipboard permissions may require a DOM fallback. */ }
      if (!copied) {
        const field = element("textarea", "tr-clipboard-fallback");
        field.value = value;
        field.readOnly = true;
        shell.append(field);
        try {
          field.select();
          copied = document.execCommand("copy");
        } catch { /* Never claim clipboard success on failure. */ }
        finally { field.remove(); }
      }
      if (copied) {
        notify(label + " copied.");
        const previous = control.textContent ?? "";
        control.replaceChildren(icon("copy"), document.createTextNode("Copied"));
        window.setTimeout(() => {
          control.replaceChildren(icon("copy"), document.createTextNode(previous));
          control.disabled = false;
        }, 1400);
        return;
      }
      const selection = window.getSelection();
      if (selection) {
        details.focus();
        const range = document.createRange();
        range.selectNodeContents(details);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      notify("Clipboard unavailable. Copy the selected error manually.");
    } finally {
      if (control.textContent !== "Copied") control.disabled = false;
    }
  };
  const copy = button("Copy diagnostics", "copy", () => {
    void copyText(recoveryText(report), copy, "Diagnostics");
  }, "tr-copy");
  const copyError = button("Copy error", "copy", () => {
    void copyText(report.detail || "No additional error details were reported.", copyError, "Error");
  }, "tr-copy");
  detailHeading.append(copyError);
  diagHeader.append(copy);
  const overview = element("section", "tr-overview");
  const overviewBody = element("div", "tr-overview-body");
  overviewBody.append(intro, fields);
  overview.append(overviewBody);
  const log = element("section", "tr-log");
  const logBody = element("div", "tr-log-body");
  const codeBlock = element("div", "tr-code-block");
  codeBlock.append(detailHeading, details);
  logBody.append(codeBlock);
  log.append(diagHeader, logBody);
  diagnostics.append(overview);
  if (report.events?.length) {
    const timeline = element("details", "tr-timeline");
    const timelineHeading = element("summary", "tr-pane-heading tr-disclosure");
    timelineHeading.append(element("h2", "", "Startup activity"),
      element("span", "tr-count", String(report.events.length)));
    timeline.append(timelineHeading);
    const table = element("table", "tr-event-table");
    const head = element("thead");
    const headRow = element("tr");
    for (const label of ["Event", "Elapsed", "State"]) {
      const th = element("th", "", label);
      th.scope = "col";
      headRow.append(th);
    }
    head.append(headRow);
    const rows = element("tbody");
    const appendEvent = (label: string, elapsed: number | undefined, failed = false) => {
      const row = element("tr", failed ? "tr-event-failed" : "");
      const event = element("td");
      const eventName = element("span", "tr-event-name");
      const dot = element("span", "tr-event-dot");
      dot.setAttribute("aria-hidden", "true");
      eventName.append(dot, document.createTextNode(label));
      event.append(eventName);
      row.append(event, element("td", "tr-event-time", elapsed === undefined ? "—" : Math.round(elapsed) + " ms"),
        element("td", "tr-event-state", failed ? "Interrupted" : "Observed"));
      rows.append(row);
    };
    for (const event of report.events) appendEvent(event.label, event.elapsedMs);
    appendEvent(info.stage, report.elapsedMs, true);
    table.append(head, rows);
    timeline.append(table);
    diagnostics.append(log, timeline);
  } else {
    diagnostics.append(log);
  }

  const actions = element("section", "tr-pane tr-actions");
  actions.setAttribute("aria-label", "Recovery actions");
  const actionBar = element("div", "tr-action-bar");
  const secondary = element("div", "tr-secondary-actions");
  const primary = element("div", "tr-primary-actions");
  const retry = button("Try again", "retry", () => window.location.reload(), "tr-primary");
  retry.title = "Reload with your current workspace";
  const processes = button("Open Processes", "grid", () => {
    try { requestProcessesRecovery(window.sessionStorage); window.location.reload(); }
    catch { notify("Could not request Processes recovery. Try again to reload without changing preferences."); }
  });
  processes.title = "Reload into Processes; keep other preferences";
  primary.append(processes, retry);
  actionBar.append(secondary, primary);
  actions.append(actionBar);
  // Use the same native command as Settings. Do not directly spawn an
  // executable or change Task Manager replacement settings from recovery.
  if ("__TAURI_INTERNALS__" in window) {
    const oem = button("Windows Task Manager", "external", () => {
      if (oem.disabled) return;
      oem.disabled = true;
      oem.setAttribute("aria-busy", "true");
      oem.replaceChildren(icon("external"), document.createTextNode("Opening…"));
      notify("Opening Windows Task Manager…");
      void import("@tauri-apps/api/core")
        .then(({ invoke }) => invoke("launch_oem_task_manager"))
        .then(() => { notify("Windows Task Manager launch confirmed."); oemStatus.hidden = true; })
        .catch((cause: unknown) => {
          const message = cause instanceof Error ? cause.message : String(cause);
          notify("Windows Task Manager could not open.");
          oemStatus.textContent = message;
          oemStatus.hidden = false;
        })
        .finally(() => {
          oem.disabled = false;
          oem.removeAttribute("aria-busy");
          oem.replaceChildren(icon("external"), document.createTextNode("Windows Task Manager"));
        });
    });
    oem.title = "Open the original Windows Task Manager";
    secondary.append(oem);
    const oemStatus = element("p", "tr-action-error");
    oemStatus.hidden = true;
    oemStatus.setAttribute("role", "alert");
    actions.append(oemStatus);
  }
  const inspector = element("aside", "tr-inspector");
  inspector.setAttribute("aria-label", "Recovery options");
  inspector.append(actions);
  workspace.append(diagnostics, inspector);
  content.append(workspace);
  body.append(content);
  const footer = element("footer", "tr-footer");
  const state = element("span", "tr-state");
  state.append(element("span", "tr-state-dot"), document.createTextNode("Interface unavailable"));
  footer.append(state, feedback, element("span", "tr-muted", "Task · System monitor"));
  shell.append(header, body, footer);
  if (root) root.inert = true;
  if (previous) previous.replaceWith(shell);
  else document.body.append(shell);
  active = report.kind;
  title.focus({ preventScroll: true });
}
