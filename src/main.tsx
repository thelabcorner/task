import React from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import App from "./app";
import { RootErrorBoundary } from "./components/root-error-boundary";
import "./styles.css";
import "./desktop.css";
import "./devtools.css";
import "./process-grid-polish.css";
import "./process-density.css";
import "./process-tree.css";
import "./hardware.css";
import "./devices.css";
import "./scroll-view.css";
import "./inventory.css";
import "./desktop-context-menu.css";
import "./performance.css";
import "./performance-network.css";
import "./cpu-performance.css";
import "./flight-recorder.css";
import "./disk-performance.css";
import "./window-chrome.css";
import "./process-inspector.css";
import "./flight-recorder-workbench.css";
// Shared Workbench v2 grammar (tokens + primitives). Must stay last.
import "./workbench.css";

const root = document.getElementById("root");
window.dispatchEvent(new Event("task-main-entry"));
if (!root) throw new Error("Task mount point not found");
window.dispatchEvent(new Event("task-render-requested"));
createRoot(root).render(
  <React.StrictMode><RootErrorBoundary><App /></RootErrorBoundary></React.StrictMode>,
);
