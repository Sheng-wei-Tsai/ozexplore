const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

async function downloadObservations(page, outputPath) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name: "Export observations (.geojson)", exact: true }).click(),
  ]);
  assert(download.suggestedFilename().endsWith(".geojson"));
  if (outputPath) await download.saveAs(outputPath);
  const collection = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(collection.type, "FeatureCollection");
  return collection.features;
}

async function simulate() {
  const upstream = new URL(process.env.ATLAS_URL || "http://localhost:3000");
  // Shut the origin itself down so the service worker cannot reach a live server.
  const relay = http.createServer((req, res) => {
    const out = http.get(new URL(req.url, upstream), (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    out.on("error", () => res.destroy());
  });
  relay.listen(0, "127.0.0.1");
  await once(relay, "listening");
  const url = "http://127.0.0.1:" + relay.address().port;
  const profile = await mkdtemp(path.join(tmpdir(), "oz-trip-"));
  const launch = (offline) =>
    chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(),
      offline,
      viewport: { width: 1280, height: 850 },
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    });
  // Playwright can leave navigator.onLine true after a persistent-context
  // restart when Chromium does not match the driver revision. Re-apply offline
  // after navigation so the existing offline assertions still measure the page.
  const applyOffline = async (ctx) => {
    await ctx.setOffline(false);
    await ctx.setOffline(true);
  };
  let context;
  const trip = "Cloncurry · simulated traverse";
  const ids = ["493641", "512728", "578591"];
  const notes = "SIMULATION · quartz vein by the temporary peg.";
  try {
    context = await launch(false);
    let page = context.pages()[0];
    await page.goto(url);
    await page.getByText("Download for offline use").click();
    await page.getByText("Saved on this device").waitFor({ timeout: 70000 });
    await page.locator(".fieldbook > summary").click();
    await page.getByLabel("Trip name").fill(trip);
    await page.getByText("Create trip").click();
    const exportButton = page.getByRole("button", { name: "Export observations (.geojson)", exact: true });
    await exportButton.waitFor({ timeout: 5000 });
    assert(await exportButton.isDisabled());
    // Bookmark a WA site online, but download only the QLD pack.
    const waId = "S0000001";
    await page.getByLabel("Region", { exact: true }).selectOption("WA");
    await page.getByLabel("Search sites").fill(waId);
    await page.locator(".atlasHits button").first().click();
    await page.getByText("Save selected site").click();
    await page.getByText("Saved sites · 1").waitFor();
    await page.getByLabel("Region", { exact: true }).selectOption("QLD");
    await page.getByText("Saved on this device").waitFor();
    for (const id of ids) {
      await page.getByLabel("Search sites").fill(id);
      await page.locator(".atlasHits button").first().click();
      await page.getByText("Save selected site").click();
      await page.getByText("Site saved", { exact: true }).waitFor();
      assert(await page.getByText("Site saved", { exact: true }).isDisabled());
    }
    await page.getByText("Saved sites · 4").waitFor();
    console.log("PASS named trip and four unique site snapshots in two states");
    const stopped = once(relay, "close");
    relay.close();
    relay.closeAllConnections();
    await stopped;
    await context.setOffline(true);
    const map = page.locator(".maplibregl-canvas");
    const box = await map.boundingBox();
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 110, y + 42, { steps: 12 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Record at map centre", exact: true }).click();
    const coordText = await page
      .locator(".fieldbook article > small")
      .innerText();
    const [lat, lon] = coordText.split("\n").at(-1).split(",").map(Number);
    assert(Number.isFinite(lat) && Number.isFinite(lon));
    assert(Math.abs(lon - 140.704707837) > 0.0001);
    await page.getByLabel("Sample ID").fill("007");
    const [singleBag] = await downloadObservations(page);
    assert.deepEqual(singleBag.properties.samples, ["007"]);
    await page.getByText("Add sample bag").click();
    await page.getByLabel("Sample bag 2").fill("008");
    await page.getByLabel("Field notes").fill(notes);
    await page.getByText("Changes saved on this device.").waitFor();
    console.log(
      "PASS separate map position and committed offline draft",
      coordText,
    );
    const cdp = await context.browser().newBrowserCDPSession();
    const { processInfo } = await cdp.send("SystemInfo.getProcessInfo");
    const pid = processInfo.find((p) => p.type === "browser").id;
    const disconnected = new Promise((resolve) =>
      context.browser().once("disconnected", resolve),
    );
    process.kill(pid, "SIGKILL");
    await disconnected;

    context = await launch(true);
    page = context.pages()[0];
    await page.goto(url);
    await applyOffline(context);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    assert.equal(
      await page.evaluate(async () => {
        try {
          await fetch("/offline-probe-" + crypto.randomUUID());
          return true;
        } catch {
          return false;
        }
      }),
      false,
    );
    await page.getByText("Saved on this device").waitFor();
    await page.getByLabel("Search sites").fill(ids[2]);
    await page.locator(".atlasHits button").first().click();
    await page.getByRole("heading", { name: "FC4 PROSPECT" }).waitFor();
    await page.locator(".fieldbook > summary").click();
    await page.getByRole("heading", { name: trip }).waitFor();
    assert.deepEqual(
      (await page.locator(".fieldbook li").allTextContents())
        .map((s) => s.split(":").at(-1))
        .sort(),
      [...ids, waId].sort(),
    );
    assert.equal(await page.getByLabel("Sample ID").inputValue(), "007");
    assert.equal(await page.getByLabel("Sample bag 2").inputValue(), "008");
    assert.equal(await page.getByLabel("Field notes").inputValue(), notes);
    assert.equal(
      await page.locator(".fieldbook article > small").innerText(),
      coordText,
    );
    if (process.env.OUTPUT_DIR) {
      for (const [label, width, height] of [["desktop", 1280, 850], ["mobile", 390, 844]]) {
        await page.setViewportSize({ width, height });
        if (width <= 700) await page.getByRole("navigation", {name:"Atlas navigation"}).getByRole("button", {name:"Notebook"}).click();
        await page.getByLabel("Sample bag 2").evaluate(input => input.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(process.env.OUTPUT_DIR, "bags-" + label + ".png") });
      }
      await page.setViewportSize({ width: 1280, height: 850 });
    }
    const drafts = await downloadObservations(page);
    assert.equal(drafts.length, 1);
    const [draft] = drafts;
    assert.equal(draft.type, "Feature");
    assert.equal(draft.geometry.type, "Point");
    assert.equal(typeof draft.id, "string");
    assert(draft.id.length > 0);
    assert.deepEqual(draft.geometry.coordinates.map(n => Number(n.toFixed(5))), [lon, lat]);
    assert.deepEqual(draft.properties, {
      trip, created: coordText.split(" · ")[0], method: "map-centre",
      status: "draft", sample: "007", samples: ["007", "008"], notes,
    });
    await page.getByText("Finish observation").click();
    await page.getByText("Changes saved on this device.").waitFor();
    await page.reload();
    await applyOffline(context);
    await page.locator(".fieldbook > summary").click();
    await page.getByText("Recorded observation").waitFor();
    assert.equal(
      await page.locator(".fieldbook article p").innerText(),
      "007, 008\n" + notes,
    );
    console.log(
      "PASS offline cold launch after SIGKILL, search, recovery and finalisation",
    );
    await page.locator(".fieldbook li button").filter({hasText:"Pieces of Eight"}).click();
    await page.locator(".siteCard").getByText(/Region unavailable/).waitFor();
    assert.match(await page.locator(".siteCard").innerText(), /-?\d+\.\d{5}, \d+\.\d{5} · WGS84/);
    await page.getByLabel("Return to notebook").click();
    await page.locator(".fieldbook li button").filter({hasText:"ERNEST HENRY"}).click();
    await page.locator(".siteCard h2").getByText("ERNEST HENRY").waitFor();
    await page.getByRole("button", { name: "Close details" }).waitFor();
    await page.getByText("Saved on this device").waitFor();
    console.log(
      "PASS missing region reported offline; notebook remains available",
    );
    if (process.env.OUTPUT_DIR) {
      await page.getByLabel("Search sites").fill(ids[0]);
      await page.locator(".atlasHits button").first().click();
      await page
        .getByRole("button", { name: "Zoom out" })
        .click({ clickCount: 2, delay: 80 });
      await page.getByText("Recorded observation").scrollIntoViewIfNeeded();
      await page.waitForTimeout(600);
      await page.screenshot({
        path: path.join(process.env.OUTPUT_DIR, "field-trip.png"),
      });
    }
    const check = page.getByRole("button", { name: "Check trip packs" });
    await check.click();
    await page.getByText(/QLD · Pack verified/).waitFor();
    await page.getByText(/WA · Download required/).waitFor();
    await page.getByText(/Detailed roads and geological maps are unavailable/).waitFor();
    if (process.env.OUTPUT_DIR) {
      await check.locator("..").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(process.env.OUTPUT_DIR, "trip-pack-check.png"),
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole("navigation", {name:"Atlas navigation"}).getByRole("button", {name:"Notebook"}).click();
      await check.locator("..").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(process.env.OUTPUT_DIR, "trip-pack-check-mobile.png"),
      });
    }
    await page.getByRole("button", { name: "Record at map centre", exact: true }).click();
    const extraNotes = '露頭 "B", quartz\nsecond line';
    await page.getByLabel("Field notes").fill(extraNotes);
    await page.getByText("Changes saved on this device.").waitFor();
    const exported = await downloadObservations(page, process.env.OUTPUT_DIR &&
      path.join(process.env.OUTPUT_DIR, "observations.geojson"));
    assert.equal(exported.length, 2);
    assert.deepEqual(exported.find(f => f.id === draft.id), {
      ...draft, properties: { ...draft.properties, status: "recorded" },
    });
    assert.equal(exported.find(f => f.id !== draft.id && f.properties.status === "draft")?.properties.notes, extraNotes);
    console.log("PASS offline GeoJSON download, stable IDs, mixed statuses, WGS84 positions and sample 007");
    if (process.env.OUTPUT_DIR) {
      const button = page.getByRole("button", { name: "Export observations (.geojson)", exact: true });
      for (const [label, width, height] of [["desktop", 1280, 850], ["mobile", 390, 844]]) {
        await page.setViewportSize({ width, height });
        if (width <= 700) await page.getByRole("navigation", {name:"Atlas navigation"}).getByRole("button", {name:"Notebook"}).click();
        await button.evaluate(el => el.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(process.env.OUTPUT_DIR, "export-" + label + ".png") });
      }
    }
    await page.setViewportSize({ width: 1280, height: 850 });
    const device = page.getByRole("button", { name: "Record at device location" });
    await page.context().grantPermissions(["geolocation"], { origin: url });
    await page.context().setGeolocation({ longitude: 139.7, latitude: -21.1, accuracy: 17 });
    await device.click();
    await page.getByText(/Accuracy 17 m/).waitFor();
    await page.reload();
    await applyOffline(context);
    await page.locator(".fieldbook > summary").click();
    const fixes = (await downloadObservations(page)).filter(f => f.properties.method === "device");
    assert.equal(fixes.length, 1);
    assert.deepEqual(fixes[0].geometry.coordinates, [139.7, -21.1]);
    assert.equal(fixes[0].properties.accuracyMetres, 17);
    assert(Number.isFinite(Date.parse(fixes[0].properties.fixTime)));
    if (process.env.OUTPUT_DIR) {
      const fix = page.getByText(/Accuracy 17 m/);
      for (const [label, width, height] of [["desktop", 1280, 850], ["mobile", 390, 844]]) {
        await page.setViewportSize({ width, height });
        if (width <= 700) await page.getByRole("navigation", {name:"Atlas navigation"}).getByRole("button", {name:"Notebook"}).click();
        await fix.evaluate(el => el.scrollIntoView({ block: "center" }));
        await page.screenshot({ path: path.join(process.env.OUTPUT_DIR, "device-" + label + ".png") });
      }
    }
    const session = await context.newCDPSession(page);
    await session.send("Browser.setPermission", { permission: { name: "geolocation" }, setting: "denied", origin: url });
    await device.click();
    await page.getByText(/Device location unavailable/).waitFor();
    await page.getByRole("heading", { name: "Observations · 3" }).waitFor();
    await page.getByRole("button", { name: "Record at map centre", exact: true }).click();
    await page.getByRole("heading", { name: "Observations · 4" }).waitFor();
    console.log("PASS offline device fix, exported accuracy and time, permission denial and manual fallback");
    await page.evaluate(async () => {
      const cache = await caches.open("oz-regions");
      const manifest = await (await fetch("/atlas/index.json")).json();
      const key = "/atlas/" + manifest.QLD.file;
      const bytes = new Uint8Array(await (await cache.match(key)).arrayBuffer());
      bytes[bytes.length - 1] ^= 1;
      await cache.put(key, new Response(bytes));
    });
    await check.click();
    await page.getByText("QLD · Damaged pack").waitFor();
    await page.evaluate(() => caches.delete("oz-regions"));
    await check.click();
    await page.getByText(/QLD · Download required/).waitFor();
    console.log("PASS mixed-state offline trip, same-size corruption and missing packs");
  } finally {
    if (relay.listening) {
      relay.close();
      relay.closeAllConnections();
    }
    await context?.close().catch(() => {});
    await rm(profile, { recursive: true, force: true });
  }
}
simulate().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
