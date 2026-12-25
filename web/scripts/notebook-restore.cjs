const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const url = process.env.ATLAS_URL || "http://localhost:3000";
const monday = "週一踏查";

async function download(page) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Back up notebook" }).click(),
  ]);
  return JSON.parse(await readFile(await file.path(), "utf8"));
}

async function simulate() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(url + "/atlas/index.json");
    // Reproduce the original unscoped v1 database before the new app opens it.
    await page.evaluate(
      (title) =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open("oz-fieldbook", 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            db.createObjectStore("trip").add(title, "active");
            db.createObjectStore("sites", { keyPath: "id" }).add({
              id: "qld-minocc:493641",
              name: "ERNEST HENRY",
              region: "QLD",
              edition: "legacy",
              lon: 140.7,
              lat: -20.4,
            });
            const records = db.createObjectStore("observations", {
              keyPath: "id",
            });
            const fix = {
              id: "first",
              lon: 140.7,
              lat: -20.4,
              method: "device",
              accuracyMetres: 17,
              created: "2026-12-01T00:00:00Z",
              fixTime: "2026-12-01T00:00:00Z",
              sample: "007",
              extraBags: { second: "008" },
              notes: "週一筆記",
              complete: true,
            };
            records.add(fix);
            records.add({
              ...fix,
              id: "draft",
              complete: false,
              notes: "待補記錄",
            });
          };
          req.onsuccess = () => {
            req.result.close();
            resolve();
          };
          req.onerror = () => reject(req.error);
        }),
      monday,
    );
    await page.goto(url);
    await page.locator(".fieldbook > summary").click();
    await page.getByRole("heading", { name: monday }).waitFor();
    const source = await download(page);
    const record = source.data.records.find((r) => r.complete);
    assert.equal(record.sample, "007");
    assert.equal(record.extraBags.second, "008");
    assert.equal(record.accuracyMetres, 17);
    assert.equal(record.notes, "週一筆記");
    assert.equal(source.data.records.length, 2);
    assert.equal(source.data.stops.length, 1);
    const clean = await browser.newPage();
    await clean.goto(url);
    await clean.locator(".fieldbook > summary").click();
    const input = clean.getByLabel("Restore notebook backup");
    const upload = (contents) =>
      input.setInputFiles({
        name: "book.json",
        mimeType: "application/json",
        buffer: Buffer.from(contents),
      });
    for (let pass = 0; pass < 2; pass++) {
      await upload(JSON.stringify(source));
      await clean
        .getByText("Backup restored. Existing records kept.")
        .waitFor();
      assert.deepEqual((await download(clean)).data, source.data);
    }
    const damaged = structuredClone(source);
    damaged.data.records[0].notes += "!";
    await upload(JSON.stringify(damaged));
    await clean.getByText("Invalid or damaged notebook backup.").waitFor();
    assert.deepEqual((await download(clean)).data, source.data);
    console.log(
      "PASS v1 migration, clean-browser restore, repeat import, checksum rejection and original records preserved",
    );
    await page
      .getByRole("button", { name: "Download for offline use" })
      .click();
    await page.getByText("Saved on this device").waitFor({ timeout: 70000 });
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "New trip", exact: true }).click();
    await page.getByLabel("Trip name").fill("週五複查");
    await page.getByRole("button", { name: "Create trip" }).click();
    await page.getByRole("heading", { name: "週五複查" }).waitFor();
    await page.getByLabel("Search sites").fill("493641");
    await page.locator(".atlasHits button").first().click();
    await page.getByRole("button", { name: "Save selected site" }).click();
    await page.getByText("Saved sites · 1").waitFor();
    await page.getByRole("button", { name: "Record at map centre" }).click();
    await page.getByLabel("Field notes").fill("週五筆記");
    await page.getByText("Changes saved on this device.").waitFor();
    await page
      .getByRole("button", { name: "Archive trip", exact: true })
      .click();
    await page.getByRole("button", { name: "Reopen trip" }).waitFor();
    await page.reload();
    await page.locator(".fieldbook > summary").click();
    await page.getByRole("button", { name: "Reopen trip" }).waitFor();
    await page.getByText("週五筆記", { exact: true }).waitFor();
    assert(
      await page
        .getByRole("button", { name: "Record at map centre" })
        .isDisabled(),
    );
    if (process.env.OUTPUT_DIR) {
      for (const [label, width, height] of [
        ["desktop", 1280, 850],
        ["mobile", 390, 844],
      ]) {
        await page.setViewportSize({ width, height });
        if (width <= 700) await page.getByRole("navigation", {name:"Atlas navigation"}).getByRole("button", {name:"Notebook"}).click();
        await page
          .getByLabel("Current trip")
          .evaluate((el) => el.scrollIntoView({ block: "start" }));
        await page.screenshot({
          path: require("node:path").join(
            process.env.OUTPUT_DIR,
            "trips-" + label + ".png",
          ),
        });
      }
    }
    const fridayId = await page.getByLabel("Current trip").inputValue();
    await page.getByLabel("Current trip").selectOption({ label: monday });
    await page.getByRole("heading", { name: monday }).waitFor();
    assert.equal(await page.getByLabel("Field notes").inputValue(), "待補記錄");
    await page.getByText("Observations · 2").waitFor();
    await page.getByLabel("Current trip").selectOption(fridayId);
    await page.getByRole("button", { name: "Reopen trip" }).click();
    assert.equal(await page.getByLabel("Field notes").inputValue(), "週五筆記");
    const both = await download(page);
    assert.equal(both.data.trips.length, 2);
    assert.equal(both.data.stops.length, 2);
    assert.equal(new Set(both.data.stops.map((s) => s.id)).size, 1);
    assert.equal(new Set(both.data.stops.map((s) => s.tripId)).size, 2);
    await upload(JSON.stringify(both));
    await clean.getByText("Backup restored. Existing records kept.").waitFor();
    assert.equal((await download(clean)).data.records.length, 3);
    console.log(
      "PASS independent trips sharing a site, archive, offline reload, reopen and multi-trip restore",
    );
  } finally {
    await browser.close();
  }
}
simulate().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
