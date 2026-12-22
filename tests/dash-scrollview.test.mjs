import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workspace = readFileSync(new URL("../src/components/dash-workspace.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../src/dash.css", import.meta.url), "utf8");
const rule = selector => css.split(selector + " {")[1]?.split("}")[0] ?? "";

test("Dash uses shared vertical ScrollViews for its page and bounded activity list", () => {
  assert.match(workspace, /<ScrollView axis="vertical" className="dash-scroll" viewportClassName="dash-scroll-viewport"/);
  assert.match(workspace, /<ScrollView axis="vertical" className="dash-activity-scroll" viewportClassName="dash-activity-viewport"[\s\S]*?<ActivityList\b[^>]*\/>\s*<\/ScrollView>/);
  assert.doesNotMatch(workspace, /<div className="dash-scroll"/);
  assert.doesNotMatch(rule(".dash-scroll"), /overflow\s*:|scrollbar-gutter/);
  assert.doesNotMatch(rule(".dash-activity"), /overflow\s*:|position\s*:\s*absolute/);
  for (const selector of [".dash-scroll-viewport", ".dash-activity-scroll > .dash-activity-viewport"]) {
    assert.match(rule(selector), /overflow-x:\s*hidden/);
    assert.match(rule(selector), /overflow-y:\s*auto/);
  }
});

test("Dash preserves fixed chrome, activity bounds, and nested wheel chaining", () => {
  const page = workspace.indexOf('className="dash-scroll"');
  const activity = workspace.indexOf('className="dash-activity-scroll"');
  assert.ok(workspace.indexOf('<PaneHeader title="Dash"') < page && page < activity);
  assert.match(workspace, /<\/ScrollView>\s*<PaneFooter\b/);
  assert.match(rule(".dash-activity-body"), /min-height:\s*216px/);
  assert.match(rule(".dash-activity-scroll"), /position:\s*absolute;\s*inset:\s*0/);
  assert.match(rule(".dash-activity-scroll > .dash-activity-viewport"), /overscroll-behavior-y:\s*auto/);
});