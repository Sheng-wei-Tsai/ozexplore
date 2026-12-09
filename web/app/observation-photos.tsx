"use client";

import { useEffect, useState } from "react";
import {
  read,
  savePhoto,
  type Photo,
  type Observation,
} from "./notebook-store";

async function prepare(file: File) {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
    throw Error("Choose a JPEG, PNG or WebP photo.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 256 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw Error();
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const original = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
    return { original, thumbnail: canvas.toDataURL("image/jpeg", 0.8) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function ObservationPhotos({
  db,
  tripId,
  record,
  editable,
}: {
  db: IDBDatabase;
  tripId: string;
  record: Observation;
  editable: boolean;
}) {
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [bag, setBag] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const labels: Record<string, string> = {
    sample: record.sample,
    ...record.extraBags,
  };
  useEffect(() => {
    let live = true;
    read<Photo[]>(
      db
        .transaction("photos")
        .objectStore("photos")
        .index("byObservation")
        .getAll([tripId, record.id]),
    )
      .then((rows) => {
        if (live) setPhotos(rows);
      })
      .catch(() => {
        if (live) setStatus("Could not read saved photos.");
      });
    return () => {
      live = false;
    };
  }, [db, tripId, record.id]);

  async function attach(file: File) {
    setBusy(true);
    setStatus("Saving photo…");
    try {
      const { original, thumbnail } = await prepare(file);
      const photo = {
        id: crypto.randomUUID(),
        tripId,
        observationId: record.id,
        bag: bag || null,
        name: file.name,
        thumbnail,
      };
      await savePhoto(db, photo, original);
      setPhotos((rows) => [...rows, photo]);
      setStatus("Photo saved on this device.");
    } catch {
      setStatus(
        "Photo could not be saved. Check image format or storage and choose the file again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function download(photo: Photo) {
    try {
      const original = await read<{ image: string }>(
        db
          .transaction("originals")
          .objectStore("originals")
          .get([tripId, photo.id]),
      );
      const link = document.createElement("a");
      link.href = original.image;
      link.download = photo.name;
      link.click();
    } catch {
      setStatus("Could not read original photo.");
    }
  }

  if (!editable && !photos.length && !status) return null;
  return (
    <details className="observationPhotos">
      <summary>Photos · {photos.length}</summary>
      {photos.map((photo) => (
        <figure key={photo.id}>
          <img src={photo.thumbnail} alt={photo.name} width={96} height={72} />
          <figcaption>
            {photo.bag
              ? "Sample " + (labels[photo.bag] || "(unlabelled)")
              : "Outcrop"}
            <button onClick={() => download(photo)}>
              Download {photo.name}
            </button>
          </figcaption>
        </figure>
      ))}
      {editable && (
        <>
          <label>
            Photo subject
            <select
              value={bag}
              disabled={busy}
              onChange={(e) => setBag(e.target.value)}
            >
              <option value="">Outcrop</option>
              {Object.entries(labels)
                .filter(([, value]) => value.trim())
                .map(([key, value]) => (
                  <option key={key} value={key}>
                    Sample {value}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Add photo (JPEG, PNG or WebP)
            <input
              disabled={busy}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void attach(file);
              }}
            />
          </label>
        </>
      )}
      <small role="status">{status}</small>
    </details>
  );
}
