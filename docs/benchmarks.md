# Regional atlas benchmarks

2026-12-06, Apple M3 Pro, macOS arm64, local production Next.js and headless Chromium with SwiftShader, 1280×800. One run of `cmd/bench/atlas.cjs` with the Queensland snapshot (21,380 sites and 7,734 permit boundaries). After saving the shell and region, the browser context was switched offline.

| Observed operation | Elapsed |
|---|---:|
| Offline page reload until saved-region data was available to search | 400 ms |
| Fill exact ID 493641 until its result was visible | 12 ms |

These are single-run browser timings. The reload measurement ends before map rendering necessarily completes. The browser also opened Ernest Henry, toggled permit boundaries and switched online to find WA site S0000002. Set ATLAS_URL, PLAYWRIGHT_MODULE and CHROMIUM_PATH to run with your local preview and Playwright installation.

A separate run on the same Mac with a 390×844 viewport returned 883 ms and 20 ms respectively. A physical phone was not benchmarked.
