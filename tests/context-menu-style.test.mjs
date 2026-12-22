import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("../src/desktop-context-menu.css", import.meta.url), "utf8");
const renderer = readFileSync(new URL("../src/components/desktop-context-menu.tsx", import.meta.url), "utf8");
const shell = readFileSync(new URL("../src/app.tsx", import.meta.url), "utf8");
const oldStyles = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const desktopStyles = readFileSync(new URL("../src/desktop.css", import.meta.url), "utf8");

function tokens(theme) {
  const block = css.match(new RegExp(`:root\\[data-theme="${theme}"\\]\\s*\\{([^}]+)\\}`));
  assert(block, `missing ${theme} menu token block`);
  return Object.fromEntries(Array.from(block[1].matchAll(/(--task-menu-[\w-]+):\s*(#[\da-f]{6})/gi),
    ([, name, color]) => [name, color]));
}
function luminance(color) {
  const channels = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
}
function contrast(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

test("context-menu muted icon and shortcut text remains AA readable in both themes and on hover", () => {
  for (const theme of ["light", "dark"]) {
    const vars = tokens(theme);
    const muted = vars["--task-menu-muted"];
    const text = vars["--task-menu-text"];
    for (const surface of ["--task-menu-surface", "--task-menu-hover"]) {
      assert(contrast(muted, vars[surface]) >= 4.5,
        `${theme} ${surface} muted icon and shortcut contrast regressed`);
      assert(contrast(text, vars[surface]) >= 7,
        `${theme} ${surface} primary text contrast regressed`);
    }
  }
});
test("system-menu layout uses a stable icon gutter, one-line actions and no entry animation", () => {
  assert.match(css, /height:\s*23px;/);
  assert.match(css, /min-height:\s*23px;/);
  assert.match(css, /flex:\s*0 0 19px;/);
  assert.match(css, /font:\s*450 10\.75px\/1/);
  assert.match(css, /margin:\s*3px 5px;/);
  assert.match(renderer, /Icon size=\{14\}/);
  assert.doesNotMatch(css, /animation\s*:/);
  assert.match(renderer, /aria-description=\{entry.disabledReason\|\|entry.secondary/);
  assert.match(renderer, /role=\{entry.radio\?"menuitemradio":entry.checked===undefined\?"menuitem":"menuitemcheckbox"\}/);
  assert.doesNotMatch(renderer, /"multiline"/);
});

test("abandoned context-menu presentation is removed and WebView fallback is blocked", () => {
  for (const legacySheet of [oldStyles, desktopStyles]) {
    assert.doesNotMatch(legacySheet, /\.(?:floating-menu|floating-divider|context-menu-heading)\b/);
  }
  assert.match(shell, /document\.addEventListener\("contextmenu", suppressBrowserMenu\)/);
  assert.match(shell, /document\.removeEventListener\("contextmenu", suppressBrowserMenu\)/);
  assert.match(shell, /if \(event\.defaultPrevented\) return;/);
  assert.match(shell, /input,textarea,select,\[contenteditable\]/);
  assert.match(renderer, /onContextMenu=\{e=>e\.preventDefault\(\)\}/);
});
