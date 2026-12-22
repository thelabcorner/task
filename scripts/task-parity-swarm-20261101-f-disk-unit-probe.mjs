#!/usr/bin/env node
/**
 * F — attribution probe for the reported disk/network graph regression.
 *
 * `scripts/ui-performance-cache.mjs` currently times out at line 90 waiting for
 * `.performance-graph h3` = "Network throughput" after clicking the Ethernet
 * resource. That script is owned by another lane, so this probe reproduces the
 * same setup read-only and reports *why*: page errors, the actual resource rail
 * entries, the selected item after the click, and the graph heading that is
 * rendered. It writes nothing and stops its own Vite server.
 *
 * Usage: node scripts/task-parity-swarm-20261101-f-disk-unit-probe.mjs
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const origin = "http://127.0.0.1:1443/";
const fixture = origin + "?processes=20000";
const server = spawn(process.execPath, [
  fileURLToPath(new URL("../node_modules/vite/bin/vite.js", import.meta.url)),
  "--host", "127.0.0.1", "--port", "1443", "--strictPort",
], { stdio: "ignore", windowsHide: true });

let browser;
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { if ((await fetch(fixture)).ok) { ready = true; break; } } catch { /* warming */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error("probe Vite server did not start");

  const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
  const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
  browser = await chromium.launch({
    executablePath: existsSync(chrome) ? chrome : edge,
    headless: true,
    args: ["--no-first-run", "--disable-extensions"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 850 } });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(`console: ${message.text()}`);
  });

  await page.goto(fixture, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Performance", exact: true }).click();
  await page.locator(".performance-workspace").waitFor({ timeout: 30000 });

  await page.evaluate(async () => {
    const store = await import("/src/lib/performance-telemetry-store.ts");
    const now = Date.now();
    const time = Array.from({ length: 45 }, (_, i) => now - (44 - i) * 1000 - (i < 23 ? 8000 : 0));
    const disk = "0 C:", nic = "Ethernet";
    const histories = {
      ["disk:" + disk]: time.map((_, i) => i % 22),
      ["disk:read:" + disk]: time.map((_, i) => 1e6 + i * 10e3),
      ["disk:write:" + disk]: time.map((_, i) => 5e5 + i * 8e3),
      ["time:disk:" + disk]: time,
      ["net:" + nic]: time.map((_, i) => 2e6 + i * 1e4),
      ["net:receive:" + nic]: time.map((_, i) => 1.7e6 + i * 8e3),
      ["net:send:" + nic]: time.map((_, i) => 3e5 + i * 2e3),
      ["time:net:" + nic]: time,
    };
    const diskSnapshot = {
      sequence: 1, status: "ready", capturedAt: now, error: null, source: "fixture",
      disks: [{ instance: disk, diskIndex: 0, activePercent: 19, readBytesPerSec: 1e6,
        writeBytesPerSec: 5e5, volumeLetters: ["C:"], volumes: [], mediaType: "SSD",
        busType: "NVMe", capacityBytes: 500e9, model: "Performance fixture SSD" }],
    };
    const devicesSnapshot = {
      sequence: 1, status: "ready", capturedAt: now, error: null,
      networkAdapters: [{ name: nic, macAddress: null, receiveBytesPerSec: 2e6,
        transmitBytesPerSec: 3e5, totalReceiveBytes: 1e9, totalTransmitBytes: 2e9,
        counters: { capturedAt: now }, details: { adapterId: "{TEST-ID}",
          friendlyName: "Ethernet", description: "Fixture gigabit interface",
          ipv4: ["192.168.100.25/24"], ipv6: [], gateway: ["192.168.100.1"],
          dnsServers: [], dnsSuffix: "fixture.local", dhcpServer: null, mtu: 1500,
          receiveLinkBps: 1e9, transmitLinkBps: 1e9, ifIndex: 7,
          interfaceType: "Ethernet", operationalStatus: "Up", ipv4Metric: 25, ipv6Metric: 25 } }],
      disks: [], gpu: { available: false, unavailableReason: null }, error: null,
    };
    const before = store.getPerformanceTelemetry();
    store.publishPerformanceTelemetry({
      ...before,
      disks: { snapshot: diskSnapshot, error: null },
      devices: { snapshot: devicesSnapshot, error: null },
      histories,
    });
  });

  const rail = await page.locator(".resource-item").evaluateAll((nodes) =>
    nodes.map((node) => ({ title: node.getAttribute("title"), pressed: node.getAttribute("aria-pressed") })));

  const nic = page.locator(".resource-item[title^='Ethernet']");
  await nic.waitFor({ timeout: 10000 });
  const beforeClickHeading = await page.locator(".performance-graph h3").first().textContent().catch(() => null);
  await nic.click();
  await page.waitForTimeout(1500);
  const afterClick = await page.evaluate(() => ({
    heading: document.querySelector(".performance-graph h3")?.textContent ?? null,
    services: [...document.querySelectorAll(".resource-item")].map((node) => ({
      title: node.getAttribute("title"),
      selected: node.getAttribute("aria-pressed") ?? node.getAttribute("aria-selected"),
    })),
    paused: document.body.innerText.includes("Paused"),
  }));

  process.stdout.write(`${JSON.stringify({
    type: "f-disk-unit-probe",
    rail,
    beforeClickHeading,
    afterClick,
    pageErrors,
    networkHeadingFound: /Network throughput/.test(afterClick.heading ?? ""),
  }, null, 2)}\n`);
} finally {
  await browser?.close();
  server.kill();
}
