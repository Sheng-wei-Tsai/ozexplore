# 3. Offline mode with PMTiles packs (planned)

**Status:** proposed

## Context

Field use often has no signal. Offline is a client and data problem, not a server
language one.

## Decision

Export a region (bounding box, zoom range, layers) to a single PMTiles archive.
The PWA downloads it on demand, stores it in the browser (Origin Private File
System, falling back to IndexedDB), and MapLibre reads tiles from it through the
PMTiles protocol when the network is unavailable. A service worker caches the app
shell, styles and fonts.

## Consequences

- Works with no server at all once a pack is downloaded.
- Packs go stale: each carries its build date, and the app shows it.
- Storage quotas vary by browser; packs are sized per region and the UI shows the
  size before downloading.
