"use client";

import { useState } from "react";

type PackEntry = { file: string; bytes: number; built: string };
export type PackCatalogue = Record<string, PackEntry>;

async function packStatus(region: string, pack: PackEntry): Promise<string> {
  try {
    const response = await (await caches.open("oz-regions")).match(
      "/atlas/" + pack.file,
    );
    if (!response) return "Download required";
    const bytes = await response.arrayBuffer();
    if (!response.ok || bytes.byteLength !== pack.bytes) return "Damaged pack";

    // Pack filenames carry the first eight bytes of the compressed file's SHA-256.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const prefix = Array.from(digest.slice(0, 8), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return pack.file === region + "-" + prefix + ".gz" ? "Pack verified" : "Damaged pack";
  } catch {
    return "Could not verify pack on this device";
  }
}

export default function TripPackCheck({
  regions,
  catalogue,
}: {
  regions: string[];
  catalogue: PackCatalogue;
}) {
  const [results, setResults] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);

  async function check() {
    setChecking(true);
    setResults({});
    const statuses: Record<string, string> = {};
    for (const region of regions) {
      const pack = catalogue[region];
      statuses[region] = pack ? await packStatus(region, pack) : "Catalogue unavailable";
    }
    setResults(statuses);
    setChecking(false);
  }

  return (
    <section>
      <button disabled={checking} onClick={check}>
        {checking ? "Checking…" : "Check trip packs"}
      </button>
      <div role="status">
        {Object.entries(results).map(([region, status]) => {
          const pack = catalogue[region];
          return (
            <p key={region}>
              <strong>{region} · {status}</strong>
              {pack && (
                <small>
                  {region === "QLD" ? "Mineral sites and permit outlines" : "Mineral sites only"}
                  {" · Built "}{pack.built}{" · "}{(pack.bytes / 1e6).toFixed(2)} MB
                </small>
              )}
            </p>
          );
        })}
        {Object.keys(results).length > 0 && (
          <small>
            Detailed roads and geological maps are unavailable in these packs.
          </small>
        )}
      </div>
    </section>
  );
}
