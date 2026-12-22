# Task README hero assets

The GitHub header is built from Task's own boot identity — not a screenshot
and not a stock illustration.

- The rounded tile and Activity pulse geometry, the signal-chase dash
  pattern (`31 69`), and its 1.45 s loop are copied from the production boot
  screen (`index.html`), which is covered by `tests/task-boot-animation.test.mjs`.
- The wide telemetry traces extend the signal-chase study, and the scanning
  beam reuses the oscilloscope study, from
  [`docs/task-loader-motion-studies/`](../docs/task-loader-motion-studies/).
- Animation is scriptless SMIL (`<animate>` / `<animateTransform>`), so it
  plays inside an `<img>` element with no playback runtime — the same
  native-SVG approach as the Phasor and Decarboxulator heroes. The traces
  are a schematic, not live data.

## Variants

| File | Use |
|---|---|
| `task-hero.svg` | Desktop animated (1200 × 400) |
| `task-hero-still.svg` | Desktop static, for `prefers-reduced-motion` |
| `task-hero-mobile.svg` | Mobile animated (720 × 560, stacked composition) |
| `task-hero-mobile-still.svg` | Mobile static, for `prefers-reduced-motion` |

The README `<picture>` element selects in this order: mobile still →
desktop still → mobile animated → desktop animated, mirroring the
Decarboxulator header. Each image has a 600 KB budget, references no
external resources, and contains no script.

## Regenerate and verify

From the repository root:

```powershell
node scripts/generate-readme-hero.mjs
node scripts/verify-readme-hero.mjs
```

The generator emits all four variants from one scene definition, so the
animated and still compositions cannot drift apart. The verifier checks
the budget, script/external-reference rules, and SMIL presence, then uses
installed Chrome to confirm that each animated hero actually changes
between samples in image mode while each still is identical across
samples. Preview screenshots are written to the ignored
`artifacts/readme-hero/` directory.
