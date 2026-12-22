import { useState } from "react";
import { createRoot } from "react-dom/client";
import { RunTaskDialog } from "../src/components/run-task-dialog";

declare global {
  interface Window {
    __runTaskHarness: {
      calls: unknown[];
      failNext: boolean;
      lastNotice: string | null;
    };
  }
}

function Harness() {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="app-shell" style={{ minHeight: "100vh" }}>
      <button id="open-run-task" type="button" onClick={() => setOpen(true)}>
        Run new task
      </button>
      <button id="background-control" type="button">
        Background control
      </button>
      {notice && <div role="status">{notice}</div>}
      <RunTaskDialog
        open={open}
        nativeRuntime
        onClose={() => setOpen(false)}
        onStarted={(message) => {
          window.__runTaskHarness.lastNotice = message;
          setNotice(message);
        }}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
