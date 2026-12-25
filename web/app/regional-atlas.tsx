"use client";
import { matchesCommodity } from "./commodity";
import * as ml from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import type { Feature, Geometry } from "geojson";
import "./regional.css";
import Fieldbook, {type Site} from "./fieldbook";
type Row = [string, string, number, number, string[], string | null];
type Pack = [Row[], Feature<Geometry>[]];
type Meta = { file: string; count: number; bytes: number; built: string };
const names: Record<string, string> = {
  QLD: "Queensland",
  WA: "Western Australia",
  VIC: "Victoria",
  NSW: "New South Wales",
  TAS: "Tasmania",
};
const centres: Record<string, [number, number]> = {
  QLD: [145, -22],
  WA: [121, -26],
  VIC: [145, -37],
  NSW: [147, -33],
  TAS: [147, -42],
};
const credits: Record<string, string> = {
  QLD: "State of Queensland · GSQ MINOCC and Mines Permits Current",
  WA: "State of Western Australia · MINEDEX",
  TAS: "State of Tasmania · Mineral Resources Tasmania",
  NSW: "State of NSW · Geological Survey of NSW",
  VIC: "State of Victoria · MINSITE",
};
const licences: Record<string, string> = {
  TAS: "https://creativecommons.org/licenses/by/3.0/au/",
  NSW: "https://data.nsw.gov.au/data/dataset/nsw-mineral-occurrences",
};
export default function Atlas() {
  const [phoneView, setPhoneView] = useState<"Map" | "Search" | "Notebook">("Map");
  const panel = useRef<HTMLElement>(null);
  function openPhoneView(view: typeof phoneView) {
    setPhoneView(view);
    if (panel.current) {
      panel.current.scrollTop = 0;
      const book = panel.current.querySelector("details");
      if (view === "Notebook" && book) book.open = true;
    }
  }
  const node = useRef<HTMLDivElement>(null),
    map = useRef<ml.Map | null>(null);
  const [state, setState] = useState("QLD"),
    [index, setIndex] = useState<Record<string, Meta>>({}),
    [pack, setPack] = useState<Pack | null>(null);
  const [query, setQuery] = useState(""),
    [mineral, setMineral] = useState(""),
    [selected, select] = useState<Row | null>(null),
    [leases, setLeases] = useState(false);
  const [notice, setNotice] = useState(""),
    [saved, setSaved] = useState(false),
    [saving, setSaving] = useState(false),
    [ready, setReady] = useState(false);
  const [groupCount, setGroupCount] = useState<number | null>(null);
  const [permit, setPermit] = useState<{
    label: string;
    kind: string;
    status: string;
  } | null>(null);
  const [bookmark, setBookmark] = useState<Site | null>(null);
  const [loadedRegion, setLoadedRegion] = useState("");
  const meta = index[state];
  useEffect(() => {
    setState(localStorage.getItem("oz-last-state") || "QLD");
    fetch("/atlas/index.json")
      .then((r) => r.json())
      .then(setIndex)
      .catch(() => setNotice("Regional catalogue unavailable."));
  }, []);
  useEffect(() => {
    if (!meta) return;
    let live = true;
    setPermit(null);
    setGroupCount(null);
    setPack(null);
    select(null);
    setQuery("");
    setNotice("");
    setSaved(false);
    (async () => {
      const url = "/atlas/" + meta.file;
      const cached = window.caches
        ? await (await caches.open("oz-regions")).match(url)
        : undefined;
      const r = cached || (await fetch(url));
      if (!r.ok || !r.body) throw Error();
      const data = (await new Response(
        r.body.pipeThrough(new DecompressionStream("gzip")),
      ).json()) as Pack;
      if (live) {
        setLoadedRegion(state);
        setPack(data);
        setSaved(!!cached);
        localStorage.setItem("oz-last-state", state);
      }
    })().catch(() => {
      if (live) setNotice("Region unavailable. Connect once to download it.");
    });
    return () => {
      live = false;
    };
  }, [state, meta]);
  useEffect(() => {
    if (!bookmark || !ready || !pack || loadedRegion !== bookmark.region || !map.current) return;
    const row = pack[0].find(r => r[0] === bookmark.id);
    if (row) focus(row);
    else map.current.jumpTo({ center: [bookmark.lon, bookmark.lat], zoom: 12 });
    if (row) setBookmark(null);
  }, [bookmark, ready, pack, loadedRegion]);

  async function save() {
    setSaving(true);
    try {
      const reg = await navigator.serviceWorker.register("/atlas-sw.js");
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, reject) => setTimeout(() => reject(Error()), 60000)),
      ]);
      if (!reg.active) throw Error();
      const cache = await caches.open("oz-regions");
      await cache.add("/atlas/" + meta.file);
      localStorage.setItem("oz-last-state", state);
      setSaved(true);
      setNotice("Map and search saved for offline use.");
    } catch {
      setNotice("Download failed. Check connection and browser storage.");
    } finally {
      setSaving(false);
    }
  }
  function focus(r: Row) {
    setPhoneView("Map");
    setGroupCount(null);
    setPermit(null);
    select(r);
    setQuery("");
    map.current?.jumpTo({ center: [r[2], r[3]], zoom: 12 });
  }
  useEffect(() => {
    if (!node.current || !pack) return;
    setReady(false);
    ml.setWorkerUrl("/maplibre-gl-worker.mjs");
    const m = new ml.Map({
      container: node.current,
      center: centres[state],
      zoom: state === "TAS" ? 6 : 4.7,
      style: {
        version: 8,
        sources: {
          land: {
            type: "geojson",
            data: "/atlas/australia.json",
            attribution:
              "State boundaries © Australian Bureau of Statistics · CC BY 4.0",
          },
        },
        layers: [
          {
            id: "water",
            type: "background",
            paint: { "background-color": "#cee1e5" },
          },
          {
            id: "land",
            type: "fill",
            source: "land",
            paint: { "fill-color": "#eff1e8", "fill-outline-color": "#98aba7" },
          },
        ],
      },
      attributionControl: { compact: true },
    });
    map.current = m;
    m.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");
    m.addControl(new ml.ScaleControl({ unit: "metric" }), "bottom-left");
    m.addControl(
      new ml.GeolocateControl({
        positionOptions: { enableHighAccuracy: true },
        trackUserLocation: false,
      }),
      "top-right",
    );
    m.on("load", () => {
      m.addSource("permits", {
        type: "geojson",
        data: { type: "FeatureCollection", features: pack[1] },
      });
      m.addLayer({
        id: "leases",
        type: "line",
        source: "permits",
        minzoom: 6,
        layout: { visibility: "none" },
        paint: { "line-color": "#ad623b", "line-width": 1.4 },
      });
      m.addLayer(
        {
          id: "permit-areas",
          type: "fill",
          source: "permits",
          minzoom: 6,
          layout: { visibility: "none" },
          paint: { "fill-color": "#ad623b", "fill-opacity": 0.08 },
        },
        "leases",
      );
      m.on("click", "permit-areas", (e) => {
        if (m.queryRenderedFeatures(e.point, { layers: ["dots"] }).length)
          return;
        const p = e.features?.[0]?.properties;
        if (p) {
          select(null);
          setPermit({
            label: String(p.label),
            kind: String(p.kind),
            status: String(p.status),
          });
        }
      });
      m.addSource("sites", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
        cluster: true,
        clusterRadius: 60,
        clusterMaxZoom: 10,
        attribution:
          credits[state] +
          ' · <a href="' +
          (licences[state] || "https://creativecommons.org/licenses/by/4.0/") +
          '">Licence</a>',
      });
      m.addLayer({
        id: "dots",
        type: "circle",
        source: "sites",
        paint: {
          "circle-radius": ["case", ["has", "point_count"], 17, 5],
          "circle-color": [
            "case", ["has", "point_count"],
            ["step", ["get", "point_count"], "#49736b", 100, "#24605a", 1000, "#103f3b"],
            "#b35724",
          ],
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#fff",
        },
      });
      m.addLayer({
        id: "counts",
        type: "symbol",
        source: "sites",
        filter: ["has", "point_count"],
        layout: {
          "text-field": [
            "let", "n", ["to-number", ["get", "point_count"]],
            ["case",
              ["<", ["var", "n"], 100], ["to-string", ["var", "n"]],
              ["<", ["var", "n"], 1000],
              ["concat", ["*", 100, ["floor", ["/", ["var", "n"], 100]]], "+"],
              ["concat", ["floor", ["/", ["var", "n"], 1000]], "k+"],
            ],
          ],
          "text-font": ["Arial"],
          "text-size": 12,
          "text-allow-overlap": true,
        },
        paint: { "text-color": "white" },
      });
      m.addLayer({
        id: "labels",
        type: "symbol",
        source: "sites",
        minzoom: 9,
        filter: ["!", ["has", "point_count"]],
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Arial"],
          "text-size": 12,
          "text-offset": [0, 1],
          "text-anchor": "top",
        },
        paint: { "text-halo-color": "white", "text-halo-width": 2 },
      });
      m.on("click", "dots", async (e) => {
        const f = e.features?.[0];
        if (!f || f.geometry.type !== "Point") return;
        if (f.properties.cluster) {
          select(null);
          setPermit(null);
          setGroupCount(Number(f.properties.point_count));
          const zoom = await (
            m.getSource("sites") as ml.GeoJSONSource
          ).getClusterExpansionZoom(f.properties.cluster_id);
          m.jumpTo({
            center: f.geometry.coordinates as [number, number],
            zoom: zoom + 0.1,
          });
        } else focus(pack[0][f.properties.idx]);
      });
      m.on("mouseenter", "dots", () => {
        m.getCanvas().style.cursor = "pointer";
      });
      m.on("mouseleave", "dots", () => {
        m.getCanvas().style.cursor = "";
      });
      setReady(true);
    });
    return () => {
      map.current = null;
      m.remove();
    };
  }, [pack, state]);
  useEffect(() => {
    const s = map.current?.getSource("sites") as ml.GeoJSONSource | undefined;
    if (!s || !pack) return;
    s.setData({
      type: "FeatureCollection",
      features: pack[0].flatMap((r, idx) =>
        !matchesCommodity(r[4], mineral)
          ? []
          : [
              {
                type: "Feature" as const,
                geometry: { type: "Point" as const, coordinates: [r[2], r[3]] },
                properties: { name: r[1], idx },
              },
            ],
      ),
    });
  }, [ready, pack, mineral]);
  useEffect(() => {
    if (!leases) setPermit(null);
    if (map.current?.getLayer("permit-areas"))
      map.current.setLayoutProperty(
        "permit-areas",
        "visibility",
        leases ? "visible" : "none",
      );
    if (map.current?.getLayer("leases"))
      map.current.setLayoutProperty(
        "leases",
        "visibility",
        leases ? "visible" : "none",
      );
  }, [ready, leases]);
  useEffect(() => {
    if (!selected || !map.current) return;
    const marker = new ml.Marker({ color: "#b35724" })
      .setLngLat([selected[2], selected[3]])
      .addTo(map.current);
    return () => {
      marker.remove();
    };
  }, [selected]);
  const q = query.trim().toLowerCase(),
    hits: Row[] = [];
  if (q && pack)
    for (const r of pack[0]) {
      if (
        matchesCommodity(r[4], mineral) &&
        (r[1].toLowerCase().includes(q) ||
          r[0].toLowerCase().endsWith(":" + q) ||
          r[0].toLowerCase() === q)
      ) {
        hits.push(r);
        if (hits.length === 20) break;
      }
    }
  return (
    <main className="atlas" data-view={phoneView}>
      <header className="phoneHeader">
        <div className="wordmark">OzExplore</div>
        <button onClick={() => openPhoneView("Search")} aria-label="Change region">{state} <span aria-hidden="true">⌄</span></button>
      </header>
      <aside className="atlasPanel" ref={panel}>
        <h1>OzExplore</h1>
        <p>Australian mineral atlas</p>
        <div className="atlasTools">
        <h2 className="phoneTitle">Search the atlas</h2>
        <label>
          Region
          <select
            aria-label="Region"
            disabled={saving}
            value={state}
            onChange={(e) => {
              setBookmark(null);
              setState(e.target.value);
              setMineral("");
            }}
          >
            {Object.entries(names).map(([v, n]) => (
              <option key={v} value={v}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          Search sites
          <input
            type="search"
            placeholder="Site name or official ID"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              select(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && hits[0]) focus(hits[0]);
              if (e.key === "Escape") setQuery("");
            }}
          />
        </label>
        {q && (
          <div className="atlasHits">
            {hits.map((r) => (
              <button key={r[0]} onClick={() => focus(r)}>
                {r[1]} <small>{r[0].split(":")[1]}</small>
              </button>
            ))}
            {!hits.length && "No matching sites"}
          </div>
        )}
        <label>
          Commodity
          <select
            aria-label="Commodity"
            value={mineral}
            onChange={(e) => {
              setGroupCount(null);
              setMineral(e.target.value);
              select(null);
            }}
          >
            {["", "AU", "CU", "AG", "PB", "ZN", "SN", "NI", "FE"].map((v) => (
              <option key={v} value={v}>
                {v || "All commodities"}
              </option>
            ))}
          </select>
        </label>
        {state === "QLD" && (
          <label className="check">
            <input
              type="checkbox"
              checked={leases}
              onChange={(e) => setLeases(e.target.checked)}
            />
            Permit outlines · zoom 6+
          </label>
        )}
        <small className="atlasKey">
          {groupCount === null ? "Numbers count sites. Tap a group to zoom." : `Selected group: ${groupCount.toLocaleString("en-AU")} sites.`}
        </small>
        <section className="storage">
          <strong>{meta?.count.toLocaleString() || "…"} sites</strong>
          <span>
            {meta?.built} · {meta ? (meta.bytes / 1e6).toFixed(2) : "…"} MB
          </span>
          <button disabled={!pack || saved || saving} onClick={save}>
            {saving
              ? "Saving…"
              : saved
                ? "Saved on this device"
                : "Download for offline use"}
          </button>
          <small role="status">{notice}</small>
        </section>
        <a href="/national">Online national map ↗</a>
        </div>
        <h2 className="phoneTitle notebookTitle">Field notebook</h2>
        <Fieldbook
          openSite={s => {
            setPhoneView("Map");
            select(null);
            setPermit(null);
            setMineral("");
            setBookmark(s);
            setState(s.region);
          }}
          catalogue={index}
          site={
            selected && meta
              ? {
                  id: selected[0],
                  name: selected[1],
                  lon: selected[2],
                  lat: selected[3],
                  region: state,
                  edition: meta.file,
                }
              : null
          }
          centre={() => {
            const point = map.current?.getCenter();
            return point ? { lon: point.lng, lat: point.lat } : null;
          }}
        />
      </aside>
      <div className="atlasMap" ref={node} />
      <div className="mapHeading">
        <h1>{names[state]}</h1>
        <span>{mineral || "Mineral sites"}{meta && !mineral ? " · " + meta.count.toLocaleString("en-AU") : ""}</span>
      </div>
      <div className="phoneMapStatus" role="status">{!pack && notice ? notice : groupCount !== null ? groupCount.toLocaleString("en-AU") + " sites in selected group" : ""}</div>
      <nav className="phoneNav" aria-label="Atlas navigation">
        {(["Map", "Search", "Notebook"] as const).map(view => (
          <button key={view} aria-current={phoneView === view ? "page" : undefined} onClick={() => openPhoneView(view)}>
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round">
              {view === "Map" ? <path d="M2.5 5.5 9 3l6 2.5L21.5 3v15.5L15 21l-6-2.5L2.5 21z M9 3v15.5 M15 5.5V21"/> : view === "Search" ? <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></> : <path d="M6 3h13v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z M8 3v18 M11 8h5 M11 12h4"/>}
            </svg>{view}
          </button>
        ))}
      </nav>
      {bookmark && !selected && (
        <article className="siteCard">
          <h2>{bookmark.name}</h2>
          <p>{bookmark.lat.toFixed(5)}, {bookmark.lon.toFixed(5)} · WGS84</p>
          <p>{notice || (loadedRegion === bookmark.region && pack ? "Saved site snapshot" : "Opening region…")}</p>
          <button aria-label="Return to notebook" onClick={() => {
            setBookmark(null);
            openPhoneView("Notebook");
            document.querySelector<HTMLElement>(".fieldbook > summary")?.focus();
          }}>×</button>
        </article>
      )}
      {permit && (
        <article className="siteCard">
          <button aria-label="Close permit" onClick={() => setPermit(null)}>
            ×
          </button>
          <small>Queensland resource authority</small>
          <h2>{permit.label}</h2>
          <p>
            {permit.kind} · {permit.status}
          </p>
          <a
            href="https://www.business.qld.gov.au/industries/mining-energy-water/resources/minerals-coal/online-services/searches"
            target="_blank"
            rel="noreferrer"
          >
            Holder and contact register ↗
          </a>
          <p>Enter {permit.label} in the public report search (online).</p>
        </article>
      )}
      {selected && (
        <article className="siteCard">
          <button aria-label="Close details" onClick={() => select(null)}>
            ×
          </button>
          <small>
            {names[state]} · {selected[0].split(":")[1]}
          </small>
          <h2>{selected[1]}</h2>
          <p>{selected[4].join(" · ") || "Commodity unrecorded"}</p>
          <p>
            {selected[5] || "Status unrecorded"} · {selected[3].toFixed(4)},{" "}
            {selected[2].toFixed(4)}
          </p>
        </article>
      )}
    </main>
  );
}
