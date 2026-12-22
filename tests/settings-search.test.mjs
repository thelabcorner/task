import test from "node:test";
import assert from "node:assert/strict";
import {matchesSettingsPage} from "../src/lib/settings-search.ts";

test("settings search is case-insensitive, whitespace tolerant and matches every term",()=>{
  assert.equal(matchesSettingsPage("  MCP   PAIRING ", "Integrations","Connection","MCP pairing VectorIPC"),true);
  assert.equal(matchesSettingsPage("pairing mcp","Integrations","Connection","MCP pairing VectorIPC"),true);
  assert.equal(matchesSettingsPage("MCP missing","Connection","MCP pairing"),false);
  assert.equal(matchesSettingsPage("   ","Workspace"),true);
});
test("matches page labels, category names and setting keywords without interpreting syntax",()=>{
  assert.equal(matchesSettingsPage("general density","General","Workspace","process row density"),true);
  assert.equal(matchesSettingsPage("virustotal","General","VirusTotal"),true);
  assert.equal(matchesSettingsPage(".*","General","Workspace"),false);
  assert.equal(matchesSettingsPage("affin","Integrations","Tools","affinity"),true);
});
