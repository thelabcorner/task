import assert from "node:assert/strict";
import test from "node:test";
import {
  applyProcessEnvelope,
  classifyProcessDeltaFailure,
  ProcessDeltaDesync,
} from "../src/lib/process-delta.ts";
import {
  identityOf,
  invalidFullEnvelope,
  invokeErrorPlan,
  invalidFullPlan,
  malformedDeltaEnvelope,
  nonTypedDeltaPlan,
  repeatedFallbackPlan,
  typedRecoveryPlan,
} from "../scripts/ui-delta-resync.mjs";

test("browser resync plans encode exact invoke cursors and valid fixture counts", () => {
  const plans = [
    typedRecoveryPlan(),
    repeatedFallbackPlan(),
    invokeErrorPlan(),
    invalidFullPlan(),
    nonTypedDeltaPlan(),
  ];
  for (const plan of plans) {
    assert.deepEqual(
      plan.deltaSteps.map(step => step.expectSequence),
      plan.expected.deltaSequences,
      `${plan.name}: delta cursors`,
    );
    assert.deepEqual(
      plan.fullSteps.map(step => step.expectSequence),
      plan.expected.fullSequences,
      `${plan.name}: full cursors`,
    );
    for (const step of [...plan.deltaSteps, ...plan.fullSteps]) {
      if (!step.snapshot) continue;
      assert.equal(step.snapshot.processCount, step.snapshot.rows.length,
        `${plan.name}: processCount must match rows`);
      assert.equal(new Set(step.snapshot.rows.map(identityOf)).size,
        step.snapshot.rows.length, `${plan.name}: identities must be unique`);
    }
  }
});

test("typed desync recovers through a sequence-zero full and resumes delta", () => {
  const plan = typedRecoveryPlan();
  const first = applyProcessEnvelope(null, {
    kind: "full",
    data: plan.fixtures.initial,
  });
  assert.equal(first.sequence, 100);
  assert.throws(
    () => applyProcessEnvelope(first, plan.deltaSteps[1].envelope),
    ProcessDeltaDesync,
  );
  const resynced = applyProcessEnvelope(first, {
    kind: "full",
    data: plan.fixtures.resynced,
  });
  assert.equal(resynced.sequence, 200);
  const patched = applyProcessEnvelope(resynced, plan.deltaSteps[3].envelope);
  assert.equal(patched.sequence, 300);
  assert.deepEqual(
    patched.rows.map(row => row.name),
    [
      "delta-alpha.exe",
      "delta-beta.exe",
      "delta-full-proof.exe",
      "delta-gamma.exe",
    ],
  );
  assert.deepEqual(
    patched.rows.map(identityOf),
    plan.fixtures.patched.rows.map(identityOf),
  );
});

test("interleaved successful full snapshots do not reset repeated delta failures", () => {
  const plan = repeatedFallbackPlan();
  let previous = null;
  let failures = 0;
  let fallbackToFull = false;
  const sequences = [];
  for (const step of plan.deltaSteps) {
    sequences.push(step.expectSequence);
    if (step.kind === "full") {
      previous = applyProcessEnvelope(previous, {
        kind: "full",
        data: step.snapshot,
      });
      continue;
    }
    assert.throws(() => {
      applyProcessEnvelope(previous, step.envelope);
    }, ProcessDeltaDesync);
    const recovery = classifyProcessDeltaFailure(
      new ProcessDeltaDesync(),
      failures,
    );
    assert(recovery);
    failures = recovery.failures;
    fallbackToFull = recovery.fallbackToFull;
  }
  assert.deepEqual(sequences, plan.expected.deltaSequences);
  assert.equal(failures, 3);
  assert.equal(fallbackToFull, true);
  assert.equal(previous.sequence, 300,
    "a successful full must remain applied while the counter persists");
  const fallback = applyProcessEnvelope(previous, {
    kind: "full",
    data: plan.fullSteps[0].snapshot,
  });
  assert.equal(fallback.sequence, 400);
});

test("non-desync invoke errors and invalid full snapshots are not recoverable classifications", () => {
  assert.equal(
    classifyProcessDeltaFailure(new Error("native sampler IPC failed"), 0),
    null,
  );
  assert.throws(
    () => applyProcessEnvelope(null, invalidFullEnvelope()),
    ProcessDeltaDesync,
  );
  assert.throws(() => {
    const plan = nonTypedDeltaPlan();
    const first = applyProcessEnvelope(null, {
      kind: "full",
      data: plan.fixtures.initial,
    });
    applyProcessEnvelope(first, malformedDeltaEnvelope());
  }, error => error instanceof TypeError && !(error instanceof ProcessDeltaDesync));
});

test("non-desync invoke recovery keeps its original cursor", () => {
  const plan = invokeErrorPlan();
  assert.deepEqual(plan.expected.deltaSequences, [0, 100, 100]);
  assert.equal(
    classifyProcessDeltaFailure(new Error("native sampler IPC failed"), 2),
    null,
  );
});
