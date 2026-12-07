const assert = require("node:assert/strict");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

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
    await page.locator(".fieldbook summary").click();
    await page.getByLabel("Trip name").fill(trip);
    await page.getByText("Create trip").click();
    // Bookmark a WA site online, but download only the QLD pack.
    const waId = "S0000001";
    await page.getByLabel("Region").selectOption("WA");
    await page.getByLabel("Search sites").fill(waId);
    await page.locator(".atlasHits button").first().click();
    await page.getByText("Save selected site").click();
    await page.getByText("Saved sites · 1").waitFor();
    await page.getByLabel("Region").selectOption("QLD");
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
    await page.getByText("Record at map centre").click();
    const coordText = await page
      .locator(".fieldbook article small")
      .innerText();
    const [lat, lon] = coordText.split("\n").at(-1).split(",").map(Number);
    assert(Number.isFinite(lat) && Number.isFinite(lon));
    assert(Math.abs(lon - 140.704707837) > 0.0001);
    await page.getByLabel("Sample ID").fill("007");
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
    await page.locator(".fieldbook summary").click();
    await page.getByRole("heading", { name: trip }).waitFor();
    assert.deepEqual(
      (await page.locator(".fieldbook li").allTextContents())
        .map((s) => s.split(":").at(-1))
        .sort(),
      [...ids, waId].sort(),
    );
    assert.equal(await page.getByLabel("Sample ID").inputValue(), "007");
    assert.equal(await page.getByLabel("Field notes").inputValue(), notes);
    assert.equal(
      await page.locator(".fieldbook article small").innerText(),
      coordText,
    );
    await page.getByText("Finish observation").click();
    await page.getByText("Changes saved on this device.").waitFor();
    await page.reload();
    await page.locator(".fieldbook summary").click();
    await page.getByText("Recorded observation").waitFor();
    assert.equal(
      await page.locator(".fieldbook article p").innerText(),
      "007\n" + notes,
    );
    console.log(
      "PASS offline cold launch after SIGKILL, search, recovery and finalisation",
    );
    await page.getByLabel("Region").selectOption("WA");
    await page
      .getByText("Region unavailable. Connect once to download it.")
      .waitFor();
    await page.getByText("Recorded observation").waitFor();
    await page.getByLabel("Region").selectOption("QLD");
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
      await check.locator("..").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(process.env.OUTPUT_DIR, "trip-pack-check-mobile.png"),
      });
    }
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
