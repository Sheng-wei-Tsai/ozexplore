# Regional atlas benchmarks

2026-12-06, Apple M3 Pro, macOS arm64, local production Next.js and headless Chromium with SwiftShader, 1280×800. One run of `cmd/bench/atlas.cjs` with the Queensland snapshot (21,380 sites and 7,734 permit boundaries). After saving the shell and region, the browser context was switched offline.

| Observed operation | Elapsed |
|---|---:|
| Offline page reload until saved-region data was available to search | 400 ms |
| Fill exact ID 493641 until its result was visible | 12 ms |

These are single-run browser timings. The reload measurement ends before map rendering necessarily completes. The browser also opened Ernest Henry, toggled permit boundaries and switched online to find WA site S0000002. Set ATLAS_URL, PLAYWRIGHT_MODULE and CHROMIUM_PATH to run with your local preview and Playwright installation.

A separate run on the same Mac with a 390×844 viewport returned 883 ms and 20 ms respectively. A physical phone was not benchmarked.

## Photo trip export and map search · 2026-12-10

Apple M3 Pro, macOS arm64, local production builds and headless Chromium with SwiftShader at 390 × 844. The notebook was reloaded offline before three successive exports. Each trip contained one observation and twelve synthetic 1 MiB photo payloads. The resulting ZIP was 12,590,401 bytes. The payloads exercise packaging only. Actual PNG contents and trip isolation are tested separately in `web/scripts/field-photos.cjs`.

| Build | Button click to browser download event, ms (three runs) | Largest gap in an 8 ms page timer per run, ms |
| --- | --- | --- |
| #29, 002fd18 | 614, 488, 458 | 465, 487, 448 |
| #31, standalone export worker and typed-array decoding loop | 206, 133, 93 | 118, 37, 9 |

The first export follows page reload. The timer samples the whole click-to-download period, including delivery of the browser event. Run `ATLAS_URL=<production-preview> node cmd/bench/handover.cjs` with the Playwright and Chromium environment variables above.

On the #31 build, one separate `MOBILE=1` run of `cmd/bench/atlas.cjs` found saved Queensland data available 419 ms after offline reload and a visible exact-ID search result after 20 ms. The reload timer stops before map rendering necessarily finishes. These runs used desktop hardware with a phone viewport. Physical phone memory pressure and sustained large exports remain to be measured.
