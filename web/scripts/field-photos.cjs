const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const path = require("node:path");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");

async function downloaded(page, name) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("button", { name, exact: true }).click(),
  ]);
  return readFile(await file.path());
}

async function simulate() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  try {
    const url = process.env.ATLAS_URL || "http://localhost:3000";
    const options = {
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    };
    const page = await browser.newPage(options);
    const tab = (p, name) =>
      p
        .getByRole("navigation")
        .getByRole("button", { name, exact: true })
        .tap();
    await page.goto(url);
    await tab(page, "Search");
    await page.getByText("Download for offline use").click();
    await page.getByText("Saved on this device").waitFor({ timeout: 70000 });
    await page.context().setOffline(true);
    await tab(page, "Notebook");
    await page.getByLabel("Trip name").fill("Outcrop photo trial");
    await page.getByText("Create trip").click();
    await page.getByText("Record at map centre").click();
    await page.getByLabel("Sample ID").fill("007");
    await page.getByText("Add sample bag").click();
    await page.getByLabel("Sample bag 2").fill("008");
    await page.getByLabel("Field notes").fill("Photo acceptance fixture.");
    await page.getByText("Photos · 0").click();
    const fixtures = [];
    for (const [i, subject] of [
      "Outcrop",
      "Sample 007",
      "Sample 008",
    ].entries()) {
      const data = await page.evaluate(
        ({ i, subject }) => {
          const c = document.createElement("canvas");
          c.width = 480;
          c.height = 320;
          const ctx = c.getContext("2d");
          ctx.fillStyle = ["#625449", "#814731", "#4a6064"][i];
          ctx.fillRect(0, 0, 480, 320);
          ctx.fillStyle = "white";
          ctx.font = "32px sans-serif";
          ctx.fillText(subject, 25, 170);
          return c.toDataURL("image/png").split(",")[1];
        },
        { i, subject },
      );
      const fixture = {
        name: "field-" + i + ".png",
        mimeType: "image/png",
        buffer: Buffer.from(data, "base64"),
      };
      fixtures.push(fixture);
      await page.getByLabel("Photo subject").selectOption({ label: subject });
      if (i === 1) {
        // Abort once after queuing the original write, so the thumbnail must roll back too.
        await page.evaluate(() => {
          const add = IDBObjectStore.prototype.add;
          IDBObjectStore.prototype.add = function (...args) {
            const result = add.apply(this, args);
            if (this.name === "originals") {
              IDBObjectStore.prototype.add = add;
              this.transaction.abort();
            }
            return result;
          };
        });
        await page.getByLabel(/Add photo/).setInputFiles(fixture);
        await page.getByText(/Photo could not be saved/).waitFor();
        const failed = JSON.parse(
          await downloaded(page, "Back up notebook"),
        ).data;
        assert.equal(failed.photos.length, 1);
        assert.equal(failed.originals.length, 1);
        assert.equal(failed.records[0].notes, "Photo acceptance fixture.");
      }
      await page.getByLabel(/Add photo/).setInputFiles(fixture);
      await page.getByText("Photos · " + (i + 1), { exact: true }).waitFor();
    }
    await page.getByText("Finish observation").click();
    await page.getByText("Changes saved on this device.").waitFor();
    await page.reload();
    await tab(page, "Notebook");
    await page.getByRole("heading", { name: "Recorded observation" }).waitFor();
    await page.getByText("Photos · 3").click();
    assert.equal(await page.locator(".observationPhotos img").count(), 3);
    if (process.env.OUTPUT_DIR) {
      await page.locator(".observationPhotos").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: path.join(process.env.OUTPUT_DIR, "phone-photos.png"),
      });
    }
    const file = await downloaded(page, "Back up notebook");
    const clean = await browser.newPage(options);
    await clean.goto(url);
    await tab(clean, "Notebook");
    await clean.context().setOffline(true);
    for (let i = 0; i < 2; i++) {
      await clean
        .getByLabel("Restore notebook backup")
        .setInputFiles({
          name: "backup.json",
          mimeType: "application/json",
          buffer: file,
        });
      await clean
        .getByText("Backup restored. Existing records kept.")
        .waitFor();
      assert.deepEqual(
        JSON.parse(await downloaded(clean, "Back up notebook")).data,
        JSON.parse(file).data,
      );
    }
    await clean.getByText("Photos · 3").click();
    for (const [i, fixture] of fixtures.entries()) {
      const figure = clean
        .locator(".observationPhotos figure")
        .filter({ has: clean.getByAltText(fixture.name) });
      assert(
        (await figure.innerText()).includes(
          ["Outcrop", "Sample 007", "Sample 008"][i],
        ),
      );
      assert.deepEqual(
        await downloaded(clean, "Download " + fixture.name),
        fixture.buffer,
      );
    }
    console.log(
      "PASS offline attachment and reload; aborted write rolled back and retry succeeded; three original PNGs byte-identical after two restores with correct subjects.",
    );
  } finally {
    await browser.close();
  }
}
simulate().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
