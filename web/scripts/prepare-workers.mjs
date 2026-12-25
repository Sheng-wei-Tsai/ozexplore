import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs");
const to = join(root, "public/maplibre-gl-worker.mjs");
mkdirSync(dirname(to), { recursive: true });
copyFileSync(from, to);

await build({
  entryPoints: [join(root, "app/handover.worker.ts")],
  outfile: join(root, "public/handover-worker.js"),
  bundle: true,
  minify: true,
  platform: "browser",
  format: "iife",
});
