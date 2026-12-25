"use strict";

// Re-runnable benchmark for OzExplore's /national map, deposit tiles, search
// latency, and low-zoom tile coverage against a loaded PostGIS database.
//
// Environment variables:
//   DATABASE_URL      PostgreSQL connection string (required for coverage/DB counts)
//   API_BIN           Path to compiled cmd/api binary (restarted between cold rounds)
//   API_URL           Running API base URL (used if API_BIN is unset)
//   API_PORT          Port for spawned API_BIN (default: 18081)
//   WEB_URL           Production Next.js base URL for /national (default: http://127.0.0.1:13000)
//   SKIP_MAP          Set to "1" to skip the browser /national load benchmark
//   PLAYWRIGHT_MODULE Module path for playwright (default: "playwright")
//   CHROMIUM_PATH     Optional Chromium executable path
//   PSQL_BIN          Path to psql binary (default: "psql")
//   COLD_ROUNDS       Cold tile passes per target tile (default: 10 with API_BIN, 1 with API_URL)
//   CACHED_ROUNDS     Cached tile passes per target tile (default: 25)
//   SEARCH_ROUNDS     Repetitions per search query (default: 10)
//   MAP_RUNS          Number of fresh-context /national browser loads (default: 5)
//   JSON_OUT          Optional file path to write full JSON output

const assert = require("node:assert/strict");
const { execFileSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const { performance } = require("node:perf_hooks");

const AUSTRALIA_BOUNDS = {
  minLon: 112,
  minLat: -44,
  maxLon: 154,
  maxLat: -10,
};

// Populated mineral-district tiles across Australia. Each entry is tagged with
// the state(s) whose records populate it so the script automatically selects
// only relevant populated tiles whether QLD-only or all five states are loaded.
const TILE_TARGETS = {
  3: [
    { x: 7, y: 4, label: "Eastern Australia (QLD/NSW/VIC/TAS)", states: ["QLD", "NSW", "VIC", "TAS"] },
    { x: 6, y: 4, label: "Western Australia", states: ["WA"] },
    { x: 7, y: 5, label: "Tasmania", states: ["TAS"] },
  ],
  5: [
    { x: 28, y: 17, label: "North/NW QLD", states: ["QLD"] },
    { x: 29, y: 18, label: "SE QLD / NE NSW", states: ["QLD", "NSW"] },
    { x: 29, y: 17, label: "Central Coast QLD", states: ["QLD"] },
    { x: 28, y: 18, label: "SW QLD / Far W NSW", states: ["QLD", "NSW"] },
    { x: 26, y: 18, label: "WA Goldfields / Yilgarn", states: ["WA"] },
    { x: 26, y: 17, label: "WA Pilbara", states: ["WA"] },
    { x: 28, y: 19, label: "VIC / Western NSW", states: ["VIC", "NSW"] },
    { x: 29, y: 19, label: "Eastern NSW / VIC", states: ["NSW", "VIC"] },
    { x: 29, y: 20, label: "Tasmania", states: ["TAS"] },
  ],
  8: [
    { x: 231, y: 140, label: "QLD Mareeba / Chillagoe", states: ["QLD"] },
    { x: 227, y: 143, label: "QLD Mt Isa / Cloncurry", states: ["QLD"] },
    { x: 232, y: 142, label: "QLD Charters Towers", states: ["QLD"] },
    { x: 236, y: 147, label: "QLD Gympie / SE QLD", states: ["QLD"] },
    { x: 214, y: 150, label: "WA Kalgoorlie", states: ["WA"] },
    { x: 235, y: 149, label: "NSW Lachlan / Orange", states: ["NSW"] },
    { x: 230, y: 156, label: "VIC Bendigo / Ballarat", states: ["VIC"] },
    { x: 231, y: 160, label: "TAS West Coast", states: ["TAS"] },
  ],
  11: [
    { x: 1850, y: 1124, label: "QLD Herberton", states: ["QLD"] },
    { x: 1892, y: 1178, label: "QLD Gympie", states: ["QLD"] },
    { x: 1850, y: 1125, label: "QLD Mount Garnet", states: ["QLD"] },
    { x: 1849, y: 1124, label: "QLD Chillagoe", states: ["QLD"] },
    { x: 1713, y: 1209, label: "WA Kalgoorlie", states: ["WA"] },
    { x: 1886, y: 1198, label: "NSW Hill End / Bathurst", states: ["NSW"] },
    { x: 1844, y: 1251, label: "VIC Bendigo", states: ["VIC"] },
    { x: 1851, y: 1286, label: "TAS Zeehan / Dundas", states: ["TAS"] },
  ],
};

const SEARCH_QUERIES = {
  common: ["mount", "gold", "creek"],
  rare: ["ernest henry", "kidston", "charters towers"],
  noMatch: ["zzzznoxsuchsite", "qxvjkwplm", "nonexistentdeposit99"],
};

function lonLatToTile(lon, lat, z) {
  const n = 1 << z;
  const x = Math.floor(((lon + 180) / 360) * n);
  const latRad = (lat * Math.PI) / 180;
  const y = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
  );
  return { x, y };
}

function tileRangeForBounds(bounds, z) {
  const nw = lonLatToTile(bounds.minLon, bounds.maxLat, z);
  const se = lonLatToTile(bounds.maxLon, bounds.minLat, z);
  return {
    minX: Math.min(nw.x, se.x),
    maxX: Math.max(nw.x, se.x),
    minY: Math.min(nw.y, se.y),
    maxY: Math.max(nw.y, se.y),
  };
}

function summarize(values) {
  if (!values.length) {
    return { n: 0, min: null, p50: null, p95: null, max: null };
  }
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q) => {
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return round2(sorted[idx]);
  };
  return {
    n: sorted.length,
    min: round2(sorted[0]),
    p50: pick(0.5),
    p95: pick(0.95),
    max: round2(sorted[sorted.length - 1]),
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

// --- Pure-JS Mapbox Vector Tile (v2) protobuf decoder ---

function readVarint(buf, offset) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return { value: Number(result), next: pos };
    }
    shift += 7n;
    if (shift > 64n) throw new Error("varint overflow in MVT");
  }
  throw new Error("truncated varint in MVT");
}

function skipField(buf, offset, wireType) {
  if (wireType === 0) return readVarint(buf, offset).next;
  if (wireType === 1) return offset + 8;
  if (wireType === 2) {
    const len = readVarint(buf, offset);
    return len.next + len.value;
  }
  if (wireType === 5) return offset + 4;
  throw new Error(`unsupported protobuf wire type ${wireType}`);
}

function decodeMvtValue(buf) {
  let pos = 0;
  let val = null;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    if (field === 1 && wire === 2) {
      const len = readVarint(buf, pos);
      val = buf.toString("utf8", len.next, len.next + len.value);
      pos = len.next + len.value;
    } else if (field === 2 && wire === 5) {
      val = buf.readFloatLE(pos);
      pos += 4;
    } else if (field === 3 && wire === 1) {
      val = buf.readDoubleLE(pos);
      pos += 8;
    } else if ((field === 4 || field === 5) && wire === 0) {
      const v = readVarint(buf, pos);
      val = v.value;
      pos = v.next;
    } else if (field === 6 && wire === 0) {
      const v = readVarint(buf, pos);
      val = (v.value >>> 1) ^ -(v.value & 1);
      pos = v.next;
    } else if (field === 7 && wire === 0) {
      const v = readVarint(buf, pos);
      val = v.value !== 0;
      pos = v.next;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return val;
}

function decodeMvtFeature(buf, keys, values) {
  let pos = 0;
  const props = {};
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    if (field === 2 && wire === 2) {
      const len = readVarint(buf, pos);
      let tpos = len.next;
      const tend = len.next + len.value;
      while (tpos < tend) {
        const k = readVarint(buf, tpos);
        const v = readVarint(buf, k.next);
        tpos = v.next;
        props[keys[k.value]] = values[v.value];
      }
      pos = tend;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return props;
}

function decodeMvtLayer(buf) {
  let pos = 0;
  let name = "";
  const keys = [];
  const values = [];
  const rawFeatures = [];
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    if (field === 1 && wire === 2) {
      const len = readVarint(buf, pos);
      name = buf.toString("utf8", len.next, len.next + len.value);
      pos = len.next + len.value;
    } else if (field === 2 && wire === 2) {
      const len = readVarint(buf, pos);
      rawFeatures.push(buf.subarray(len.next, len.next + len.value));
      pos = len.next + len.value;
    } else if (field === 3 && wire === 2) {
      const len = readVarint(buf, pos);
      keys.push(buf.toString("utf8", len.next, len.next + len.value));
      pos = len.next + len.value;
    } else if (field === 4 && wire === 2) {
      const len = readVarint(buf, pos);
      values.push(decodeMvtValue(buf.subarray(len.next, len.next + len.value)));
      pos = len.next + len.value;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  const features = rawFeatures.map((fb) => decodeMvtFeature(fb, keys, values));
  return { name, features };
}

function decodeMvtDeposits(buf) {
  if (!buf || buf.length === 0) return [];
  let pos = 0;
  const out = [];
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    if (field === 3 && wire === 2) {
      const len = readVarint(buf, pos);
      const layer = decodeMvtLayer(buf.subarray(len.next, len.next + len.value));
      if (layer.name === "deposits") {
        for (const f of layer.features) out.push(f);
      }
      pos = len.next + len.value;
    } else {
      pos = skipField(buf, pos, wire);
    }
  }
  return out;
}

// --- Database helpers via psql ---

function queryPsql(psqlBin, databaseUrl, sql) {
  const stdout = execFileSync(
    psqlBin,
    [databaseUrl, "-v", "ON_ERROR_STOP=1", "-At", "-F", "\t", "-c", sql],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout.trim() ? stdout.trim().split("\n") : [];
}

function loadDbSnapshot(psqlBin, databaseUrl) {
  const rows = queryPsql(
    psqlBin,
    databaseUrl,
    "SELECT id, state, ST_X(geom), ST_Y(geom) FROM deposits ORDER BY id;",
  );
  const byId = new Map();
  const countByState = {};
  for (const line of rows) {
    const [id, state, lonStr, latStr] = line.split("\t");
    byId.set(id, { state, lon: Number(lonStr), lat: Number(latStr) });
    countByState[state] = (countByState[state] || 0) + 1;
  }
  return { byId, countByState, total: byId.size };
}

function countInTileEnvelope(psqlBin, databaseUrl, z, x, y) {
  const lines = queryPsql(
    psqlBin,
    databaseUrl,
    `SELECT count(*) FROM deposits WHERE geom_3857 && ST_TileEnvelope(${z}, ${x}, ${y});`,
  );
  return Number(lines[0] || 0);
}

// --- API process lifecycle ---

async function startApi(apiBin, databaseUrl, port) {
  const child = spawn(apiBin, [], {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      PORT: String(port),
      ALLOWED_ORIGINS: "http://127.0.0.1:13000,http://localhost:3000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (d) => {
    stderr += d.toString();
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API exited early (${child.exitCode}): ${stderr}`);
    }
    try {
      const res = await fetch(`${baseUrl}/health`);
      if (res.ok) return { child, baseUrl };
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  child.kill("SIGTERM");
  throw new Error(`API did not become healthy on ${baseUrl}: ${stderr}`);
}

async function stopApi(proc) {
  if (!proc || !proc.child || proc.child.exitCode !== null) return;
  await new Promise((resolve) => {
    proc.child.once("exit", resolve);
    proc.child.kill("SIGTERM");
    setTimeout(() => {
      if (proc.child.exitCode === null) proc.child.kill("SIGKILL");
      resolve();
    }, 3000);
  });
}

async function fetchTimed(url) {
  const start = performance.now();
  const res = await fetch(url);
  const buf = Buffer.from(await res.arrayBuffer());
  const ms = performance.now() - start;
  return { status: res.status, ms, bytes: buf.length, buf, etag: res.headers.get("etag") };
}

// --- 1. API Latency ---

async function benchmarkApiLatency({ apiBin, apiUrl, apiPort, databaseUrl, loadedStates, coldRounds, cachedRounds, searchRounds }) {
  const activeTargets = {};
  for (const [zStr, list] of Object.entries(TILE_TARGETS)) {
    activeTargets[zStr] = list.filter((t) => t.states.some((s) => loadedStates.has(s)));
  }

  const coldByZoom = {};
  const cachedByZoom = {};
  const bytesByZoom = {};
  const coldRawByZoom = {};
  for (const zStr of Object.keys(activeTargets)) {
    coldByZoom[zStr] = [];
    cachedByZoom[zStr] = [];
    bytesByZoom[zStr] = [];
    coldRawByZoom[zStr] = [];
  }

  // Cold tile passes: restart API_BIN before each pass so every request is a real LRU cache miss.
  const effectiveColdRounds = apiBin ? coldRounds : 1;
  for (let round = 1; round <= effectiveColdRounds; round++) {
    let proc = null;
    const base = apiBin ? (proc = await startApi(apiBin, databaseUrl, apiPort)).baseUrl : apiUrl;
    try {
      for (const [zStr, targets] of Object.entries(activeTargets)) {
        for (const t of targets) {
          const r = await fetchTimed(`${base}/tiles/deposits/${zStr}/${t.x}/${t.y}.pbf`);
          assert.equal(r.status, 200, `expected populated tile 200 for ${zStr}/${t.x}/${t.y}, got ${r.status}`);
          coldByZoom[zStr].push(r.ms);
          if (round === 1) bytesByZoom[zStr].push(r.bytes);
          coldRawByZoom[zStr].push({
            round,
            tile: `${zStr}/${t.x}/${t.y}`,
            label: t.label,
            ms: round2(r.ms),
            bytes: r.bytes,
          });
        }
      }
    } finally {
      if (proc) await stopApi(proc);
    }
  }

  // Warm API for cached tiles, search, and coverage.
  let warmProc = null;
  const warmBase = apiBin ? (warmProc = await startApi(apiBin, databaseUrl, apiPort)).baseUrl : apiUrl;
  try {
    // Prime every target tile once.
    for (const [zStr, targets] of Object.entries(activeTargets)) {
      for (const t of targets) {
        const r = await fetchTimed(`${warmBase}/tiles/deposits/${zStr}/${t.x}/${t.y}.pbf`);
        assert.equal(r.status, 200);
      }
    }
    // Measure cached tile responses.
    for (let round = 1; round <= cachedRounds; round++) {
      for (const [zStr, targets] of Object.entries(activeTargets)) {
        for (const t of targets) {
          const r = await fetchTimed(`${warmBase}/tiles/deposits/${zStr}/${t.x}/${t.y}.pbf`);
          assert.equal(r.status, 200);
          cachedByZoom[zStr].push(r.ms);
        }
      }
    }

    // Measure name search (no in-process cache in cmd/api).
    const searchResults = {};
    for (const [category, queries] of Object.entries(SEARCH_QUERIES)) {
      const allMs = [];
      const perQuery = [];
      for (const q of queries) {
        const qMs = [];
        let resultCount = null;
        for (let i = 0; i < searchRounds; i++) {
          const url = `${warmBase}/search?q=${encodeURIComponent(q)}`;
          const r = await fetchTimed(url);
          assert.equal(r.status, 200, `search failed for ${q}: ${r.status}`);
          const parsed = JSON.parse(r.buf.toString("utf8"));
          resultCount = parsed.results.length;
          qMs.push(r.ms);
          allMs.push(r.ms);
        }
        perQuery.push({ query: q, results: resultCount, ...summarize(qMs), rawMs: qMs.map(round2) });
      }
      searchResults[category] = { summary: summarize(allMs), queries: perQuery };
    }

    const tilesSummary = {};
    for (const zStr of Object.keys(activeTargets)) {
      tilesSummary[zStr] = {
        targets: activeTargets[zStr].map((t) => `${zStr}/${t.x}/${t.y} (${t.label})`),
        coldMs: summarize(coldByZoom[zStr]),
        cachedMs: summarize(cachedByZoom[zStr]),
        bytes: summarize(bytesByZoom[zStr]),
        coldRaw: coldRawByZoom[zStr],
      };
    }

    return { tiles: tilesSummary, search: searchResults, warmBase, warmProc };
  } catch (err) {
    if (warmProc) await stopApi(warmProc);
    throw err;
  }
}

// --- 2. National Tile Coverage (Zooms 3, 4, 5, 6) ---

async function benchmarkCoverage({ apiBase, psqlBin, databaseUrl, db }) {
  const zooms = [3, 4, 5, 6];
  const byZoom = {};

  for (const z of zooms) {
    const range = tileRangeForBounds(AUSTRALIA_BOUNDS, z);
    let tilesChecked = 0;
    let tilesNonEmpty = 0;
    let rawFeatures = 0;
    let totalBytes = 0;
    let maxBytes = 0;
    let maxFeaturesInTile = 0;
    const idTileCount = new Map();
    const limitTiles = [];
    const limitTileKeys = new Set();

    for (let x = range.minX; x <= range.maxX; x++) {
      for (let y = range.minY; y <= range.maxY; y++) {
        tilesChecked++;
        const r = await fetchTimed(`${apiBase}/tiles/deposits/${z}/${x}/${y}.pbf`);
        assert(r.status === 200 || r.status === 204, `unexpected status ${r.status} for ${z}/${x}/${y}`);
        if (r.status === 204 || r.bytes === 0) continue;

        tilesNonEmpty++;
        totalBytes += r.bytes;
        if (r.bytes > maxBytes) maxBytes = r.bytes;

        const features = decodeMvtDeposits(r.buf);
        rawFeatures += features.length;
        if (features.length > maxFeaturesInTile) maxFeaturesInTile = features.length;

        for (const f of features) {
          assert(typeof f.id === "string" && f.id.length > 0, `missing id property in ${z}/${x}/${y}`);
          idTileCount.set(f.id, (idTileCount.get(f.id) || 0) + 1);
        }

        if (features.length >= 20000) {
          const dbInTile = countInTileEnvelope(psqlBin, databaseUrl, z, x, y);
          limitTiles.push({
            tile: `${z}/${x}/${y}`,
            returnedFeatures: features.length,
            dbFeaturesInEnvelope: dbInTile,
            droppedInTile: Math.max(0, dbInTile - features.length),
            bytes: r.bytes,
          });
          limitTileKeys.add(`${x}/${y}`);
        }
      }
    }

    let idsRepeatedAcrossTiles = 0;
    let unexpectedExtraIds = 0;
    for (const [id, count] of idTileCount.entries()) {
      if (count > 1) idsRepeatedAcrossTiles++;
      if (!db.byId.has(id)) unexpectedExtraIds++;
    }

    const byState = {};
    for (const [st, count] of Object.entries(db.countByState)) {
      byState[st] = { dbCount: count, decodedUnique: 0, dropped: 0, droppedPct: 0 };
    }

    let droppedTotal = 0;
    let droppedInLimitTiles = 0;
    let droppedOutsideGrid = 0;
    let droppedOther = 0;

    for (const [id, row] of db.byId.entries()) {
      if (idTileCount.has(id)) {
        byState[row.state].decodedUnique++;
      } else {
        droppedTotal++;
        byState[row.state].dropped++;
        const tc = lonLatToTile(row.lon, row.lat, z);
        if (tc.x < range.minX || tc.x > range.maxX || tc.y < range.minY || tc.y > range.maxY) {
          droppedOutsideGrid++;
        } else if (limitTileKeys.has(`${tc.x}/${tc.y}`)) {
          droppedInLimitTiles++;
        } else {
          droppedOther++;
        }
      }
    }

    for (const st of Object.keys(byState)) {
      byState[st].droppedPct = round2((byState[st].dropped / byState[st].dbCount) * 100);
    }

    byZoom[z] = {
      grid: range,
      tilesChecked,
      tilesNonEmpty,
      totalBytes,
      maxTileBytes: maxBytes,
      maxFeaturesInTile,
      rawFeatures,
      uniqueDecodedIds: idTileCount.size,
      duplicateFeatureOccurrences: rawFeatures - idTileCount.size,
      idsRepeatedAcrossTiles,
      unexpectedExtraIds,
      dbTotal: db.total,
      droppedTotal,
      droppedPct: round2((droppedTotal / db.total) * 100),
      droppedInLimitTiles,
      droppedOutsideGrid,
      droppedOther,
      limitTiles,
      byState,
    };
  }
  return byZoom;
}

// --- 3. Map Load (/national at 390x844) ---

async function benchmarkMapLoad({ webUrl, mapRuns, playwrightModule, chromiumPath }) {
  const { chromium } = require(playwrightModule);
  const browser = await chromium.launch({
    executablePath: chromiumPath || undefined,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  const runs = [];
  try {
    for (let run = 1; run <= mapRuns; run++) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const page = await context.newPage();
      const depositTiles = [];
      const pendingBodies = [];
      const failedRequests = [];
      const pageErrors = [];
      const navStart = performance.now();

      page.on("pageerror", (e) => pageErrors.push(e.message));
      page.on("requestfailed", (req) => {
        failedRequests.push({ url: req.url(), error: req.failure()?.errorText || "failed" });
      });
      page.on("response", (res) => {
        const url = res.url();
        if (url.includes("/tiles/deposits/")) {
          const arrivedMs = performance.now() - navStart;
          const entry = {
            url: new URL(url).pathname,
            status: res.status(),
            bytes: Number(res.headers()["content-length"] || 0),
            arrivedMs: round2(arrivedMs),
          };
          depositTiles.push(entry);
          if (res.status() === 200) {
            pendingBodies.push(
              res
                .body()
                .then((b) => {
                  entry.bytes = b.length;
                })
                .catch(() => {}),
            );
          }
        }
      });

      await page.goto(`${webUrl.replace(/\/$/, "")}/national`, {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      });
      await page.locator(".maplibregl-canvas").waitFor({ state: "visible", timeout: 30000 });

      const mapState = await page.evaluate(async () => {
        function findMapInstance() {
          const el = document.querySelector(".map");
          if (!el) return null;
          const fiberKey = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
          if (!fiberKey) return null;
          let fiber = el[fiberKey];
          while (fiber) {
            let hook = fiber.memoizedState;
            while (hook) {
              const cur = hook.memoizedState && hook.memoizedState.current;
              if (
                cur &&
                typeof cur.queryRenderedFeatures === "function" &&
                typeof cur.isSourceLoaded === "function" &&
                typeof cur.getLayer === "function" &&
                typeof cur.once === "function"
              ) {
                return cur;
              }
              hook = hook.next;
            }
            fiber = fiber.return;
          }
          return null;
        }

        const deadline = performance.now() + 45000;
        let map = findMapInstance();
        while (!map && performance.now() < deadline) {
          await new Promise((r) => setTimeout(r, 20));
          map = findMapInstance();
        }
        if (!map) throw new Error("could not locate MapLibre Map instance on /national");

        function snapshotIfReady() {
          if (!map.getLayer("deposits")) return null;
          if (!map.isSourceLoaded("deposits")) return null;
          if (!map.loaded() || map.isMoving()) return null;
          const rendered = map.queryRenderedFeatures({ layers: ["deposits"] });
          if (rendered.length === 0) return null;
          return {
            zoom: Math.round(map.getZoom() * 1000) / 1000,
            renderedFeatures: rendered.length,
          };
        }

        return await new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            reject(
              new Error(
                `timed out waiting for idle with deposits drawn (hasLayer=${Boolean(map.getLayer("deposits"))}, sourceLoaded=${map.getSource("deposits") ? map.isSourceLoaded("deposits") : false}, loaded=${map.loaded()})`,
              ),
            );
          }, 45000);

          const check = () => {
            const snap = snapshotIfReady();
            if (snap) {
              clearTimeout(timer);
              map.off("idle", check);
              resolve(snap);
            }
          };
          map.on("idle", check);
          check();
        });
      });

      const idleMs = performance.now() - navStart;
      await Promise.all(pendingBodies);
      const totalDepositBytes = depositTiles.reduce((sum, t) => sum + t.bytes, 0);
      const lastDepositTileMs = depositTiles.length
        ? Math.max(...depositTiles.map((t) => t.arrivedMs))
        : null;

      runs.push({
        run,
        idleMs: round2(idleMs),
        zoom: mapState.zoom,
        renderedFeatures: mapState.renderedFeatures,
        depositTilesCount: depositTiles.length,
        depositTilesBytes: totalDepositBytes,
        lastDepositTileMs,
        depositTiles: depositTiles.map((t) => `${t.url} (${t.status}, ${t.bytes}B @ ${t.arrivedMs}ms)`),
        pageErrors,
        failedRequestsCount: failedRequests.length,
      });

      await context.close();
    }
  } finally {
    await browser.close();
  }

  return {
    viewport: "390x844",
    renderer: "headless Chromium + SwiftShader (software WebGL; not phone performance)",
    idleMs: summarize(runs.map((r) => r.idleMs)),
    runs,
  };
}

async function main() {
  const startedAt = performance.now();
  const databaseUrl =
    process.env.DATABASE_URL || "postgres://postgres:postgres@127.0.0.1:55433/ozexplore?sslmode=disable";
  const apiBin = process.env.API_BIN || "";
  const apiUrl = process.env.API_URL || "http://127.0.0.1:18080";
  const apiPort = Number(process.env.API_PORT || 18081);
  const webUrl = process.env.WEB_URL || "http://127.0.0.1:13000";
  const skipMap = process.env.SKIP_MAP === "1";
  const psqlBin = process.env.PSQL_BIN || "psql";
  const coldRounds = Number(process.env.COLD_ROUNDS || (apiBin ? 10 : 1));
  const cachedRounds = Number(process.env.CACHED_ROUNDS || 25);
  const searchRounds = Number(process.env.SEARCH_ROUNDS || 10);
  const mapRuns = Number(process.env.MAP_RUNS || 5);
  const playwrightModule = process.env.PLAYWRIGHT_MODULE || "playwright";
  const chromiumPath = process.env.CHROMIUM_PATH || "";

  const db = loadDbSnapshot(psqlBin, databaseUrl);
  assert(db.total > 0, "deposits table is empty; ingest at least one state before running");
  const loadedStates = new Set(Object.keys(db.countByState));

  const apiResult = await benchmarkApiLatency({
    apiBin,
    apiUrl,
    apiPort,
    databaseUrl,
    loadedStates,
    coldRounds,
    cachedRounds,
    searchRounds,
  });

  let coverage;
  try {
    coverage = await benchmarkCoverage({
      apiBase: apiResult.warmBase,
      psqlBin,
      databaseUrl,
      db,
    });
  } finally {
    if (apiResult.warmProc) await stopApi(apiResult.warmProc);
  }

  let mapLoad = null;
  if (!skipMap) {
    mapLoad = await benchmarkMapLoad({
      webUrl,
      mapRuns,
      playwrightModule,
      chromiumPath,
    });
  }

  const report = {
    timestamp: new Date().toISOString(),
    elapsedSec: round2((performance.now() - startedAt) / 1000),
    dataset: {
      total: db.total,
      byState: db.countByState,
    },
    apiLatency: {
      coldMode: apiBin
        ? `fresh cmd/api process per round (${coldRounds} rounds; API LRU cache cold, PostgreSQL warm)`
        : "single pass against running API",
      tiles: apiResult.tiles,
      search: apiResult.search,
    },
    coverage,
    mapLoad,
  };

  if (process.env.JSON_OUT) {
    fs.writeFileSync(process.env.JSON_OUT, JSON.stringify(report, null, 2) + "\n", "utf8");
  }

  printHumanSummary(report);
}

function printHumanSummary(report) {
  console.log(`\n=== OzExplore National Benchmark (${report.timestamp}) ===`);
  console.log(`Dataset: ${report.dataset.total} deposits (${JSON.stringify(report.dataset.byState)})`);
  console.log(`Total script elapsed: ${report.elapsedSec}s`);

  console.log(`\n--- 1. Deposit Tile Latency (${report.apiLatency.coldMode}) ---`);
  for (const [z, s] of Object.entries(report.apiLatency.tiles)) {
    console.log(
      `z=${z}: cold(n=${s.coldMs.n}) p50=${s.coldMs.p50}ms p95=${s.coldMs.p95}ms max=${s.coldMs.max}ms | ` +
        `cached(n=${s.cachedMs.n}) p50=${s.cachedMs.p50}ms p95=${s.cachedMs.p95}ms max=${s.cachedMs.max}ms | ` +
        `bytes(n=${s.bytes.n}) min=${s.bytes.min} p50=${s.bytes.p50} p95=${s.bytes.p95} max=${s.bytes.max}`,
    );
  }

  console.log("\n--- 1b. Name Search Latency ---");
  for (const [cat, s] of Object.entries(report.apiLatency.search)) {
    console.log(
      `${cat}: n=${s.summary.n} p50=${s.summary.p50}ms p95=${s.summary.p95}ms max=${s.summary.max}ms`,
    );
    for (const q of s.queries) {
      console.log(
        `  q="${q.query}" (hits=${q.results}): n=${q.n} p50=${q.p50}ms p95=${q.p95}ms max=${q.max}ms`,
      );
    }
  }

  console.log("\n--- 2. National Tile Coverage (Australia bounds 112..-44..154..-10) ---");
  for (const [z, c] of Object.entries(report.coverage)) {
    console.log(
      `z=${z}: tiles=${c.tilesNonEmpty}/${c.tilesChecked} rawFeatures=${c.rawFeatures} uniqueIds=${c.uniqueDecodedIds}/${c.dbTotal} ` +
        `bufferDupes=${c.duplicateFeatureOccurrences} (multiTileIds=${c.idsRepeatedAcrossTiles}) ` +
        `dropped=${c.droppedTotal} (${c.droppedPct}%, in20kLimitTiles=${c.droppedInLimitTiles}, outsideGrid=${c.droppedOutsideGrid}, other=${c.droppedOther}) ` +
        `totalBytes=${c.totalBytes} maxTileBytes=${c.maxTileBytes}`,
    );
    for (const lt of c.limitTiles) {
      console.log(
        `  LIMIT 20000 hit: tile=${lt.tile} returned=${lt.returnedFeatures} dbInEnvelope=${lt.dbFeaturesInEnvelope} dropped=${lt.droppedInTile} bytes=${lt.bytes}`,
      );
    }
    const stateStr = Object.entries(c.byState)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([st, v]) => `${st}: ${v.decodedUnique}/${v.dbCount} (dropped ${v.dropped}, ${v.droppedPct}%)`)
      .join(" | ");
    console.log(`  byState: ${stateStr}`);
  }

  if (report.mapLoad) {
    console.log(`\n--- 3. /national Map Load (${report.mapLoad.viewport}, ${report.mapLoad.renderer}) ---`);
    const m = report.mapLoad.idleMs;
    console.log(`idle with deposits drawn: n=${m.n} p50=${m.p50}ms p95=${m.p95}ms max=${m.max}ms`);
    for (const r of report.mapLoad.runs) {
      console.log(
        `  run ${r.run}: idle=${r.idleMs}ms zoom=${r.zoom} renderedFeatures=${r.renderedFeatures} ` +
          `depositTiles=${r.depositTilesCount} (${r.depositTilesBytes}B, lastTile=${r.lastDepositTileMs}ms) ` +
          `errors=${r.pageErrors.length} failedReqs=${r.failedRequestsCount}`,
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
