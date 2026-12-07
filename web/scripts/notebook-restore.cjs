const assert = require("node:assert/strict");
const {readFile} = require("node:fs/promises");
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const url = process.env.ATLAS_URL || "http://localhost:3000";
const monday = "週一踏查";

async function download(page) {
  const [file] = await Promise.all([
    page.waitForEvent("download"), page.getByRole("button", {name:"Back up notebook"}).click(),
  ]);
  return JSON.parse(await readFile(await file.path(), "utf8"));
}

async function simulate() {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  try {
    const page = await browser.newPage();
    await page.goto(url + "/atlas/index.json");
    // Reproduce the original unscoped v1 database before the new app opens it.
    await page.evaluate(title => new Promise((resolve,reject) => {
      const req = indexedDB.open("oz-fieldbook",1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore("trip").add(title,"active");
        db.createObjectStore("sites",{keyPath:"id"}).add({id:"qld-minocc:493641",name:"ERNEST HENRY",region:"QLD",edition:"legacy",lon:140.7,lat:-20.4});
        const records = db.createObjectStore("observations",{keyPath:"id"});
        const fix = {id:"first",lon:140.7,lat:-20.4,method:"device",accuracyMetres:17,created:"2026-12-01T00:00:00Z",fixTime:"2026-12-01T00:00:00Z",sample:"007",extraBags:{second:"008"},notes:"週一筆記",complete:true};
        records.add(fix);
        records.add({...fix,id:"draft",complete:false,notes:"待補記錄"});
      };
      req.onsuccess = () => {req.result.close();resolve();};
      req.onerror = () => reject(req.error);
    }),monday);
    await page.goto(url);
    await page.locator(".fieldbook summary").click();
    await page.getByRole("heading",{name:monday}).waitFor();
    const source = await download(page);
    const record = source.data.records.find(r => r.complete);
    assert.equal(record.sample,"007");
    assert.equal(record.extraBags.second,"008");
    assert.equal(record.accuracyMetres,17);
    assert.equal(record.notes,"週一筆記");
    assert.equal(source.data.records.length,2);
    assert.equal(source.data.stops.length,1);
    const clean = await browser.newPage();
    await clean.goto(url);
    await clean.locator(".fieldbook summary").click();
    const input = clean.getByLabel("Restore notebook backup");
    const upload = contents => input.setInputFiles({name:"book.json",mimeType:"application/json",buffer:Buffer.from(contents)});
    for (let pass=0;pass<2;pass++) {
      await upload(JSON.stringify(source));
      await clean.getByText("Backup restored. Existing records kept.").waitFor();
      assert.deepEqual((await download(clean)).data,source.data);
    }
    const damaged = structuredClone(source);
    damaged.data.records[0].notes += "!";
    await upload(JSON.stringify(damaged));
    await clean.getByText("Invalid or damaged notebook backup.").waitFor();
    assert.deepEqual((await download(clean)).data,source.data);
    console.log("PASS v1 migration, clean-browser restore, repeat import, checksum rejection and original records preserved");
  } finally {await browser.close();}
}
simulate().catch(error => { console.error(error); process.exitCode=1; });
