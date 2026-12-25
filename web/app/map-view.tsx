"use client";

import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, VectorTileSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";

type Deposit = {
  id: string;
  name: string;
  commodities: string[];
  state: string;
  status: string | null;
  lon: number;
  lat: number;
};

const COMMODITIES = [
  { value: "", label: "any" },
  { value: "AU", label: "Au" },
  { value: "AG", label: "Ag" },
  { value: "CU", label: "Cu" },
  { value: "PB", label: "Pb" },
  { value: "ZN", label: "Zn" },
];

const STATES = [
  ["", "any state"],
  ["WA", "WA"],
  ["QLD", "QLD"],
  ["NSW", "NSW"],
  ["NT", "NT"],
  ["SA", "SA"],
  ["VIC", "VIC"],
  ["TAS", "TAS"],
  ["ACT", "ACT"],
] as const;

const minoccCatalogue = "https://www.data.qld.gov.au/dataset/ds000004";
const firstPointZoom = 7;

const clusterFilter = [">", ["to-number", ["get", "count"]], 1] as maplibregl.FilterSpecification;
const siteFilter = [
  "any",
  ["!", ["has", "count"]],
  ["<=", ["to-number", ["get", "count"]], 1],
] as maplibregl.FilterSpecification;

function tileTemplate(commodity: string, state: string) {
  const params = new URLSearchParams();
  if (commodity) params.set("commodity", commodity);
  if (state) params.set("state", state);
  const query = params.toString();
  return `${location.origin}/tiles/deposits/{z}/{x}/{y}.pbf${query ? `?${query}` : ""}`;
}

export default function MapView() {
  const mapNode = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const filters = useRef({ commodity: "", state: "" });
  const [commodity, setCommodity] = useState("");
  const [stateCode, setStateCode] = useState("");
  filters.current = { commodity, state: stateCode };
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Deposit[] | null>(null);
  const [searchError, setSearchError] = useState("");
  const [selected, setSelected] = useState<Deposit | null>(null);
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    const node = mapNode.current;
    if (!node || mapRef.current) return;

    maplibregl.setWorkerUrl(`${location.origin}/maplibre-gl-worker.mjs`);
    const map = new maplibregl.Map({
      container: node,
      style: "https://tiles.openfreemap.org/styles/positron",
      bounds: [
        [112, -44],
        [154, -10],
      ],
      fitBoundsOptions: { padding: 40 },
      attributionControl: false,
    });
    map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution:
          '<a href="https://openfreemap.org/" target="_blank" rel="noreferrer">OpenFreeMap</a> © OpenMapTiles © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>',
      }),
    );
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 10,
      className: "tip",
    });

    map.on("load", () => {
      map.addSource("deposits", {
        type: "vector",
        attribution: `Queensland sites © State of Queensland (<a href="${minoccCatalogue}">GSQ MINOCC</a>, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>) · WA MINEDEX · Victoria MINSITE (CC BY 4.0) · <a href="https://data.nsw.gov.au/data/dataset/nsw-mineral-occurrences">NSW MetIndEx (CC BY)</a> · <a href="https://www.mrt.tas.gov.au/products/digital_data">MRT © State of Tasmania (CC BY 3.0 AU)</a>`,
        tiles: [tileTemplate(filters.current.commodity, filters.current.state)],
        minzoom: 0,
        maxzoom: 16,
      });
      map.addLayer({
        id: "deposit-clusters",
        type: "circle",
        source: "deposits",
        "source-layer": "deposits",
        filter: clusterFilter,
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["to-number", ["get", "count"]],
            2, 16,
            40, 20,
            400, 26,
            4000, 34,
            40000, 42,
          ],
          "circle-color": "#8c3b22",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#f4efe4",
          "circle-opacity": 0.95,
        },
      });
      map.addLayer({
        id: "deposit-cluster-count",
        type: "symbol",
        source: "deposits",
        "source-layer": "deposits",
        filter: clusterFilter,
        layout: {
          "text-field": ["to-string", ["get", "count"]],
          "text-font": ["Noto Sans Bold"],
          "text-size": 12,
          "text-allow-overlap": true,
        },
        paint: { "text-color": "#f4efe4" },
      });
      map.addLayer({
        id: "deposits",
        type: "circle",
        source: "deposits",
        "source-layer": "deposits",
        filter: siteFilter,
        paint: {
          "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4, 8, 8, 12, 11],
          "circle-color": "#8c3b22",
          "circle-stroke-width": 1.5,
          "circle-stroke-color": "#f4efe4",
          "circle-opacity": 0.95,
        },
      });
      map.addSource("selected", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: "selected",
        type: "circle",
        source: "selected",
        paint: {
          "circle-radius": 14,
          "circle-color": "rgba(140, 59, 34, 0)",
          "circle-stroke-width": 2,
          "circle-stroke-color": "#1c1915",
        },
      });
    });

    const setPointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const clearPointer = () => {
      map.getCanvas().style.cursor = "";
      popup.remove();
    };
    map.on("mouseenter", "deposits", setPointer);
    map.on("mouseenter", "deposit-clusters", setPointer);
    map.on("mouseleave", "deposits", clearPointer);
    map.on("mouseleave", "deposit-clusters", clearPointer);
    map.on("mousemove", "deposits", (event) => {
      const name = event.features?.[0]?.properties?.name;
      if (!name) return;
      popup.setLngLat(event.lngLat).setText(String(name)).addTo(map);
    });
    map.on("mousemove", "deposit-clusters", (event) => {
      const count = event.features?.[0]?.properties?.count;
      if (count == null) return;
      popup.setLngLat(event.lngLat).setText(`${count} sites`).addTo(map);
    });
    map.on("click", "deposit-clusters", (event) => {
      const feature = event.features?.[0];
      if (!feature || feature.geometry.type !== "Point") return;
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const camera = {
        center: feature.geometry.coordinates as [number, number],
        zoom: Math.min((map.getZoom() ?? 2) + 2, 16),
      };
      if (reduce) map.jumpTo(camera);
      else map.flyTo({ ...camera, essential: true });
    });
    map.on("click", "deposits", (event) => {
      const id = event.features?.[0]?.properties?.id;
      if (id) void openDeposit(String(id), map);
    });

    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const source = map?.getSource("deposits") as VectorTileSource | undefined;
    if (!source?.setTiles) return;
    source.setTiles([tileTemplate(commodity, stateCode)]);
  }, [commodity, stateCode]);

  useEffect(() => {
    const text = query.trim();
    if ([...text].length < 2) {
      setResults(null);
      setSearchError("");
      return;
    }
    const ctrl = new AbortController();
    const timer = window.setTimeout(async () => {
      const params = new URLSearchParams({ q: text });
      if (commodity) params.set("commodity", commodity);
      if (stateCode) params.set("state", stateCode);
      try {
        const res = await fetch(`/search?${params}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`search ${res.status}`);
        const body = (await res.json()) as { results: Deposit[] };
        setResults(body.results);
        setSearchError("");
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setSearchError("search failed");
        setResults(null);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, commodity, stateCode]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") clearSelection();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function openDeposit(id: string, map = mapRef.current) {
    setDetailError("");
    try {
      const res = await fetch(`/deposits/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(`deposit ${res.status}`);
      const deposit = (await res.json()) as Deposit;
      setSelected(deposit);
      setResults(null);
      const source = map?.getSource("selected") as GeoJSONSource | undefined;
      source?.setData({
        type: "Feature",
        geometry: { type: "Point", coordinates: [deposit.lon, deposit.lat] },
        properties: {},
      });
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const camera = { center: [deposit.lon, deposit.lat] as [number, number], zoom: Math.max(map?.getZoom() ?? 4, firstPointZoom) };
      if (reduce) map?.jumpTo(camera);
      else map?.flyTo({ ...camera, essential: true });
    } catch {
      setDetailError("could not load that deposit");
    }
  }

  function clearSelection() {
    setSelected(null);
    setDetailError("");
    const source = mapRef.current?.getSource("selected") as GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: [] });
  }

  return (
    <div className="app">
      <div ref={mapNode} className="map" />
      <header className="bar">
        <h1 className="brand">
          OzExplore
          <span>mines and mineral occurrences</span>
        </h1>
        <div className="search">
          <label htmlFor="q">name</label>
          <input
            id="q"
            value={query}
            placeholder="search by site name"
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
          />
          {searchError ? (
            <div className="results">
              <p>{searchError}</p>
            </div>
          ) : null}
          {results && !selected ? (
            <div className="results" role="listbox" aria-label="search results">
              {results.length === 0 ? <p>no name match</p> : null}
              {results.map((hit) => (
                <button key={hit.id} type="button" role="option" onClick={() => void openDeposit(hit.id)}>
                  {hit.name}
                  <small>
                    {hit.state}
                    {hit.commodities.length ? ` · ${hit.commodities.join(" ")}` : ""}
                  </small>
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <div className="filters">
          <div>
            <p id="commodity-label">commodity</p>
            <div className="commodities" role="group" aria-labelledby="commodity-label">
              {COMMODITIES.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  aria-pressed={commodity === item.value}
                  onClick={() => setCommodity(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div className="state">
            <label htmlFor="state">state</label>
            <select id="state" value={stateCode} onChange={(event) => setStateCode(event.target.value)}>
              {STATES.map(([value, label]) => (
                <option key={value || "any"} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </header>
      {detailError ? (
        <aside className="detail">
          <p>{detailError}</p>
        </aside>
      ) : null}
      {selected ? (
        <aside className="detail">
          <button className="close" type="button" aria-label="close" onClick={clearSelection}>
            ×
          </button>
          <h2>{selected.name}</h2>
          <dl>
            <dt>state</dt>
            <dd>{selected.state}</dd>
            <dt>commodities</dt>
            <dd>{selected.commodities.join(", ") || "none recorded"}</dd>
            <dt>status</dt>
            <dd>{selected.status || "not recorded"}</dd>
            <dt>position</dt>
            <dd>
              {selected.lat.toFixed(2)}, {selected.lon.toFixed(2)}
            </dd>
          </dl>
          {selected.id.startsWith("sample:") ? <p className="note">local sample record</p> : null}
          {selected.id.startsWith("qld-minocc:") ? (
            <p className="note">
              <a href={minoccCatalogue}>GSQ MINOCC</a> · site {selected.id.slice("qld-minocc:".length)}
            </p>
          ) : null}
        </aside>
      ) : null}
    </div>
  );
}
