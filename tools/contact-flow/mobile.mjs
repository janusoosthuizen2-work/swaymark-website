import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {test} from "node:test";
import {chromium} from "playwright-core";

test("desktop and phone share one enquiry, device alerts opt in, test, and switch off", async t => {
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  t.after(() => browser.close());
  const devices = new Set(), actions = [], errors = [];
  const rows = [{id:"qa",kind:"enquiries",created_at:"2026-11-30",payload:{name:"Phone and desktop QA",status:"New"}}];
  async function open(width) {
    const ctx = await browser.newContext({viewport:{width,height:850}});
    await ctx.addInitScript(() => {
      sessionStorage.setItem("swaymark_hq_auth_v2", JSON.stringify({id:"owner",email:"qa@example.invalid",access:"test",refresh:"test",expires:Date.now()+3600000}));
      let sub=null;
      const reg={pushManager:{getSubscription:async()=>sub,subscribe:async()=>sub={endpoint:"https://web.push.apple.com/test",unsubscribe:async()=>{sub=null;return true;}}}};
      Object.defineProperty(navigator,"serviceWorker",{value:{register:async()=>reg,ready:Promise.resolve(reg),getRegistration:async()=>reg,addEventListener(){}}});
      Object.defineProperty(window,"PushManager",{value:class{}});
      Object.defineProperty(window,"Notification",{value:{permission:"default",requestPermission:async()=>"granted"}});
    });
    await ctx.route("**/*", async route => {
      const req=route.request(), url=new URL(req.url());
      if (url.pathname==="/rest/v1/swaymark_items") return route.fulfill({json:rows});
      if (url.pathname.endsWith("/devices")) {
        assert.equal(req.headers().authorization,"Bearer test");
        const {action,endpoint}=req.postDataJSON(); actions.push(action);
        if (action==="subscribe") devices.add(endpoint);
        if (action==="unsubscribe") devices.delete(endpoint);
        return route.fulfill({json:action==="key"?{publicKey:"BAAA"}:{enabled:devices.has(endpoint)}});
      }
      assert.equal(url.origin,"https://swaymark.pages.dev");
      const path=url.pathname==="/hq/"?"hq/index.html":url.pathname.slice(1);
      return route.fulfill({path:fileURLToPath(new URL("../../"+path,import.meta.url))});
    });
    const page=await ctx.newPage();
    page.setDefaultTimeout(5000);
    page.on("pageerror",err=>errors.push(err.message));
    await page.goto("https://swaymark.pages.dev/hq/#enquiries");
    await page.getByText("Phone and desktop QA",{exact:true}).waitFor();
    return page;
  }
  const desktop=await open(1280), phone=await open(375);
  assert.equal(await phone.getByText("Phone and desktop QA",{exact:true}).count(),1);
  assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  rows[0].payload.name="Shared updated name";
  for (const page of [desktop,phone]) {
    await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    await page.getByText("Shared updated name",{exact:true}).waitFor();
  }
  await phone.getByRole("button",{name:"Open menu"}).click();
  await phone.locator('[data-nav="settings"]').click();
  await phone.getByRole("button",{name:"Turn on alerts"}).click();
  await phone.getByRole("button",{name:"Send test alert"}).click();
  await phone.getByText(/Test sent/).waitFor();
  await phone.getByRole("button",{name:"Turn off alerts"}).click();
  await phone.getByRole("button",{name:"Turn on alerts"}).waitFor();
  assert.equal(devices.size,0);
  assert.deepEqual(actions.filter(x=>x!=="key"),["subscribe","test","unsubscribe"]);
  assert.equal(rows.length,1);
  assert.deepEqual(errors,[]);
});
