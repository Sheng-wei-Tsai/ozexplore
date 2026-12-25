const assert = require("node:assert/strict");
const { readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

const workerPath = path.join(__dirname, "..", "public", "atlas-sw.js");

async function cacheState(page) {
  return page.evaluate(async () => {
    const names = await caches.keys();
    const regions = names.includes("oz-regions")
      ? await caches.open("oz-regions")
      : null;
    const manifest = await (await fetch("/atlas/index.json")).json();
    const pack = "/atlas/" + manifest.QLD.file;
    return {
      names: names.sort(),
      shells: names.filter((name) => name.startsWith("oz-shell-")).sort(),
      hasRegions: names.includes("oz-regions"),
      packSaved: !!(regions && (await regions.match(pack))),
    };
  });
}

async function openNotebook(page) {
  const book = page.locator(".fieldbook");
  if (!(await book.evaluate((el) => el.open)))
    await page.locator(".fieldbook > summary").click();
}

async function notebookTitle(page) {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open("oz-fieldbook");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(["trips", "trip"]);
          const current = tx.objectStore("trip").get("current");
          current.onsuccess = () => {
            const trip = tx.objectStore("trips").get(current.result);
            trip.onsuccess = () => {
              db.close();
              resolve(trip.result && trip.result.title);
            };
          };
        };
      }),
  );
}

async function simulate() {
  const url = process.env.ATLAS_URL || "http://localhost:3000";
  const originalWorker = await readFile(workerPath, "utf8");
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(url);
    await page.getByText("Download for offline use").click();
    await page.getByText("Saved on this device").waitFor({ timeout: 70000 });
    await openNotebook(page);
    await page.getByLabel("Trip name").fill("Cache cleanup trip");
    await page.getByText("Create trip").click();
    await page.getByRole("heading", { name: "Cache cleanup trip" }).waitFor();
    await page.evaluate(async () => {
      const stale = await caches.open("oz-shell-stale");
      await stale.put("/stale-shell", new Response("old shell"));
    });
    const before = await cacheState(page);
    assert(
      before.shells.some((name) => name !== "oz-shell-stale"),
      "current shell cache missing before update",
    );
    assert(before.shells.includes("oz-shell-stale"));
    assert.equal(before.hasRegions, true);
    assert.equal(before.packSaved, true);
    assert.equal(await notebookTitle(page), "Cache cleanup trip");

    const updatedWorker = originalWorker.replace(
      /oz-shell-[0-9a-f]+/,
      "oz-shell-updatedcache01",
    );
    assert.notEqual(updatedWorker, originalWorker);
    await writeFile(workerPath, updatedWorker);
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const activated = new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(Error("service worker update timed out")),
          30000,
        );
        const watch = (worker) => {
          if (!worker) return;
          const done = () => {
            if (worker.state === "activated") {
              clearTimeout(timer);
              resolve();
            } else if (worker.state === "redundant") {
              clearTimeout(timer);
              reject(Error("updated service worker became redundant"));
            }
          };
          worker.addEventListener("statechange", done);
          done();
        };
        if (registration.installing) watch(registration.installing);
        else
          registration.addEventListener("updatefound", () =>
            watch(registration.installing),
          );
      });
      await registration.update();
      await activated;
    });

    const after = await cacheState(page);
    assert.equal(
      after.shells.includes("oz-shell-stale"),
      false,
      "old oz-shell cache survived activation: " + after.shells.join(","),
    );
    assert.equal(
      after.shells.includes("oz-shell-updatedcache01"),
      true,
      "updated shell cache missing: " + after.shells.join(","),
    );
    assert.equal(
      after.shells.length,
      1,
      "expected one current shell cache, got " + after.shells.join(","),
    );
    assert.equal(after.hasRegions, true, "oz-regions was removed");
    assert.equal(after.packSaved, true, "region pack missing after update");
    assert.equal(await notebookTitle(page), "Cache cleanup trip");

    await context.setOffline(true);
    await page.getByLabel("Search sites").fill("493641");
    await page.locator(".atlasHits button").first().click();
    await page.getByRole("heading", { name: "ERNEST HENRY" }).waitFor();
    await openNotebook(page);
    await page.getByRole("heading", { name: "Cache cleanup trip" }).waitFor();
    await page.reload();
    await page.getByText("Saved on this device").waitFor();
    await openNotebook(page);
    await page.getByRole("heading", { name: "Cache cleanup trip" }).waitFor();
    console.log(
      "PASS old shell caches removed, region packs and notebook kept, open tab works offline after update",
    );
  } finally {
    await writeFile(workerPath, originalWorker);
    await browser.close();
  }
}
simulate().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
