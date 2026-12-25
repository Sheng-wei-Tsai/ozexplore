// Point ATLAS_URL at a production build with an offline regional pack.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");

(async () => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:["--use-angle=swiftshader","--enable-unsafe-swiftshader"]});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}});
    await page.goto(process.env.ATLAS_URL || "http://localhost:3000");
    page.setDefaultTimeout(30000);
    const tab = name => page.getByRole("navigation").getByRole("button",{name,exact:true}).click();
    await tab("Search");
    await page.getByText("Download for offline use").click();
    await page.getByText("Saved on this device").waitFor({timeout:70000});
    await tab("Notebook");
    await page.getByLabel("Trip name").fill("Export timing");
    await page.getByText("Create trip").click();
    await page.getByText("Record at map centre").click();
    await page.getByLabel("Field notes").fill("Synthetic payload timing");
    await page.getByText("Changes saved on this device.").waitFor();
    await page.evaluate(async () => {
      const db = await new Promise(resolve => { const req=indexedDB.open("oz-fieldbook"); req.onsuccess=()=>resolve(req.result); });
      const tx = db.transaction(["records","photos","originals"],"readwrite");
      const req = tx.objectStore("records").openCursor();
      req.onsuccess = () => {
        const row=req.result.value;
        const image="data:image/jpeg;base64," + btoa("x".repeat(1024*1024));
        for(let i=0;i<12;i++){
          const id="photo-"+i;
          tx.objectStore("photos").add({id,tripId:row.tripId,observationId:row.id,bag:null,name:id+".jpeg",thumbnail:""});
          tx.objectStore("originals").add({id,tripId:row.tripId,image});
        }
      };
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
      db.close();
    });
    await page.context().setOffline(true);
    await page.reload();
    await tab("Notebook");
    const button=page.getByText("Export trip for QGIS (.zip)");
    await button.waitFor();
    for(let run=1;run<=3;run++){
      const waiting=page.waitForEvent("download");
      await button.evaluate(b=>{
        const start=performance.now();
        let last=start, gap=0;
        const timer=setInterval(()=>{const now=performance.now();gap=Math.max(gap,now-last);last=now;},8);
        window.finishTiming=()=>{clearInterval(timer);const now=performance.now();return {ms:Math.round(now-start),maxGapMs:Math.round(Math.max(gap,now-last))};};
        b.click();
      });
      const download=await waiting;
      const timing=await page.evaluate(()=>window.finishTiming());
      const bytes=(await require("node:fs/promises").stat(await download.path())).size;
      assert(bytes>12*1024*1024);
      console.log(JSON.stringify({run,...timing,bytes}));
    }
  } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
