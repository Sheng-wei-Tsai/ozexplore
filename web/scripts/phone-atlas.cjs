const assert = require("node:assert/strict");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

async function simulate() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    });
    const nav = page.getByRole("navigation", {name: "Atlas navigation"});
    const go = name => nav.getByRole("button", {name, exact: true}).tap();
    const shot = async name => {
      if (process.env.OUTPUT_DIR) await page.screenshot({path: path.join(process.env.OUTPUT_DIR, name + ".png")});
    };
    await page.goto(process.env.ATLAS_URL || "http://localhost:3000");
    await page.getByText(/Mineral sites · [0-9,]+/).waitFor();
    await page.locator(".maplibregl-ctrl-zoom-in").waitFor();
    await page.waitForTimeout(800);
    for (const width of [320,390]) {
      await page.setViewportSize({width,height:844});
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      assert((await page.locator(".atlasMap").boundingBox()).height > 844 * .8);
    }
    await shot("map");
    await go("Search");
    await page.getByText("Download for offline use").tap();
    await page.getByText("Saved on this device").waitFor({timeout:70000});
    await page.context().setOffline(true);
    await page.getByLabel("Commodity").selectOption("CU");
    await page.getByLabel("Search sites").fill("Ernest");
    await page.locator(".atlasHits button").first().waitFor();
    await shot("search");
    await page.getByLabel("Search sites").fill("493641");
    await page.locator(".atlasHits button").first().tap();
    await page.locator(".siteCard h2").getByText("ERNEST HENRY").waitFor();
    await shot("site");
    await go("Notebook");
    await page.getByLabel("Trip name").fill("Cloncurry traverse");
    await page.getByText("Create trip").tap();
    await page.getByText("Save selected site").tap();
    await page.getByText("Saved sites · 1").waitFor();
    await page.getByText("Record at map centre").tap();
    await page.getByLabel("Sample ID").fill("007");
    await page.getByLabel("Field notes").fill("Quartz vein by the track.");
    await page.getByText("Changes saved on this device.").waitFor();
    await shot("notebook");
    await page.reload();
    await go("Notebook");
    assert.equal(await page.getByLabel("Sample ID").inputValue(),"007");
    await page.locator(".fieldbook li button").first().tap();
    await page.locator(".siteCard h2").getByText("ERNEST HENRY").waitFor();
    assert.equal(await nav.getByRole("button",{name:"Map",exact:true}).getAttribute("aria-current"),"page");
    console.log("PASS phone map area, search, offline pack, trip, draft recovery and bookmark return");
  } finally { await browser.close(); }
}
simulate().catch(error => { console.error(error); process.exitCode=1; });
