const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const c = await browser.newContext({
      viewport: {
        width: process.env.MOBILE ? 390 : 1280,
        height: process.env.MOBILE ? 844 : 800,
      },
    });
    const p = await c.newPage();
    p.on("pageerror", (e) => console.log(e.message));
    await p.goto(process.env.ATLAS_URL || "http://localhost:3000");
    async function showSearch() {
      if (process.env.MOBILE) await p.getByRole("navigation").getByRole("button", {name:"Search",exact:true}).click();
    }
    await showSearch();
    await p.getByRole("button", { name: "Download for offline use" }).click();
    await p.getByText("Saved on this device").waitFor({ timeout: 70000 });
    await c.setOffline(true);
    const start = performance.now();
    await p.reload();
    await p.getByText("Saved on this device").waitFor({state:"attached"});
    console.log(
      "Offline reload to region available (ms)",
      Math.round(performance.now() - start),
    );
    await p.waitForTimeout(1800);
    const dir = process.env.OUTPUT_DIR || "/tmp/";
    await p.screenshot({ path: dir + "atlas-offline.png" });
    await showSearch();
    const search = performance.now();
    await p.getByLabel("Search sites").fill("493641");
    await p.getByRole("button", { name: /ERNEST HENRY/ }).waitFor();
    console.log(
      "Offline ID input to result (ms)",
      Math.round(performance.now() - search),
    );
    await p.getByRole("button", { name: /ERNEST HENRY/ }).click();
    await p.getByRole("heading", { name: "ERNEST HENRY" }).waitFor();
    await showSearch();
    await p.getByLabel("Permit outlines").check();
    if (process.env.MOBILE) await p.getByRole("navigation").getByRole("button",{name:"Map",exact:true}).click();
    await p.waitForTimeout(1000);
    await p.screenshot({ path: dir + "atlas-offline-detail.png" });
    console.log("PASS offline reload, ID search, site detail, permit toggle");
    await c.setOffline(false);
    await showSearch();
    await p.getByLabel("Region",{exact:true}).selectOption("WA");
    await p.getByText("48,572 sites").waitFor();
    await p.getByLabel("Search sites").fill("S0000002");
    await p.getByRole("button", { name: /Albury Heath/i }).click();
    console.log("PASS WA lookup");
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
