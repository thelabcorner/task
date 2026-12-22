import assert from "node:assert/strict";
import { test } from "node:test";
import { scrollbarGeometry, scrollFromThumbPointer } from "../src/lib/scroll-metrics.ts";

test("ScrollView maps a 20k-row native viewport into a bounded overlay thumb", () => {
  const total = 20_000 * 30;
  const top = scrollbarGeometry(600, total, 0, 600);
  const mid = scrollbarGeometry(600, total, (total - 600) / 2, 600);
  const bottom = scrollbarGeometry(600, total, total - 600, 600);
  assert.equal(top.visible, true);
  assert.equal(top.thumbSize, 32);
  assert.equal(top.thumbStart, 8);
  assert.equal(mid.thumbStart, 8 + mid.maximumThumbTravel / 2);
  assert.equal(bottom.thumbStart, 8 + bottom.maximumThumbTravel);
  assert.equal(scrollFromThumbPointer(bottom.thumbStart + 8, 8, bottom), total - 600);
});

test("ScrollView never renders interactive chrome without overflow", () => {
  assert.equal(scrollbarGeometry(500, 300, 0, 500).visible, false);
  assert.equal(scrollbarGeometry(500, 500, 0, 500).visible, false);
  assert.equal(scrollbarGeometry(0, 300, 0, 0).visible, false);
  assert.equal(scrollbarGeometry(500, Infinity, 0, 500).visible, false);
  assert.equal(scrollbarGeometry(500, 1000, NaN, 500).visible, false);
  assert.equal(scrollbarGeometry(500, 1000, 0, 9).visible, false);
});

test("Vertical and horizontal ScrollViews share exactly the same reversible geometry", () => {
  const sizes = [
    [540, 800, 0, 540],
    [540, 1200, 310, 540],
    [240, 2400, 1080, 240],
    [900, 1_000_000, 850_000, 900],
  ];
  for (const [client, total, scroll, track] of sizes) {
    const metrics = scrollbarGeometry(client, total, scroll, track);
    assert(metrics.thumbSize <= track - 16);
    assert(metrics.thumbSize >= 32);
    assert(metrics.thumbStart >= 8);
    const hit = metrics.thumbStart + metrics.thumbSize / 2;
    const reconstructed = scrollFromThumbPointer(hit, metrics.thumbSize / 2, metrics);
    assert(Math.abs(scroll - reconstructed) < 1e-8);
  }
});

test("ScrollView pointer mapping clamps track clicks outside limits", () => {
  const metrics = scrollbarGeometry(600, 20_000, 0, 600);
  assert.equal(scrollFromThumbPointer(-10_000, 0, metrics), 0);
  assert.equal(scrollFromThumbPointer(10_000, 0, metrics), metrics.maximumScroll);
  assert.equal(scrollFromThumbPointer(NaN, 0, metrics), 0);
  assert.equal(scrollFromThumbPointer(100, Infinity, metrics), 0);
});
