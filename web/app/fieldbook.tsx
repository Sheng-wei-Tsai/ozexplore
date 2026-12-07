"use client";

import type { FeatureCollection, Point } from "geojson";
import { useEffect, useRef, useState } from "react";

import TripPackCheck, { type PackCatalogue } from "./trip-pack-check";

export type Site = {
  id: string;
  name: string;
  region: string;
  edition: string;
  lon: number;
  lat: number;
};
type Observation = {
  id: string;
  created: string;
  lon: number;
  lat: number;
  method: "map-centre" | "device";
  accuracyMetres?: number;
  fixTime?: string;
  sample: string;
  extraBags?: Record<string, string>;
  notes: string;
  complete: boolean;
};

function sampleIds(record: Observation) {
  return [record.sample, ...Object.values(record.extraBags ?? {})].filter(id => id.trim());
}

function openBook(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("oz-fieldbook", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("trip");
      request.result.createObjectStore("sites", { keyPath: "id" });
      request.result.createObjectStore("observations", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function write(
  db: IDBDatabase,
  store: string,
  change: (table: IDBObjectStore) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, "readwrite", { durability: "strict" });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    change(tx.objectStore(store));
  });
}

export default function Fieldbook({
  site,
  catalogue,
  openSite,
  centre,
}: {
  site: Site | null;
  catalogue: PackCatalogue;
  openSite: (site: Site) => void;
  centre: () => { lon: number; lat: number } | null;
}) {
  const database = useRef<IDBDatabase | null>(null);
  const revision = useRef(0);
  const [failedFields, setFailedFields] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [name, setName] = useState("");
  const [trip, setTrip] = useState("");
  const [sites, setSites] = useState<Site[]>([]);
  const regions = [...new Set(sites.map((s) => s.region))].sort();
  const [observations, setObservations] = useState<Observation[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      const db = await openBook();
      if (!live) {
        db.close();
        return;
      }
      database.current = db;
      const tx = db.transaction(["trip", "sites", "observations"]);
      const [title, stops, records] = await Promise.all([
        read(tx.objectStore("trip").get("active")),
        read(tx.objectStore("sites").getAll()),
        read(tx.objectStore("observations").getAll()),
      ]);
      if (live) {
        setTrip(title ?? "");
        setSites(stops);
        setObservations(records);
        setReady(true);
      }
    })().catch(() => {
      if (live) setStatus("Device storage unavailable.");
    });
    return () => {
      live = false;
      database.current?.close();
      database.current = null;
    };
  }, []);

  async function action(work: (db: IDBDatabase) => Promise<void>) {
    if (!database.current || busy) return;
    setBusy(true);
    try {
      await work(database.current);
    } catch {
      setStatus("Could not save on this device. Check storage and retry.");
    } finally {
      setBusy(false);
    }
  }
  function recordPosition(method: Observation["method"]) {
    void action(async (db) => {
      let point;
      let fix: Pick<Observation, "accuracyMetres" | "fixTime"> = {};
      if (method === "device") {
        setStatus("Getting device location…");
        try {
          const position = await new Promise<GeolocationPosition>((resolve, reject) =>
            navigator.geolocation.getCurrentPosition(resolve, reject, {
              enableHighAccuracy: true, maximumAge: 0, timeout: 15000,
            }),
          );
          point = { lon: position.coords.longitude, lat: position.coords.latitude };
          fix = { accuracyMetres: position.coords.accuracy, fixTime: new Date(position.timestamp).toISOString() };
        } catch {
          setStatus("Device location unavailable. Retry or record at map centre.");
          return;
        }
      } else {
        point = centre();
        if (!point) {
          setStatus("Open a region map to choose a point.");
          return;
        }
      }
      const obs: Observation = {
        id: crypto.randomUUID(), created: new Date().toISOString(),
        ...point, ...fix, method, sample: "", notes: "", complete: false,
      };
      await write(db, "observations", (t) => t.add(obs));
      setObservations((rows) => [...rows, obs]);
      setStatus("Draft saved on this device.");
    });
  }

  async function exportObservations() {
    const db = database.current;
    if (!db) return;
    try {
      // Reading from IndexedDB here waits for earlier edits to commit.
      const records = await read<Observation[]>(
        db.transaction("observations").objectStore("observations").getAll(),
      );
      const collection: FeatureCollection<Point> = {
        type: "FeatureCollection",
        features: records.map((record) => ({
          type: "Feature",
          id: record.id,
          geometry: { type: "Point", coordinates: [record.lon, record.lat] },
          properties: {
            trip,
            created: record.created,
            method: record.method,
            accuracyMetres: record.accuracyMetres,
            fixTime: record.fixTime,
            status: record.complete ? "recorded" : "draft",
            sample: record.sample,
            samples: sampleIds(record),
            notes: record.notes,
          },
        })),
      };
      const blob = new Blob([JSON.stringify(collection)], { type: "application/geo+json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "ozexplore-observations-" + new Date().toISOString().slice(0, 10) + ".geojson";
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
        // Let the browser take ownership of the download before releasing the blob.
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
      setStatus("GeoJSON download started.");
    } catch {
      setStatus("Could not export saved observations. Please retry.");
    }
  }

  function update(
    record: Observation,
    fields: Partial<Pick<Observation, "notes" | "sample" | "complete" | "extraBags">>,
  ) {
    const db = database.current;
    if (!db) return;
    const current = ++revision.current;
    // Each extra bag has its own key so edits to different bags merge across tabs.
    const merge = (saved: Observation): Observation => fields.extraBags
      ? { ...saved, ...fields, extraBags: { ...saved.extraBags, ...fields.extraBags } }
      : { ...saved, ...fields };
    const changed = fields.extraBags ? Object.keys(fields.extraBags) : Object.keys(fields);
    const keys = changed.map((key) => record.id + "/" + key);
    setObservations((rows) =>
      rows.map((r) => (r.id === record.id ? merge(r) : r)),
    );
    setStatus("Saving changes…");
    // Merge only the edited fields within the transaction, including edits from other tabs.
    write(db, "observations", (table) => {
      const lookup = table.get(record.id);
      lookup.onsuccess = () => {
        if (!lookup.result || lookup.result.complete) {
          table.transaction.abort();
          return;
        }
        table.put(merge(lookup.result));
      };
    })
      .then(() => {
        setFailedFields((failed) =>
          failed.filter((key) => !keys.includes(key)),
        );
        if (current === revision.current)
          setStatus("Changes saved on this device.");
      })
      .catch(() => {
        // Keep text available to copy even when a storage write fails.
        setFailedFields((failed) => [
          ...failed.filter((key) => !keys.includes(key)),
          ...keys,
        ]);
        if (fields.complete)
          setObservations((rows) =>
            rows.map((r) =>
              r.id === record.id ? { ...r, complete: false } : r,
            ),
          );
      });
  }
  return (
    <details className="fieldbook">
      <summary>Field notebook</summary>
      {ready &&
        (!trip ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const title = name.trim();
              if (title)
                void action(async (db) => {
                  await write(db, "trip", (t) => t.add(title, "active"));
                  setTrip(title);
                });
            }}
          >
            <label>
              Trip name
              <input
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button disabled={busy || !name.trim()}>Create trip</button>
          </form>
        ) : (
          <>
            <h2>{trip}</h2>
            <h3>Saved sites · {sites.length}</h3>
            <ul>
              {sites.map((s) => (
                <li key={s.id}>
                  <button onClick={() => openSite(s)}>{s.name}</button>{" "}
                  <small>
                    {s.region} · {s.id}
                  </small>
                </li>
              ))}
            </ul>
            {regions.length > 0 && (
              <TripPackCheck
                key={JSON.stringify(
                  regions.map((r) => [r, catalogue[r]?.file]),
                )}
                regions={regions}
                catalogue={catalogue}
              />
            )}
            {site && (
              <button
                disabled={busy || sites.some((s) => s.id === site.id)}
                onClick={() =>
                  void action(async (db) => {
                    await write(db, "sites", (t) => t.put(site));
                    setSites((rows) => [
                      ...rows.filter((s) => s.id !== site.id),
                      site,
                    ]);
                  })
                }
              >
                {sites.some((s) => s.id === site.id)
                  ? "Site saved"
                  : "Save selected site"}
              </button>
            )}
            <h3>Observations · {observations.length}</h3>
            <button disabled={busy} onClick={() => recordPosition("device")}>
              Record at device location
            </button>
            <button disabled={busy} onClick={() => recordPosition("map-centre")}>
              Record at map centre
            </button>
            <button
              disabled={!observations.length || busy || failedFields.length > 0}
              onClick={exportObservations}
            >
              Export observations (.geojson)
            </button>
            {observations
              .slice()
              .sort((a, b) => b.created.localeCompare(a.created))
              .map((r) => (
                <article key={r.id}>
                  <h4>
                    {r.complete ? "Recorded observation" : "Draft observation"}
                  </h4>
                  <small>
                    {r.created} · {r.method === "device" ? "Device location" : "Map centre"} · WGS84
                    {r.method === "device" && <> · Accuracy {r.accuracyMetres} m · Fix {r.fixTime}</>}
                    <br />
                    {r.lat.toFixed(5)}, {r.lon.toFixed(5)}
                  </small>
                  {r.complete ? (
                    <p>
                      {sampleIds(r).join(", ")}
                      <br />
                      {r.notes}
                    </p>
                  ) : (
                    <>
                      <label>
                        Sample ID
                        <input
                          value={r.sample}
                          onChange={(e) =>
                            update(r, { sample: e.target.value })
                          }
                        />
                      </label>
                      {Object.entries(r.extraBags ?? {}).map(([key, value], index) => (
                        <label key={key}>
                          Sample bag {index + 2}
                          <input
                            value={value}
                            onChange={(e) => update(r, { extraBags: { [key]: e.target.value } })}
                          />
                        </label>
                      ))}
                      <button onClick={() => update(r, { extraBags: { [crypto.randomUUID()]: "" } })}>
                        Add sample bag
                      </button>
                      <label>
                        Field notes
                        <textarea
                          value={r.notes}
                          onChange={(e) => update(r, { notes: e.target.value })}
                        />
                      </label>
                      <button
                        disabled={(!sampleIds(r).length && !r.notes.trim()) || failedFields.some(key => key.startsWith(r.id + "/"))}
                        onClick={() =>
                          update(r, { complete: true })
                        }
                      >
                        Finish observation
                      </button>
                    </>
                  )}
                </article>
              ))}
          </>
        ))}
      <small role="status">
        {failedFields.length
          ? "Changes could not be saved. Copy your text before closing or retry."
          : status}
      </small>
    </details>
  );
}
