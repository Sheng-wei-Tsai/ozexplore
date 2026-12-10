import type { FeatureCollection, Point } from "geojson";
import type { Observation } from "./notebook-store";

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

