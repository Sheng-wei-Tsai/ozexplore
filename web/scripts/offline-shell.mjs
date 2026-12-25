import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
if (!existsSync("public/atlas/index.json")) process.exit(0);
const files = (await readdir(".next/static", { recursive: true }))
  .filter((x) => /\.(js|css|woff2)$/.test(x))
  .map((x) => "/_next/static/" + x);
const paths = [
  "/",
  "/atlas/index.json",
  "/atlas/australia.json",
  "/maplibre-gl-worker.mjs",
  "/handover-worker.js",
  ...files,
];
const version = createHash("sha256")
  .update(paths.join())
  .update(await readFile("public/handover-worker.js"))
  .update(await readFile("public/atlas/index.json"))
  .digest("hex")
  .slice(0, 16);
await writeFile(
  "public/atlas-sw.js",
  `
const key="oz-shell-${version}";
self.addEventListener("install",e=>e.waitUntil(caches.open(key).then(c=>c.addAll(${JSON.stringify(paths)})).then(()=>self.skipWaiting())));
self.addEventListener("activate",e=>e.waitUntil((async()=>{await self.clients.claim();for(const name of await caches.keys())if(name.startsWith("oz-shell-")&&name!==key)await caches.delete(name)})()));
self.addEventListener("fetch",e=>{
 if(e.request.method!=="GET"||new URL(e.request.url).origin!==self.location.origin)return;
 e.respondWith((async()=>{const c=await caches.open(key);return await c.match(e.request.mode==="navigate"&&new URL(e.request.url).pathname==="/"?"/":e.request)||fetch(e.request)})())
});
`,
);
