# Task — Browser actions for verified HTML listeners (2026-10-11)

## User intent

A green browser icon without an open action is a misleading affordance. Every confirmed local HTML endpoint shown in Processes must be launchable directly, without forcing the user through the dedicated Ports page. Discoverability should extend to the process context menu and inspector. All surfaces must invoke the SAME native operation.

## UX behavior

| Surface | Interaction |
|---|---|
| Processes · green browser icon | Click/Enter opens the identified HTML port in the Windows default browser, staying on Processes |
| Processes · numbered port badge | When an HTML port is known, open it directly; otherwise navigate to Ports filtered to the selected process |
| Processes · right-click | One HTML port: **Open local website**. Multiple HTML ports: submenu with each independent port number and page title |
| Right inspector · Overview | Compact **Local websites** section, up to three direct actions and a link to all websites in the Ports inspector |
| Right inspector · Ports | Every HTML-classified port has its own open action; non-HTML rows show protocol information without a fake browser action |
| Dedicated Ports workspace | Existing explicit open action retained and now routed through the same shared host invocation |

The frontend uses `htmlPortsForProcess` to require matching process PID **and observed creation second**, a positive HTML classification, and a nonempty URL. Results are sorted by port, avoiding unstable selection when Windows returns listeners in a different order. The process-table renderer is still bounded by TanStack virtualization. It does not initiate any additional HTTP probes or native per-row calls.

## Security and error model

All launch controls call `open_local_port(pid, startedAt, port)` rather than sending a URL to the browser. The native Port Garden snapshot must contain the specific port, matching PID and creation second, and a verified HTTP/HTML identity. Before launch, Windows process creation time is checked again. A stale or missing listener fails closed. This existing contract uses Windows creation time at **one-second resolution**, not a full 64-bit creation-tick token; do not describe it as perfect protection against a same-second PID recycle.

The local URL launcher has also been tightened to canonical `http://127.0.0.1:<numeric-port>/` and `http://[::1]:<numeric-port>/` forms. Prefix-only validation was insufficient: a userinfo URL such as `http://127.0.0.1:5173@external.example/` would otherwise be accepted. Non-loopback domains, paths, queries, fragments, leading-zero and invalid ports are now rejected before `ShellExecuteW`.

The shared React action has a short in-flight guard for repeated clicks on the same PID/creation/port. Native errors are surfaced in the app status message, and success is never fabricated. Clicking the badge does not select another row, re-sort the table, or navigate elsewhere. The process grid ignores keyboard input from descendant buttons so Enter activates the browser badge rather than triggering process inspection.

## Verification

```sh
npm run build
npm test
npm run test:html-ports
cd src-tauri && cargo test portgarden::tests
```

Focused Chromium integration reuses the project's native IPC fixture and exercises:
- Green HTML badge mouse click
- Numbered port badge direct click
- Right-click menu open action
- Inspector Overview direct open
- Inspector Ports-tab direct open
- Independent second HTML port in context submenu and inspector
- Enter-key browser badge activation
- Stale-PID exclusion, ordinary HTTP exclusion, non-HTML navigation fallback
- Simulated native identity rejection with a visible error message
- No unhandled browser exceptions

**Verification boundary:** Chromium tests mock the native launch command and confirm identical arguments from every UI surface; they do not actually open Windows browsers. Windows-native tests verify strict URL validation and Port Garden census behavior; visual shell integration remains for the installed Tauri application.
