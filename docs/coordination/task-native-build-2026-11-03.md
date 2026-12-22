# Native release artifact provenance closure - 2026-11-03

**Scope:** build-only provenance closure. No application source edits. No install,
installer, signing, UAC, Taskmgr, IFEO or registry work. No Task launch. The smoke
suite is owned by another worker and was not touched or run.

## Result

| Item | Result |
| --- | --- |
| Current frontend source -> fresh `dist` | **PASS** |
| One isolated native build under OS cargo mutex | **PASS** (exit 0, 4m41s) |
| Native executable embeds current dist entry/assets | **MATCH** |
| Old isolated binary preserved | **YES** (hash unchanged) |
| Native runtime / WebView2 / installed package | **NOT TESTED** |
| Installer / signing / deployment | **NOT TESTED** |

The build/provenance gate is closed. The native executable was not launched, so
runtime behavior remains unverified.

## 1. Input attestation

Source set is the same set used by `scripts/ui-bundle-acceptance-lib.mjs`:
`src/**`, `index.html`, `vite.config.ts`, `tsconfig.json`, `package.json`,
`components.json`.

- Source SHA-256: `ffd94e9e02820d3943214ad583f5d8e684e741c1306f97201b9ac9bf0a52339c`
- Source files: 214
- Source bytes: 1,496,331
- Newest source mtime: `2026-11-03T09:14:41.836Z`
- Prior `dist` was stale: it was built at `09:13:41Z` with entry
  `/assets/index-BHhXyMoh.js`; `src/components/performance-workspace.tsx` was
  written at `09:14:41Z`. The prior acceptance evidence described source digest
  `92e7ab64...` and that older entry, so it did not describe the current source.
- The frontend was rebuilt. Source digest after the rebuild and before/after the
  native build was the same `ffd94e9e...`.

Fresh dist:

- Dist SHA-256: `936f2bd6161601024c26035926177a07b914edea984f0ee418de22c77044f5a6`
- Dist files: 51
- Dist bytes: 1,456,125
- Entry script: `/assets/index-DL03VEEi.js` (539,074 bytes,
  `d30e13a8cbad4272e6787640982bff94844dab9c6b5e788f82c56d8714871705`)
- Stylesheet: `/assets/index-DiBBHa__.css` (249,231 bytes,
  `e4212b47824274cee1da8261a432703502d904224cb43a40d1ea6c1127bb7a48`)
- `index.html`: 858 bytes,
  `16f6794d77e68e38d0886426074a177407f98cc759a7d5350b107f0e55fd1302`

Native build inputs (`src-tauri/src/**`, `capabilities/**`, `icons/**`,
`resources/**`, `binaries/**`, `Cargo.toml`, `Cargo.lock`, `build.rs`,
`tauri.conf.json`, isolated config):

- Native input SHA-256:
  `f4778ac0c4e18ff280caa0ccc34a7547fd81abbe4ccc4f3eeb48b90291f9bce4`
- Isolated config SHA-256:
  `6f9eb6c66d857519ad11db1a950157681826ca42f158e710c11af5c5c41f4c67`
- Combined build-input binding:
  `eceddae6149b1fe1c4df9651427d3366468ddd68e65d70e9d02f8de5f52de901`

The binding is SHA-256 of the canonical JSON of the source, dist, native-input and
config digests.

## 2. Frontend rebuild

Command:

```powershell
node scripts/build.mjs
```

- Exit: `0`
- Vite build: `2.51s`, 2,110 modules transformed
- Production React runtime assertion: 38 JavaScript chunks
- Output entry: `/assets/index-DL03VEEi.js`
- Build log SHA-256:
  `3036CF0B70B834F7D710493D8B1C9AA347512E5BDB1414562AD4EC0FF0BA867A`
- Log: `artifacts/native-build-2026-11-03/frontend-build.log`

The source was not modified by this build; its newest mtime (`09:14:41Z`) predates
the build log (`09:20:23Z`).

## 3. Isolated native build

New build-only config (not an application source edit):

`src-tauri/tauri.isolated-build-20261103.conf.json`

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "identifier": "dev.thelabcorner.task.isolated.build20261103",
  "bundle": { "active": false },
  "build": { "beforeBuildCommand": "" }
}
```

- Identifier: `dev.thelabcorner.task.isolated.build20261103`
- Target: `src-tauri/target/native-build-20261103` (new, separate from
  `a-isolated-test`, `release`, `debug`)
- OS cargo mutex: `Local\TaskParityCargo_20261101_v1` (acquired before the build,
  released after)
- Command:

```powershell
$env:CARGO_TARGET_DIR = "<repo>\src-tauri\target\native-build-20261103"
pnpm tauri build --no-bundle --config src-tauri/tauri.isolated-build-20261103.conf.json
```

- Exit: `0`
- Rust build: `Finished release profile [optimized] target(s) in 4m 41s`
- Warnings: 25 unused/dead-code warnings in `process_eco_qos.rs`; no errors.
- Build log SHA-256:
  `2367831BD25F964ABF71CED2E243DA918774819B0BA5906780E02C7CFA970BB6`
- Log: `artifacts/native-build-2026-11-03/native-build.log`

`beforeBuildCommand` was empty because the dist above was freshly built and
attested. The dist digest was identical before and after the native build, so the
build did not rewrite the frontend.

## 4. Built executable identity

- Path: `src-tauri/target/native-build-20261103/release/task.exe`
- Size: 11,150,336 bytes
- SHA-256: `2CCA332CFD3F929B8E9689029F9256271E2ACFC9B3DBFAADA7D80CF1CD9BB924`
- mtime: `2026-11-03T03:29:10.1638501-06:00`
- Identifier byte scan: new identifier **present**; old
  `dev.thelabcorner.task.isolatedtest` **absent**
- Embedded entry script: `/assets/index-DL03VEEi.js`
- Embedded JS/CSS assets: 43; current dist JS/CSS assets: 43
- Assets missing from exe: **none**
- Stale assets in exe: **none**
- Asset identity comparison: **MATCH**

Old isolated binary was not overwritten:

- Path: `src-tauri/target/a-isolated-test/release/task.exe`
- SHA-256 before and after:
  `A610410EDAA08B82E310F8226C7E3F7AABECF56BE9911A3197A490E3B848D664`
- Old embedded entry: `/assets/index-m8VPiFWi.js`; it does not match the current
  dist. This is the prior artifact skew, now closed by the new binary above.

Guards:

- Source digest unchanged: `true`
- Dist digest unchanged: `true`
- Native input digest unchanged: `true`
- Old isolated exe hash unchanged: `true`
- Task executable launched: **no**
- Real `task.exe` process observed after build: **none**
- Installer/signing/UAC/Taskmgr/IFEO/registry actions: **none**

## 5. Dist manifest (all files)

| Path | Bytes | SHA-256 |
| --- | ---: | --- |
| `assets/agent-access-panel-BdTNigyQ.js` | 12116 | `51ef8927fca9e68354ea8c0d837fa18fefdc3e7be413f70a8ee61b22c566e3c7` |
| `assets/agent-access-panel-CSYCpvUW.css` | 3242 | `6ba03197ec12d1fb2b76ef1bc3ccf6ee8bd355fb271ffdad4314bc4cf6d0d8b8` |
| `assets/button-P6RsiWCv.js` | 32700 | `d412b767565bedfb611c323bc67ea9095844b0ced3fed4d9bc66607bf118e942` |
| `assets/check-DyNNMvvO.js` | 154 | `cc468b5ea72b6a2ea73acb1004e5aefd569f16d6d19c6bed2bc32f0fac9f4ea8` |
| `assets/clipboard-copy-DpjY8DPV.js` | 409 | `8957aeca90c7c2882d9a147b2857f7895079af06265213b7310b02a9ab86faf1` |
| `assets/core-BKnwzu3A.js` | 1138 | `bbe515bea10f3c961daeab0862382b0bf08fd641926954b4b8182eb9115986e2` |
| `assets/database-Nk4FyP7b.js` | 273 | `2160f4d22f637d56f7bb0476b9b4a267b0b3aaaca14a723109f30236563eaf32` |
| `assets/devices-panel-CPV4gVP6.js` | 17571 | `f5808626f97f08bd73951907af1ce954505427694acf46e0a0573d583013ba9e` |
| `assets/disk-display-5dw0t2t0.js` | 737 | `965c22dc887530c44583deea1e062d838d1ee5ee8813529b63895fa61b8d6343` |
| `assets/disk-volume-history-DOm-ALRA.js` | 4435 | `0bb183a30c4fc1be4772a144d23bde63bab7bbd30b80bc25f88b815cfff5bd4b` |
| `assets/flight-recorder-workspace-lOTydzFH.js` | 78971 | `1bf9e9bafeb4d75955ec6a917076dd7c0ea3bcd5504a3510eba7fa4573c01c94` |
| `assets/grid-3x3-Dk0eyww9.js` | 355 | `fa8eec8354255f3a43ebef0fd06939e5f746a7caf3617eaf235bb644c2c190e2` |
| `assets/hardware-nvml-sensors-BCfgcaYL.js` | 2455 | `d9ca9b911141153dee32b9f2a8494cbe9b22a9d49b6194922e1f0d7d4f033e79` |
| `assets/hardware-panel-u02mbpgC.js` | 20419 | `7c60955829e455345ffc34cc41a4009ace851300779a3eaf8cbf0f09af39771c` |
| `assets/hardware-telemetry-keeper-CiprTb-U.js` | 1718 | `95f33521b777bb6eb48bff826d8ea108ff079bef6bce3d012ea2c6792c80bd81` |
| `assets/hardware-telemetry-store-BRZYPc37.js` | 608 | `ac2354a01a8f15fc14c06f659d86a91496358d9b7bf4558fd463a589f009a4d9` |
| `assets/index-DL03VEEi.js` | 539074 | `d30e13a8cbad4272e6787640982bff94844dab9c6b5e788f82c56d8714871705` |
| `assets/index-DiBBHa__.css` | 249231 | `e4212b47824274cee1da8261a432703502d904224cb43a40d1ea6c1127bb7a48` |
| `assets/info-DUaotZ-E.js` | 234 | `7610e07292a896db87adc011e2f3bbef7525837f219f98335a02b8db48c3ed68` |
| `assets/inter-cyrillic-ext-wght-normal-BOeWTOD4.woff2` | 25960 | `ca157063339ac4ad418f214f3abfed119b0798ab4d377386ce5c9e5a7a435ebd` |
| `assets/inter-cyrillic-wght-normal-DqGufNeO.woff2` | 18748 | `71d5ee93cc1e9f1d520a3a8b66456de18c7879d8df09d57fcd2eaff75fef0075` |
| `assets/inter-greek-ext-wght-normal-DlzME5K_.woff2` | 11232 | `6e9e020a25f9b56d418f2c085b1d3c09725a4da23fe693a5b463064606732190` |
| `assets/inter-greek-wght-normal-CkhJZR-_.woff2` | 18996 | `1be3448e292fbf05ffe176fe1e43f135013d50b1e7d324ad1a558f623d3bb6f6` |
| `assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2` | 85068 | `34b9c504cab7a73e37b746343a449132e56cf7b5481af2cb81dc74dcff25c956` |
| `assets/inter-latin-wght-normal-Dx4kXJAl.woff2` | 48256 | `3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62` |
| `assets/inter-vietnamese-wght-normal-CBcvBZtf.woff2` | 10252 | `5c66f9e07e90c6d4ac4922cc68d60de26c17b1858e677fb5e603fce3952b3ff2` |
| `assets/layers-RtSfQgcx.js` | 472 | `0210b9337de96fafa09e11c5ef507045901afa6cfaaf318929ccd56bbb0356cf` |
| `assets/microchip-DH4dIC88.js` | 506 | `507ee4fa4400cd54996eee480ec7f1c083391422cf72d051deaef256f6faca83` |
| `assets/nvidia-telemetry-keeper-DOe6x5V0.js` | 1055 | `ca1c2ab68e7ad5d3630ad1f23f605c1b79df7d1b43637c1ecc12c88a19e3dca0` |
| `assets/nvidia-telemetry-store-D6vM-vzn.js` | 418 | `39b7dc337c03ac17b2dbf065c8ca7cc6de8ab36a99784248ebcfe5431ee85f44` |
| `assets/performance-resource-rail-DwZVwfZ1.js` | 3962 | `aa5e19284c6fcacb22e2def2a115fd0ea56b82ed6c565ac0e9af2316876a5e6f` |
| `assets/performance-sparkline-McJ2tthO.js` | 3485 | `36b44ef3fe66e3b6a02ed0741646f32dd75c81a15edcaab089fdd8e49d2ff9d5` |
| `assets/performance-telemetry-keeper-Dwvu0a2N.js` | 4445 | `b4639a7ba5013c4bba317b0d3a67a5a3a5bda89612445a53c70d133d1a2204d6` |
| `assets/performance-telemetry-store-DNX5JmlV.js` | 711 | `39c7c4cbbb3ff81b5062a3ca8fef77504a4db334d55d1f6e23a7e3f8b002e1f5` |
| `assets/performance-workspace-BEUcQoCW.js` | 102685 | `73a570204932624fdb5e0996a5dec6023650d85e016a8b5ab098f862f03652c0` |
| `assets/process-provenance-DpWYvvNg.js` | 11089 | `f09e2d69e014fb605636276ea9947f7340cf9c82fd86763e29f78ac5fa8bc0a1` |
| `assets/react-DB-4Zxce.js` | 8529 | `3b2c8562002adff0b5f5d9d3c10584a4158d3b8428c48e31941ed6fcbb274c13` |
| `assets/search-BK8gLKt9.js` | 4045 | `2e937cab95299ede4a4cd7d5cd8c1957ad8cbfeaeae74d68ec57d5ac830e78d2` |
| `assets/services-workspace-DKufRDbi.js` | 17476 | `c0a0da35d36e50d1bd5f4d9767d324d341e843074d03d77b1b7209e7f2d07bf6` |
| `assets/services-workspace-D_aJ7jye.css` | 7498 | `d40fcffe61cc65621f0e3d488cbf76b61fff7d1d08ec507e8a7945903ebbb254` |
| `assets/shared-snapshot-poller-C_2nlYCE.js` | 1073 | `25f9144dc671862dc5102ef44aeb90c9c1a171a4329c7c04fcf8e59511a292da` |
| `assets/sliders-horizontal-CkzNAT1R.js` | 454 | `06c1f19ac1747ec47b5ec4cc54d5c9376ca31fa0872db522e069491ce3a5ac0b` |
| `assets/startup-apps-panel-BIsqhVZS.js` | 30085 | `d325f15643a06aac05f751b338a65f8ca77b9139b3d661bf2c141f723e5c80ed` |
| `assets/startup-apps-panel-Cg_VoTEy.css` | 15190 | `4d7367c473be477c834611876e3afcdad3933a2e8d447a3baec57e1fa69c94d8` |
| `assets/theme-customizer-BDTNl2NT.js` | 23854 | `2341974bda65353891dd5542974921ca30aecf1d4c4d3ab21626dee11d251a1c` |
| `assets/theme-customizer-zNczIDzi.css` | 17797 | `fce0e4c328c2dc54b800726ba7a343714f27e7f6222e029732a22803cef83462` |
| `assets/theme-system-B1649i20.js` | 14426 | `7630ef421a563bc921aebed2b68a06cc4cfac739404db5a3f2c029470e034a90` |
| `assets/triangle-alert-Brafj0sW.js` | 322 | `b68ebdb08ea0e474f60733515b7eb4460cc28f901ab87a8dc8ba39ff95cf616e` |
| `assets/use-physical-disks-BSrjjfVB.js` | 529 | `310106873ee452ea0c79642c71c0828bf40e72109f625f817fbb0ed5909c8ae7` |
| `assets/use-system-inventory-D64Y67is.js` | 809 | `0df66e07cff6b39479b4b8ea724a0bca295df63dbcb590667ffbd38668519649` |
| `index.html` | 858 | `16f6794d77e68e38d0886426074a177407f98cc759a7d5350b107f0e55fd1302` |

## 6. Limits / not tested

- The isolated executable was **not launched**. Native runtime, WebView2 behavior,
  profile isolation and memory/CPU behavior are **UNVERIFIED**.
- The identifier is a build-only identity, not the production identity.
- No installer, signing, UAC/elevation, Taskmgr, IFEO, registry or deployment action
  was performed.
- Installed Tauri/WebView2 delivery and signed package remain **NOT TESTED**.
- The smoke suite is owned by another worker and was not run here.

## 7. Artifacts

- `artifacts/native-build-2026-11-03/native-build-evidence.json` - full machine-readable
  evidence (pre/post digests, exe identity, asset comparison, old-binary guard)
- `artifacts/native-build-2026-11-03/attestation-pre-native.json`
- `artifacts/native-build-2026-11-03/frontend-build.log`
- `artifacts/native-build-2026-11-03/native-build.log`
- `artifacts/native-build-2026-11-03/provenance.mjs` - read-only hash collector
- `artifacts/native-build-2026-11-03/native-inspect.mjs` - read-only exe asset probe
- `src-tauri/tauri.isolated-build-20261103.conf.json` - build-only isolated config

Old isolated binary remains at
`src-tauri/target/a-isolated-test/release/task.exe` with SHA-256
`A610410EDAA08B82E310F8226C7E3F7AABECF56BE9911A3197A490E3B848D664`.
