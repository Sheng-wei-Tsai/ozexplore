export type Site = {
  id: string;
  name: string;
  region: string;
  edition: string;
  lon: number;
  lat: number;
};
export type Observation = {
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

export function read<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function write(
  db: IDBDatabase,
  store: string,
  tripId: string,
  change: (table: IDBObjectStore) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction([store, "trips"], "readwrite", {
      durability: "strict",
    });
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    const trip = tx.objectStore("trips").get(tripId);
    trip.onsuccess = () => {
      if (!trip.result || trip.result.archived) tx.abort();
      else change(tx.objectStore(store));
    };
  });
}

export type Trip = { id: string; title: string; archived: boolean };
type Stop = Site & { tripId: string };
type RecordRow = Observation & { tripId: string };
type Notebook = {
  trips: Trip[];
  stops: Stop[];
  records: RecordRow[];
  current: string;
};
const stores = ["trips", "stops", "records", "trip"];

export function openBook(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("oz-fieldbook", 2);
    req.onupgradeneeded = (event) => {
      const db = req.result;
      const tx = req.transaction!;
      if (!event.oldVersion) db.createObjectStore("trip");
      const trips = db.createObjectStore("trips", { keyPath: "id" });
      for (const name of ["stops", "records"]) {
        db.createObjectStore(name, { keyPath: ["tripId", "id"] }).createIndex(
          "byTrip",
          "tripId",
        );
      }
      if (event.oldVersion !== 1) return;
      const settings = tx.objectStore("trip");
      const legacy = settings.get("active");
      legacy.onsuccess = () => {
        if (!legacy.result) return;
        const id = crypto.randomUUID();
        trips.add({ id, title: legacy.result, archived: false });
        settings.put(id, "current");
        for (const [from, to] of [
          ["sites", "stops"],
          ["observations", "records"],
        ]) {
          const cursor = tx.objectStore(from).openCursor();
          cursor.onsuccess = () => {
            if (!cursor.result) return;
            tx.objectStore(to).add({ ...cursor.result.value, tripId: id });
            cursor.result.continue();
          };
        }
      };
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () =>
      reject(Error("Close older notebook tabs and reload."));
  });
}

export function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

async function digest(data: Notebook) {
  const bytes = new TextEncoder().encode(JSON.stringify(data));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

export async function backup(db: IDBDatabase) {
  const tx = db.transaction(stores);
  const [trips, stops, records, current] = await Promise.all([
    read<Trip[]>(tx.objectStore("trips").getAll()),
    read<Stop[]>(tx.objectStore("stops").getAll()),
    read<RecordRow[]>(tx.objectStore("records").getAll()),
    read<string>(tx.objectStore("trip").get("current")),
  ]);
  const data = { trips, stops, records, current };
  return JSON.stringify({
    format: "ozexplore-notebook",
    version: 1,
    data,
    sha256: await digest(data),
  });
}

function validNotebook(data: Notebook) {
  if (
    !data ||
    !Array.isArray(data.trips) ||
    !Array.isArray(data.stops) ||
    !Array.isArray(data.records)
  )
    return false;
  const ids = new Set(data.trips.map((t) => t.id));
  const text = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  const position = (r: Stop | RecordRow) =>
    text(r.id) &&
    ids.has(r.tripId) &&
    Number.isFinite(r.lon) &&
    Math.abs(r.lon) <= 180 &&
    Number.isFinite(r.lat) &&
    Math.abs(r.lat) <= 90;
  const unique = (rows: (Stop | RecordRow)[]) =>
    new Set(rows.map((r) => JSON.stringify([r.tripId, r.id]))).size ===
    rows.length;
  return (
    ids.has(data.current) &&
    ids.size === data.trips.length &&
    data.trips.every(
      (t) => text(t.id) && text(t.title) && typeof t.archived === "boolean",
    ) &&
    unique(data.stops) &&
    data.stops.every(
      (s) =>
        position(s) &&
        text(s.name) &&
        text(s.edition) &&
        ["QLD", "WA", "VIC", "TAS", "NSW"].includes(s.region),
    ) &&
    unique(data.records) &&
    data.records.every(
      (r) =>
        position(r) &&
        text(r.created) &&
        Number.isFinite(Date.parse(r.created)) &&
        (r.method === "map-centre" ||
          (r.method === "device" &&
            Number.isFinite(r.accuracyMetres) &&
            r.accuracyMetres! >= 0 &&
            Number.isFinite(Date.parse(r.fixTime!)))) &&
        typeof r.notes === "string" &&
        typeof r.sample === "string" &&
        typeof r.complete === "boolean" &&
        (r.extraBags === undefined ||
          (r.extraBags !== null &&
            typeof r.extraBags === "object" &&
            !Array.isArray(r.extraBags) &&
            Object.values(r.extraBags).every((v) => typeof v === "string"))),
    )
  );
}

export async function restore(db: IDBDatabase, file: File) {
  const payload = JSON.parse(await file.text());
  const data: Notebook = payload.data;
  if (
    payload.format !== "ozexplore-notebook" ||
    payload.version !== 1 ||
    !validNotebook(data) ||
    payload.sha256 !== (await digest(data))
  ) {
    throw Error("Invalid or damaged notebook backup.");
  }
  // Existing records win. Each existence check and insert shares one transaction.
  const tx = db.transaction(stores, "readwrite");
  const done = finished(tx);
  for (const [name, rows] of [
    ["trips", data.trips],
    ["stops", data.stops],
    ["records", data.records],
  ] as const) {
    const table = tx.objectStore(name);
    for (const row of rows) {
      const key = "tripId" in row ? [row.tripId, row.id] : row.id;
      const check = table.getKey(key);
      check.onsuccess = () => {
        if (check.result === undefined) table.add(row);
      };
    }
  }
  const settings = tx.objectStore("trip");
  const current = settings.get("current");
  current.onsuccess = () => {
    if (!current.result) settings.put(data.current, "current");
  };
  await done;
}
