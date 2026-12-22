import { test } from "node:test";
import assert from "node:assert/strict";
import { formatUptime, uptimeSeconds } from "../src/lib/process-uptime.ts";

test("per-process uptime uses wall-clock start time without drifting at boundaries", () => {
  assert.equal(uptimeSeconds(1800000000, 1800000000 * 1000), 0);
  assert.equal(uptimeSeconds(1800000000, 1800000000 * 1000 + 1999), 1);
  assert.equal(uptimeSeconds(1800000000, 1800000000 * 1000 - 1000), null);
  assert.equal(uptimeSeconds(NaN, Date.now()), null);
  assert.equal(uptimeSeconds(0, Date.now()), null);
  assert.equal(uptimeSeconds(100, Infinity), null);
});
test("uptime formatting is dense, deterministic and shows seconds during long sessions", () => {
  assert.equal(formatUptime(null), "Unavailable");
  assert.equal(formatUptime(0), "0s");
  assert.equal(formatUptime(59), "59s");
  assert.equal(formatUptime(60), "1m 00s");
  assert.equal(formatUptime(3661), "1h 01m 01s");
  assert.equal(formatUptime(90061), "1d 01h 01m 01s");
  assert.equal(formatUptime(172800), "2d 00h 00m 00s");
  assert.equal(formatUptime(-1), "Unavailable");
});
