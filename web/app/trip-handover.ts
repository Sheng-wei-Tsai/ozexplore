import type { FeatureCollection, Point } from "geojson";
import {
  read,
  type Observation,
  type Trip,
  type Photo,
} from "./notebook-store";
import { zipSync, strToU8, type Zippable } from "fflate";

export function sampleIds(record: Observation) {
  return [record.sample, ...Object.values(record.extraBags ?? {})].filter(
    (id) => id.trim(),
  );
}

export function observationPoints(
  records: Observation[],
  trip: string,
): FeatureCollection<Point> {
  return {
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
}

function csv(rows: string[][]) {
  return (
    rows
      .map((row) =>
        row.map((field) => '"' + field.replaceAll('"', '""') + '"').join(","),
      )
      .join("\r\n") + "\r\n"
  );
}

// The attachment widget resolves photo paths against the extracted project.
function project(withPhotos: boolean) {
  const layer = (id: string, source: string, name: string, fields = "") => `
    <maplayer type="vector" geometry="${source.endsWith(".csv") ? "No geometry" : "Point"}"><id>${id}</id><datasource>./${source}</datasource>
      <layername>${name}</layername><provider encoding="UTF-8">ogr</provider>${fields}</maplayer>`;
  const widget = `<fieldConfiguration><field name="photo_path"><editWidget type="ExternalResource"><config>
    <Option type="Map"><Option name="RelativeStorage" type="int" value="1"/>
    <Option name="DocumentViewer" type="int" value="1"/></Option>
    </config></editWidget></field></fieldConfiguration>`;
  return `<qgis version="3.34.0" projectname="OzExplore field trip">
    <layer-tree-group name="" expanded="1" checked="Qt::Checked">
      <layer-tree-layer id="observations" name="Observations" checked="Qt::Checked"/>
      ${withPhotos ? '<layer-tree-layer id="photos" name="Field photos" checked="Qt::Checked"/>' : ""}
      <layer-tree-layer id="samples" name="Samples" checked="Qt::Checked"/>
    </layer-tree-group><projectlayers>
    ${layer("samples", "samples.csv", "Samples")}
    ${layer("observations", "observations.geojson", "Observations")}
    ${withPhotos ? layer("photos", "photos.geojson", "Field photos", widget) : ""}
    </projectlayers><properties><Paths><Absolute type="bool">false</Absolute></Paths></properties></qgis>`;
}

export async function tripHandover(db: IDBDatabase, trip: Trip) {
  // All reads see the same committed snapshot. The compound-key range selects only this trip.
  const tx = db.transaction(["records", "photos", "originals"]);
  const range = IDBKeyRange.bound([trip.id], [trip.id, []]);
  const [records, photos, originals] = await Promise.all([
    read<Observation[]>(tx.objectStore("records").getAll(range)),
    read<Photo[]>(tx.objectStore("photos").getAll(range)),
    read<{ id: string; image: string }[]>(
      tx.objectStore("originals").getAll(range),
    ),
  ]);
  const byId = new Map(records.map((r) => [r.id, r]));
  const images = new Map(originals.map((o) => [o.id, o.image]));
  const files: Zippable = {};
  const features = photos.map((photo, index) => {
    const record = byId.get(photo.observationId);
    const image = images.get(photo.id);
    const header = image?.match(/^data:image\/(jpeg|png|webp);base64,/);
    if (!record || !image || !header) throw Error("Incomplete attachment");
    const photoPath = "photos/" + (index + 1) + "." + header[1];
    files[photoPath] = Uint8Array.from(
      atob(image.slice(header[0].length)),
      (c) => c.charCodeAt(0),
    );
    const label =
      photo.bag === "sample"
        ? record.sample
        : photo.bag
          ? record.extraBags?.[photo.bag]
          : null;
    return {
      type: "Feature",
      id: photo.id,
      geometry: { type: "Point", coordinates: [record.lon, record.lat] },
      properties: {
        observation_id: record.id,
        subject: photo.bag ? "sample" : "outcrop",
        bag_key: photo.bag,
        sample_id: label,
        original_name: photo.name,
        photo_path: photoPath,
      },
    };
  });
  const samples = [["observation_id", "bag_key", "sample_id"]];
  for (const r of records) {
    for (const [key, label] of Object.entries({
      sample: r.sample,
      ...r.extraBags,
    })) {
      if (label.trim()) samples.push([r.id, key, label]);
    }
  }
  files["observations.geojson"] = strToU8(
    JSON.stringify(observationPoints(records, trip.title)),
  );
  files["samples.csv"] = strToU8(csv(samples));
  files["samples.csvt"] = strToU8('"String","String","String"\n');
  files["photos.geojson"] = strToU8(
    JSON.stringify({ type: "FeatureCollection", features }),
  );
  files["trip.qgs"] = strToU8(project(photos.length > 0));
  files["README.txt"] = strToU8(`OzExplore field handover — ${trip.title}
Extract the whole ZIP and open trip.qgs in QGIS. Zoom to the Observations layer.
In Field photos, filter sample_id by the printed bag label. Open the feature form to see photo_path.
Outcrop photos have subject = outcrop. Each photo is at its observation's position.
Open samples.csv with the OGR provider alongside samples.csvt to retain leading zeros.
Keep the files together when moving the folder. All coordinates are WGS84 longitude, latitude.
${records.length} observations · ${samples.length - 1} sample bags · ${photos.length} original photos
`);
  return new Blob([new Uint8Array(zipSync(files, { level: 0 }))], {
    type: "application/zip",
  });
}
