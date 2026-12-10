"use client";

import { ObservationPhotos } from "./observation-photos";
import { sampleIds, observationPoints } from "./observation-points";
import { exportTrip } from "./export-trip";
import { useEffect, useRef, useState } from "react";

import TripPackCheck, { type PackCatalogue } from "./trip-pack-check";

import {
  backup,
  restore,
  openBook,
  finished,
  read,
  write,
  type Site,
  type Observation,
  type Trip,
} from "./notebook-store";
export type { Site } from "./notebook-store";

type BookProps = {
  site: Site | null;
  catalogue: PackCatalogue;
  openSite: (site: Site) => void;
  centre: () => { lon: number; lat: number } | null;
};

export default function Fieldbook(props: BookProps) {
  const [db, setDb] = useState<IDBDatabase | null>(null);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [current, setCurrent] = useState("");
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  async function refresh(database: IDBDatabase) {
    const tx = database.transaction(["trips", "trip"]);
    const [rows, active] = await Promise.all([
      read<Trip[]>(tx.objectStore("trips").getAll()),
      read<string>(tx.objectStore("trip").get("current")),
    ]);
    setTrips(rows);
    setCurrent(active || "");
  }
  useEffect(() => {
    let live = true;
    let connection: IDBDatabase | undefined;
    openBook()
      .then(async (opened) => {
        if (!live) {
          opened.close();
          return;
        }
        connection = opened;
        await refresh(opened);
        if (live) setDb(opened);
      })
      .catch((error) => {
        if (live) setStatus(error.message || "Device storage unavailable.");
      });
    return () => {
      live = false;
      connection?.close();
    };
  }, []);

  async function run(work: (database: IDBDatabase) => Promise<void>) {
    if (!db || busy) return;
    setBusy(true);
    setStatus("");
    try {
      await work(db);
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "Notebook operation failed.",
      );
    } finally {
      setBusy(false);
    }
  }

  const active = trips.find((t) => t.id === current);
  return (
    <details className="fieldbook">
      <summary>Field notebook</summary>
      {db && (
        <>
          {active && (
            <>
              <label>
                Current trip
                <select
                  value={current}
                  disabled={busy}
                  onChange={(e) => {
                    const id = e.target.value;
                    void run(async (database) => {
                      const tx = database.transaction("trip", "readwrite");
                      tx.objectStore("trip").put(id, "current");
                      await finished(tx);
                      setCurrent(id);
                      setCreating(false);
                    });
                  }}
                >
                  {trips.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                      {t.archived ? " (archived)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <button disabled={busy} onClick={() => setCreating(!creating)}>
                {creating ? "Cancel new trip" : "New trip"}
              </button>
              <button
                disabled={busy}
                onClick={() =>
                  void run(async (database) => {
                    const tx = database.transaction("trips", "readwrite");
                    tx.objectStore("trips").put({
                      ...active,
                      archived: !active.archived,
                    });
                    await finished(tx);
                    await refresh(database);
                  })
                }
              >
                {active.archived ? "Reopen trip" : "Archive trip"}
              </button>
            </>
          )}
          {(!active || creating) && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!name.trim()) return;
                void run(async (database) => {
                  const id = crypto.randomUUID();
                  const tx = database.transaction(
                    ["trips", "trip"],
                    "readwrite",
                  );
                  tx.objectStore("trips").add({
                    id,
                    title: name.trim(),
                    archived: false,
                  });
                  tx.objectStore("trip").put(id, "current");
                  await finished(tx);
                  await refresh(database);
                  setName("");
                  setCreating(false);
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
          )}
          {active && (
            <TripNotebook
              key={active.id + revision}
              {...props}
              database={db}
              active={active}
            />
          )}
          {active && (
            <button
              disabled={busy}
              onClick={() =>
                void run(async (database) => {
                  const contents = await backup(database);
                  const url = URL.createObjectURL(
                    new Blob([contents], { type: "application/json" }),
                  );
                  const link = document.createElement("a");
                  link.href = url;
                  link.download = "ozexplore-notebook.json";
                  document.body.appendChild(link);
                  link.click();
                  link.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 60000);
                })
              }
            >
              Back up notebook
            </button>
          )}
          <label>
            Restore notebook backup
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file)
                  void run(async (database) => {
                    await restore(database, file);
                    await refresh(database);
                    setRevision((v) => v + 1);
                    setStatus("Backup restored. Existing records kept.");
                  });
              }}
            />
          </label>
        </>
      )}
      <small role="status">{status}</small>
    </details>
  );
}

function TripNotebook({
  site,
  catalogue,
  openSite,
  centre,
  database,
  active,
}: BookProps & { database: IDBDatabase; active: Trip }) {
  const trip = active.title;
  const revision = useRef(0);
  const [failedFields, setFailedFields] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const [sites, setSites] = useState<Site[]>([]);
  const regions = [...new Set(sites.map((s) => s.region))].sort();
  const [observations, setObservations] = useState<Observation[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    const tx = database.transaction(["stops", "records"]);
    Promise.all([
      read<Site[]>(tx.objectStore("stops").index("byTrip").getAll(active.id)),
      read<Observation[]>(
        tx.objectStore("records").index("byTrip").getAll(active.id),
      ),
    ])
      .then(([stops, records]) => {
        if (live) {
          setSites(stops);
          setObservations(records);
          setReady(true);
        }
      })
      .catch(() => {
        if (live) setStatus("Device storage unavailable.");
      });
    return () => {
      live = false;
    };
  }, [database, active.id]);

  async function action(work: (db: IDBDatabase) => Promise<void>) {
    if (busy || active.archived) return;
    setBusy(true);
    try {
      await work(database);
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
          const position = await new Promise<GeolocationPosition>(
            (resolve, reject) =>
              navigator.geolocation.getCurrentPosition(resolve, reject, {
                enableHighAccuracy: true,
                maximumAge: 0,
                timeout: 15000,
              }),
          );
          point = {
            lon: position.coords.longitude,
            lat: position.coords.latitude,
          };
          fix = {
            accuracyMetres: position.coords.accuracy,
            fixTime: new Date(position.timestamp).toISOString(),
          };
        } catch {
          setStatus(
            "Device location unavailable. Retry or record at map centre.",
          );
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
        id: crypto.randomUUID(),
        created: new Date().toISOString(),
        ...point,
        ...fix,
        method,
        sample: "",
        notes: "",
        complete: false,
      };
      await write(db, "records", active.id, (t) =>
        t.add({ ...obs, tripId: active.id }),
      );
      setObservations((rows) => [...rows, obs]);
      setStatus("Draft saved on this device.");
    });
  }

  async function exportObservations() {
    const db = database;
    try {
      // Reading from IndexedDB here waits for earlier edits to commit.
      const records = await read<Observation[]>(
        db
          .transaction("records")
          .objectStore("records")
          .index("byTrip")
          .getAll(active.id),
      );
      const collection = observationPoints(records,trip);
      const blob = new Blob([JSON.stringify(collection)], {
        type: "application/geo+json",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download =
        "ozexplore-observations-" +
        new Date().toISOString().slice(0, 10) +
        ".geojson";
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
    fields: Partial<
      Pick<Observation, "notes" | "sample" | "complete" | "extraBags">
    >,
  ) {
    const db = database;
    if (active.archived) return;
    const current = ++revision.current;
    // Each extra bag has its own key so edits to different bags merge across tabs.
    const merge = (saved: Observation): Observation =>
      fields.extraBags
        ? {
            ...saved,
            ...fields,
            extraBags: { ...saved.extraBags, ...fields.extraBags },
          }
        : { ...saved, ...fields };
    const changed = fields.extraBags
      ? Object.keys(fields.extraBags)
      : Object.keys(fields);
    const keys = changed.map((key) => record.id + "/" + key);
    setObservations((rows) =>
      rows.map((r) => (r.id === record.id ? merge(r) : r)),
    );
    setStatus("Saving changes…");
    // Merge only the edited fields within the transaction, including edits from other tabs.
    write(db, "records", active.id, (table) => {
      const lookup = table.get([active.id, record.id]);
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
    <>
      {ready && (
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
              key={JSON.stringify(regions.map((r) => [r, catalogue[r]?.file]))}
              regions={regions}
              catalogue={catalogue}
            />
          )}
          {site && (
            <button
              disabled={
                active.archived || busy || sites.some((s) => s.id === site.id)
              }
              onClick={() =>
                void action(async (db) => {
                  await write(db, "stops", active.id, (t) =>
                    t.put({ ...site, tripId: active.id }),
                  );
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
          <button
            disabled={active.archived || busy}
            className="recordAction"
            onClick={() => recordPosition("device")}
          >
            Record at device location
          </button>
          <button
            disabled={active.archived || busy}
            className="recordAction"
            onClick={() => recordPosition("map-centre")}
          >
            Record at map centre
          </button>
          <button
            disabled={!observations.length || busy || failedFields.length > 0}
            onClick={exportObservations}
          >
            Export observations (.geojson)
          </button>
          <button disabled={busy || !observations.length || failedFields.length > 0} onClick={async () => {
            setBusy(true);
            try {
              const blob = await exportTrip(active);
              const url = URL.createObjectURL(blob);
              const link = document.createElement("a");
              link.href = url;
              link.download = "ozexplore-trip-" + active.id + ".zip";
              document.body.appendChild(link);
              link.click();
              link.remove();
              setTimeout(() => URL.revokeObjectURL(url),60000);
              setStatus("Trip ZIP download started.");
            } catch { setStatus("Could not export this trip. Check storage and retry."); }
            finally { setBusy(false); }
          }}>Export trip for QGIS (.zip)</button>
          {observations
            .slice()
            .sort((a, b) => b.created.localeCompare(a.created))
            .map((r) => (
              <article key={r.id}>
                <h4>
                  {r.complete ? "Recorded observation" : "Draft observation"}
                </h4>
                <small>
                  {r.created} ·{" "}
                  {r.method === "device" ? "Device location" : "Map centre"} ·
                  WGS84
                  {r.method === "device" && (
                    <>
                      {" "}
                      · Accuracy {r.accuracyMetres} m · Fix {r.fixTime}
                    </>
                  )}
                  <br />
                  {r.lat.toFixed(5)}, {r.lon.toFixed(5)}
                </small>
                {r.complete || active.archived ? (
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
                        onChange={(e) => update(r, { sample: e.target.value })}
                      />
                    </label>
                    {Object.entries(r.extraBags ?? {}).map(
                      ([key, value], index) => (
                        <label key={key}>
                          Sample bag {index + 2}
                          <input
                            value={value}
                            onChange={(e) =>
                              update(r, {
                                extraBags: { [key]: e.target.value },
                              })
                            }
                          />
                        </label>
                      ),
                    )}
                    <button
                      onClick={() =>
                        update(r, { extraBags: { [crypto.randomUUID()]: "" } })
                      }
                    >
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
                      disabled={
                        (!sampleIds(r).length && !r.notes.trim()) ||
                        failedFields.some((key) => key.startsWith(r.id + "/"))
                      }
                      onClick={() => update(r, { complete: true })}
                    >
                      Finish observation
                    </button>
                  </>
                )}
                <ObservationPhotos db={database} tripId={active.id} record={r} editable={!active.archived && !r.complete}/>
              </article>
            ))}
        </>
      )}
      <small role="status">
        {failedFields.length
          ? "Changes could not be saved. Copy your text before closing or retry."
          : status}
      </small>
    </>
  );
}
