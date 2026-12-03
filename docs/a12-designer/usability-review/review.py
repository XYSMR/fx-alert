"""Read-only FX Alert browser review using the tracked release and isolated UI fixtures."""
import json
from hashlib import sha256
import mimetypes
import os
import subprocess
from datetime import datetime
from pathlib import Path
from urllib.parse import quote, urlparse
from urllib.request import urlopen

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
SITE = Path(os.environ["TEMP"]) / "fx-alert-a12-b4614ee" / "site"
REF = "b4614eec5e748f681d2d1a02b131ff426bff8f9c"
ORIGIN = "http://127.0.0.1:8120"
PATH = "/?data=samples/waiting.json&now=2026-12-03T14%3A30%3A00%2B08%3A00"
MOCK = """
(() => {
  const cfg = FX_TEST_INPUT;
  let signed = cfg.signed;
  const user = {user:{id: "a12-local-qa",email:"fixture@example.invalid"}};
  const profile = {email_enabled:true,notify_start:"09:00",notify_end:"16:00"};
  const rows = {alert_rules:[],notifications:[],trip_exchanges:[],trip_notifications:[],
    trip_progress:cfg.empty ? [] : [{id:17,currency:"JPY",name:"Tokyo demo trip",
      departure:"2026-12-20",created_at:"2026-12-01T01:00:00Z",amount:30000,
      exchanged:10000,remaining:20000,exchange_count:1}]};
  let authChange;
  window.qaCalls = {writes:[],events:[],oauth:0};
  window.supabase = {createClient:()=>({
    auth:{
      getSession:async()=>({data:{session:signed ? user : null}}),
      onAuthStateChange(fn){authChange=fn;return {data:{subscription:{unsubscribe(){}}}};},
      signInWithOAuth:async()=>{window.qaCalls.oauth++;return {error:null};},
      signOut:async()=>{signed=false;authChange?.("SIGNED_OUT",null);return {error:null};}
    },
    rpc:async(_, {p_flag})=>({data:Boolean(cfg.flags[p_flag]),error:null}),
    from(table){
      const q={select(){return q;},order(){return q;},limit(){return q;},eq(){return q;},
        maybeSingle:async()=>({data:profile,error:null}),
        then(resolve){resolve({data:rows[table] || [],error:null});},
        async insert(value) {
          if (table==="experiment_events") window.qaCalls.events.push(value);
          else {
            window.qaCalls.writes.push({table,value});
            if (cfg.fail && table==="alert_rules") return {error:{message:"fixture write failed"}};
            if (table==="alert_rules") rows.alert_rules.push({
              ...value,id:2,enabled:true,state:"armed",buffer:null,
              effective_buffer:String(Number(value.target)*0.005)
            });
          }
          return {error:null};
        }};
      return q;
    }
  })};
})();
"""
SIZES = {"desktop": (1440, 900), "tablet": (768, 1024), "mobile": (390, 844)}


def install(context, fixture, public_root=None):
    def reply(route):
        url = urlparse(route.request.url)
        if (url.scheme, url.netloc) != ("http", "127.0.0.1:8120"):
            route.abort()
        elif url.path == "/config.js":
            route.fulfill(content_type="text/javascript", body=(
                'window.FX_CONFIG = {authEnabled:true,'
                'supabaseUrl:"http://127.0.0.1:8120",supabaseKey:"sb_publishable_fixture"};'
            ))
        elif url.path == "/vendor/supabase.umd.js":
            route.fulfill(content_type="text/javascript", body=MOCK.replace(
                "FX_TEST_INPUT", json.dumps(fixture)
            ))
        else:
            name = url.path.lstrip("/") or "index.html"
            base = public_root if public_root and (name == "data.json" or name.startswith(("daily/", "history/"))) else SITE
            resource = (base / name).resolve()
            if resource.is_relative_to(base.resolve()) and resource.is_file():
                route.fulfill(path=resource, content_type=mimetypes.guess_type(resource.name)[0])
            else:
                route.fulfill(status=404, body="Fixture resource absent")
    context.route("**/*", reply)


def open_page(browser, size, layout="v2", signed=False, quick=True, trip=True,
              public_root=None, page_path=PATH, **settings):
    w, h = SIZES[size]
    context = browser.new_context(
        viewport={"width": w, "height": h}, device_scale_factor=1,
        has_touch=size == "mobile", service_workers="block",
    )
    install(context, {"signed": signed, "flags": {
        "new_layout": layout == "v2", "quick_target": quick, "trip_plan": trip
    }, **settings}, public_root)
    if not signed and layout == "v2":
        context.add_init_script("if(!location.search.includes('layout=')) localStorage.setItem('fx-layout','v2')")
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(ORIGIN + page_path, wait_until="networkidle")
    page.wait_for_function("window.qaCalls !== undefined")
    page.locator(f"html[data-layout='{layout}']").wait_for(state="attached")
    return context, page, errors


def snap(page, name, selector=None):
    target = ROOT / "screenshots" / f"{name}.png"
    if selector:
        page.locator(selector).screenshot(path=target, animations="disabled")
    else:
        page.screenshot(path=target, animations="disabled")


def rows(page):
    return page.evaluate("""() => ({
      viewport:innerWidth, document:document.documentElement.scrollWidth,
      layout:document.documentElement.dataset.layout,
      flags:Object.fromEntries(['trip_plan','quick_target','new_layout'].map(
        k=>[k,document.documentElement.getAttribute('data-flag-'+k)]))
    })""")


def capture_public_snapshot():
    """Render v1/v2 locally against a time-matched, read-only public market snapshot."""
    from concurrent.futures import ThreadPoolExecutor

    origin = "https://xysmr.github.io/fx-alert/"
    local = SITE.parent / "market-snapshot"
    local.mkdir(exist_ok=True)

    def fetch(filename):
        with urlopen(origin + filename, timeout=15) as source:
            body = source.read()
        target = local / filename
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(body)
        return filename, sha256(body).hexdigest()

    data_entry = fetch("data.json")
    market = json.loads((local / "data.json").read_bytes())
    assert not market.get("alerts") and not any("target" in item for item in market["currencies"])
    relative_paths = sorted({item[key] for item in market["currencies"] for key in ("history_url", "daily_url")
                             if item.get(key)})
    assert all(name.split("/")[0] in {"history", "daily"} and ".." not in name for name in relative_paths)
    with ThreadPoolExecutor(max_workers=8) as executor:
        files = dict([data_entry, *executor.map(fetch, relative_paths)])
    page_path = "/?now=" + quote(market["generated_at"], safe="")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        for size, layout in (("desktop","v1"),("desktop","v2"),("tablet","v2"),("mobile","v2")):
            context, page, _ = open_page(browser,size,layout,public_root=local,page_path=page_path)
            snap(page,f"market-{layout}-{size}")
            context.close()
    (ROOT / "public-snapshot.json").write_text(json.dumps({
        "source":origin,"captured":datetime.now().astimezone().isoformat(),
        "quoted":market["quoted_at"],"generated":market["generated_at"],
        "local_view":ORIGIN+page_path,"revision":REF,"files_sha256":files,
    },indent=2),encoding="utf-8")


def main():
    (ROOT / "screenshots").mkdir(parents=True, exist_ok=True)
    result = {"revision": REF, "time": datetime.now().astimezone().isoformat(),
              "url": ORIGIN + PATH, "sizes": SIZES, "guest": {}, "flows": {}}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        result["browser"] = browser.version
        for device in SIZES:
            for layout in ("v1", "v2"):
                context, page, errors = open_page(browser, device, layout)
                info = rows(page)
                snap(page, f"{layout}-{device}-guest")
                if layout == "v2":
                    combobox = page.locator("#v2-currency")
                    combobox.select_option("JPY")
                    info["JPY_selected"] = combobox.input_value() == "JPY"
                    tab = page.get_by_role("tab", name="30 天").first
                    if not tab.count():
                        tab = page.get_by_role("tab").nth(1)
                    tab.focus()
                    tab.press("Enter")
                    info["period_selected"] = page.get_by_role("tab", selected=True).all_text_contents()
                    tab.focus()
                    tab.press("ArrowRight")
                    info["arrow_right_active"] = page.evaluate("document.activeElement?.textContent")
                    info["arrow_right_selected"] = page.get_by_role("tab", selected=True).all_text_contents()
                    info["tab_height"] = round(tab.bounding_box()["height"], 1)
                    if device == "mobile":
                        snap(page, "v2-mobile-period", ".v2-chart")
                    if device == "desktop":
                        page.get_by_role("button", name="用 Google 登入").click()
                        info["login_entry_calls"] = page.evaluate("qaCalls.oauth")
                        page.goto(ORIGIN + PATH + "&layout=v1", wait_until="networkidle")
                        info["fallback"] = rows(page)["layout"]
                        info["fallback_clears_memory"] = page.evaluate("localStorage.getItem('fx-layout')===null")
                        page.goto(ORIGIN + PATH + "&layout=v2", wait_until="networkidle")
                        info["v2_query_without_memory"] = rows(page)["layout"]
                info["errors"] = errors
                result["guest"][f"{layout}-{device}"] = info
                context.close()
        for name, device, quick, trip, fail in (("desktop-on","desktop",True,True,False),
              ("mobile-on","mobile",True,True,False), ("mobile-off","mobile",False,False,False),
              ("tablet-error","tablet",True,True,True)):
            context, page, errors = open_page(browser, device, signed=True, quick=quick, trip=trip, fail=fail)
            info = rows(page)
            rule = page.locator("#v2-rules")
            tripbox = page.locator("#v2-trips")
            tripbox.get_by_text("Tokyo demo trip").wait_for()
            snap(page, f"v2-{device}-trip", "#v2-trips")
            info["trip_progress"] = tripbox.get_by_role("progressbar").get_attribute("aria-valuenow")
            info["trip_has_add"] = tripbox.get_by_role("button",name="新增旅程",exact=False).count() > 0
            info["trip_has_record"] = tripbox.get_by_role("button",name="記錄一筆換匯").count() > 0
            info["notification_empty"] = page.locator("#v2-notices").inner_text()
            rule.get_by_role("button",name="新增提醒",exact=False).first.click()
            page.locator("#v2-rule-currency").select_option("JPY")
            btn = rule.locator(".v2-quick-btn").first
            target = page.locator("#v2-rule-target")
            if quick:
                btn.click()
                prefill = target.input_value()
                info["prefill"] = prefill
                info["quick_height"] = round(btn.bounding_box()["height"], 1)
                info["writes_before_save"] = page.evaluate("qaCalls.writes.length")
                snap(page, f"v2-{device}-quick-on", "#v2-rule-add-form")
            else:
                info["quick_count"] = rule.locator(".v2-quick-btn").count()
                target.fill("0.2098")
                snap(page, "v2-mobile-quick-off", "#v2-rule-add-form")
            target.fill("invalid")
            rule.get_by_role("button",name="新增",exact=True).click()
            info["invalid_feedback"] = page.locator("#v2-rules-status").inner_text()
            info["writes_after_invalid"] = page.evaluate("qaCalls.writes.length")
            target.fill(prefill if quick else "0.2098")
            rule.get_by_role("button",name="新增",exact=True).click()
            page.wait_for_function("qaCalls.writes.length===1")
            page.wait_for_function("""({failed}) => {
                const el = document.querySelector('#v2-rules-status');
                return el && el.dataset.tone === (failed ? 'error' : 'ok') &&
                    !!el.textContent && (failed ? !el.textContent.includes('目標價') : el.textContent.includes('已新增'));
            }""", arg={"failed": fail}, timeout=5000)
            info["calls"] = page.evaluate("qaCalls")
            info["feedback"] = page.locator("#v2-rules-status").inner_text()
            if name == "desktop-on":
                tripbox.get_by_role("button", name="新增旅程", exact=False).first.click()
                form = page.locator("#v2-trip-add-form")
                form.locator("select").select_option("JPY")
                date = form.locator("input[type=date]")
                date.fill(date.get_attribute("min"))
                form.get_by_role("textbox", name="需要的外幣金額").fill("25000")
                form.get_by_role("textbox", name="名稱").fill("A12 local fixture")
                form.get_by_role("button", name="建立").click()
                page.wait_for_function("qaCalls.events.some(x=>x.event==='trip_created')")
                info["trip_create_calls"] = page.evaluate("qaCalls")
                info["trip_feedback"] = page.locator("#v2-trips-status").inner_text()
            if fail:
                snap(page,"v2-tablet-save-error","#v2-rules")
            info["errors"] = errors
            result["flows"][name] = info
            context.close()
        browser.close()
    (ROOT / "browser-results.json").write_text(json.dumps(result, indent=2, ensure_ascii=False), encoding="utf-8")
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
