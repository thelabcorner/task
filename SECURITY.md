# Security policy

## Supported versions

Task is pre-1.0 (`0.1.0`). Security fixes are applied on the `main` branch;
there are no supported release lines yet.

## Reporting a vulnerability

Please report suspected vulnerabilities privately through GitHub Security
Advisories (the repository's **Security** tab → **Report a vulnerability**)
rather than opening a public issue. Include reproduction steps, affected
versions, and impact. You can expect an initial acknowledgement from the
maintainer, after which a fix or mitigation path will be coordinated before
public disclosure.

## Security model notes

- The optional local MCP companion (`agent-mcp`) is local-only,
  session-scoped, and read-oriented: its tools inspect processes and open
  views, and the focus operation performs no process or service mutation.
- GUI process termination requires a full-resolution Windows FILETIME
  creation token verified on the same process handle used for termination;
  PID-only termination is refused.
- The optional VirusTotal reputation column is **opt-in** (off by default),
  sends only executable SHA-256 hashes via Sysinternals Sigcheck (`-vt -v -h`,
  not `-vs`), does not upload files, and stores no API key.
- No telemetry samples are persisted unless a user explicitly opts in to
  Flight Recorder disk recording.
