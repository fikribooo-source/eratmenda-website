// Checks the built ../index.html against inventory.json (the stock-take of the old site).
// Run: node src/check.mjs [file.html] [--no-browser]     Node 22+, no dependencies; rendered checks use installed Chrome.
// Exit code 0 = nothing missing or changed, 1 = something is, 2 = the check itself could not run.
import {spawn} from "node:child_process";
import {readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, statSync, readdirSync} from "node:fs";
import {createHash} from "node:crypto";
import {tmpdir} from "node:os";
import {dirname, join, resolve, relative} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ---------- a very small Chrome DevTools client ---------- */
export async function launch() {
  const profile = mkdtempSync(join(process.env.CHECK_PROFILE || tmpdir(), "em-check-"));
  const child = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile,
    "--no-first-run", "--disable-gpu", "--disable-extensions", "about:blank"], {stdio: "ignore"});
  let port;
  for (let i = 0; i < 150 && !port; i++) {
    await sleep(100);
    try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {}
  }
  const kill = () => { try { child.kill(); } catch {} };
  process.once("exit", kill);
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => { kill(); process.exit(130); });
  const watchdog = setTimeout(() => { console.error("time-out: closing the test browser"); kill(); process.exit(2); }, Number(process.env.CHECK_TIMEOUT_MS || 900000));
  if (!port) { child.kill(); throw new Error("Chrome did not start: " + CHROME); }
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === "page");
    if (!target) await sleep(100);
  }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  let id = 0; const waiting = new Map(), errors = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) { const w = waiting.get(d.id); waiting.delete(d.id); d.error ? w.bad(new Error(d.error.message)) : w.ok(d.result); return; }
    if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") errors.push(d.params.args.map(a => a.value || a.description).join(" "));
  };
  const send = (method, params = {}) => new Promise((ok, bad) => { waiting.set(++id, {ok, bad}); ws.send(JSON.stringify({id, method, params})); });
  await send("Page.enable"); await send("Runtime.enable"); await send("Network.enable");
  await send("Network.setBlockedURLs", {urls: ["*fonts.googleapis.com*", "*fonts.gstatic.com*"]});
  return {
    errors, send,
    async goto(url) {
      /* mark the current page, then wait for a new, fully loaded one (load events can arrive late and mislead) */
      await send("Runtime.evaluate", {expression: "window.__old = true"});
      await send("Page.navigate", {url});
      for (let i = 0; i < 300; i++) {
        await sleep(50);
        try {
          const r = await send("Runtime.evaluate", {expression: "!window.__old && document.readyState === 'complete'", returnByValue: true});
          if (r.result.value) { await sleep(150); return; }
        } catch {}
      }
      throw new Error("page did not load: " + url);
    },
    async run(fn, ...args) {
      const r = await send("Runtime.evaluate", {expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true});
      if (r.exceptionDetails) throw new Error("in page: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    },
    async width(w, h = 800) { await send("Emulation.setDeviceMetricsOverride", {width: w, height: h, deviceScaleFactor: 1, mobile: w < 700}); },
    async close() {
      try { await Promise.race([send("Browser.close"), sleep(3000)]); } catch {}
      clearTimeout(watchdog); ws.close(); await sleep(400); child.kill();
      try { rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}); } catch {}
    }
  };
}

/* ---------- page-side collectors (shared with the stock-take of the old site) ---------- */
export const SECTIONS = ["home", "about", "businesses", "laundry", "fastfood", "parcel", "location", "contact"];

/* Text pieces, links and labels per part of the page. A "part" runs from one section to the next. */
export function collectScopes(SECTIONS) {
  const scopes = {header: [], footer: []};
  const main = document.querySelector("main");
  let cur = "home";
  SECTIONS.forEach(s => scopes[s] = []);
  [...main.children].forEach(ch => {
    const hit = SECTIONS.find(s => ch.id === s || ch.querySelector(":scope #" + s));
    if (hit) cur = hit;
    scopes[cur].push(ch);
  });
  [...document.body.children].forEach(ch => {
    if (ch === main || ch.matches("script,style,template,.ed-ui")) return;
    scopes[ch.matches("footer") || ch.querySelector("footer") ? "footer" : "header"].push(ch);
  });
  const SKIP = "script,style,template,svg,.ed-ui";
  const STRUCTURED = "#laundryPriceList,#foodMenu,#menuFilters,#menuExtra,#menuArt,#parcelPriceList,#shoppingFeeList,#statusLaundry,#statusFood";
  const clean = s => s.replace(/\s+/g, " ").trim();
  const out = {};
  for (const [name, roots] of Object.entries(scopes)) {
    const text = [], links = [], labels = [];
    let full = "";
    for (const root of roots) {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) {
        const p = n.parentElement;
        if (p.closest(SKIP)) continue;
        full += n.nodeValue + " ";
        if (!p.closest(STRUCTURED) && clean(n.nodeValue)) text.push(clean(n.nodeValue));
      }
      const all = sel => [...(root.matches(sel) ? [root] : []), ...root.querySelectorAll(sel)].filter(e => !e.closest(".ed-ui"));
      all("a[href]").forEach(a => { if (!a.closest(STRUCTURED)) links.push({href: a.getAttribute("href"), text: clean(a.textContent)}); });
      all("[aria-label],[alt],[title],[placeholder]").forEach(e => ["aria-label", "alt", "title", "placeholder"].forEach(k => { if (e.getAttribute(k)) labels.push(e.getAttribute(k)); }));
    }
    out[name] = {text, links, labels, full: clean(full)};
  }
  return out;
}
export function collectMeta() {
  return {title: document.title, description: document.querySelector('meta[name="description"]')?.content,
    themeColor: document.querySelector('meta[name="theme-color"]')?.content, htmlLang: document.documentElement.lang,
    favicon: document.querySelector('link[rel="icon"]')?.getAttribute("href"),
    logo: document.getElementById("brandImg")?.getAttribute("src"), logoAlt: document.getElementById("brandImg")?.alt};
}
export async function collectEditor() {
  const clean = s => s.replace(/\s+/g, " ").trim();
  const tabs = {};
  const body = document.getElementById("edBody");
  for (const name of [...body.querySelectorAll(".ed-tabs button")].map(b => b.textContent)) {
    [...body.querySelectorAll(".ed-tabs button")].find(b => b.textContent === name).click();
    tabs[name] = {
      headings: [...body.querySelectorAll("h4")].map(e => clean(e.textContent)),
      fields: [...body.querySelectorAll(".ed-f>span,.ed-check")].map(e => clean(e.textContent)),
      buttons: [...body.querySelectorAll(".ed-add,.ed-mini")].map(e => clean(e.textContent)),
      values: [...body.querySelectorAll("input:not([type=file])")].map(e => e.type === "checkbox" ? e.checked : e.value)
    };
  }
  return {tabs, panel: ["edFab", "edClose", "edDownload", "edExit", "edReset"].map(i => clean(document.getElementById(i)?.textContent || "(missing)")),
    note: clean(document.querySelector(".ed-foot small")?.textContent || ""), title: clean(document.querySelector(".ed-head strong")?.textContent || "")};
}

/* ---------- comparing ---------- */
const problems = [];
const fail = m => problems.push(m);
const squash = s => String(s).replace(/\s+/g, "");
/* the old site's emoji and symbol icons are replaced by drawn icons */
export const bare = s => String(s).replace(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2B00-\u2BFF\uFE0F☰×]/gu, "").replace(/\s+/g, " ").trim();
function same(what, got, want) {
  if (JSON.stringify(got) === JSON.stringify(want)) return;
  if (Array.isArray(want) && Array.isArray(got)) {
    const n = Math.max(want.length, got.length);
    if (want.length !== got.length) fail(`${what}: expected ${want.length} entries, found ${got.length}`);
    const has = new Set(got.map(x => JSON.stringify(x))), wanted = new Set(want.map(x => JSON.stringify(x)));
    want.forEach(x => { if (!has.has(JSON.stringify(x))) fail(`${what}: MISSING ${JSON.stringify(x).slice(0, 220)}`); });
    got.forEach(x => { if (!wanted.has(JSON.stringify(x))) fail(`${what}: UNEXPECTED ${JSON.stringify(x).slice(0, 220)}`); });
    if (want.length === got.length && want.every(x => has.has(JSON.stringify(x))) && n) fail(`${what}: order differs`);
    return;
  }
  if (want && typeof want === "object" && got && typeof got === "object") {
    for (const k of new Set([...Object.keys(want), ...Object.keys(got)])) same(`${what}.${k}`, got[k], want[k]);
    return;
  }
  fail(`${what}: expected ${JSON.stringify(want)?.slice(0, 220)}, found ${JSON.stringify(got)?.slice(0, 220)}`);
}

/* The old site's record plus the changes the owner approved since. Whole strings only. */
export function withApproved(inv, ok) {
  const out = JSON.parse(JSON.stringify(inv)), used = new Set();
  for (const lang of ["en", "ms"]) {
    const map = ok.text[lang];
    const swap = v => {
      if (typeof v === "string") { if (Object.hasOwn(map, v)) { used.add(lang + v); return map[v]; } return v; }
      if (v && typeof v === "object") for (const k in v) v[k] = swap(v[k]);
      return v;
    };
    swap(out.pages[lang]);
    for (const from in map) if (!used.has(lang + from)) fail("approved-changes: nothing in the inventory reads " + JSON.stringify(from));
  }
  for (const en of ok.translations.remove) delete out.translations[en];
  Object.assign(out.translations, ok.translations.add);
  return out;
}
/* No em dash in anything a visitor can see or hear (editor-only text does not count). */
function visibleDashes() {
  const hit = [], bad = s => typeof s === "string" && s.includes("\u2014");
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n; (n = walk.nextNode());) if (!n.parentElement.closest("script,style,template,.ed-ui") && bad(n.nodeValue)) hit.push(n.nodeValue.trim());
  for (const e of document.querySelectorAll("body *")) if (!e.closest(".ed-ui,template")) {
    for (const a of ["aria-label", "alt", "title", "placeholder", "data-wa"]) if (bad(e.getAttribute(a))) hit.push(a + "=" + e.getAttribute(a));
    for (const p of ["::before", "::after"]) { const c = getComputedStyle(e, p).content; if (bad(c)) hit.push(p + " " + c); }
  }
  for (const s of [document.title, document.querySelector('meta[name="description"]')?.content, ...[...document.querySelectorAll('meta[property^="og:"],meta[name^="twitter:"]')].map(m => m.content)]) if (bad(s)) hit.push("head: " + s);
  for (const a of document.querySelectorAll('a[href*="wa.me"]')) if (bad(decodeURIComponent(a.href))) hit.push("WhatsApp message: " + decodeURIComponent(a.href));
  return [...new Set(hit)];
}

/* ---------- checks that only need the file ---------- */
function sourceChecks(html, inv) {
  for (const gone of ["loadEstimate", "lp-pick", "estimateLoad", "isPicked", "em:load", "Tap a washer price"])
    if (html.includes(gone)) fail("left over from the removed load calculator: " + gone);
  if (/farullah159-cp/i.test(html)) fail("the old account name farullah159-cp appears in the page");
  const a = html.indexOf("const companyDetails"), z = html.indexOf("/* ======================= END OF BUSINESS SETTINGS");
  if (a < 0 || z < 0) fail("source: BUSINESS SETTINGS block not found");
  else {
    const data = new Function(html.slice(a, z) + "return {companyDetails,laundryPrices,menuItems,parcelPrices,personalShoppingFees,parcelButtons,images,menuNotes};")();
    /* new since the old site: one optional photo per menu category, checked separately below */
    if (!data.images.menu || typeof data.images.menu !== "object") fail("source: images.menu setting is missing");
    delete data.images.menu;
    same("data", data, inv.data);
  }
  const m = html.match(/const MS_TXT=(\{[\s\S]*?\n\});/);
  if (!m) fail("source: translation table MS_TXT not found");
  else {
    const t = new Function("return " + m[1])();
    for (const [en, ms] of Object.entries(inv.translations))
      if (t[en] !== ms) fail(`translation changed or missing: ${JSON.stringify(en)} -> ${JSON.stringify(t[en])} (expected ${JSON.stringify(ms)})`);
  }
  return html;
}

function statusChecks(html) {
  const a = html.indexOf("const DAY_NAMES="), z = html.indexOf("function renderStatus");
  if (a < 0 || z < 0) { fail("status: logic not found"); return 0; }
  const {openStatus} = new Function(html.slice(a, z) + "return {parseHours,openStatus};")();
  const L = "24 hours, 7 days a week (closed Fridays 12:00 PM – 2:00 PM)", F = "8:00 AM – 4:00 PM";
  const at = (day, time) => new Date(`2026-12-${day}T${time}:00+08:00`);   // 25th is a Friday, 23rd a Wednesday
  const cases = [
    [L, "25", "11:59", "open"], [L, "25", "12:00", "closed"], [L, "25", "13:59", "closed"], [L, "25", "14:00", "open"],
    [L, "23", "12:00", "open"], [L, "23", "00:00", "open"],
    [F, "23", "07:59", "closed"], [F, "23", "08:00", "open"], [F, "23", "15:59", "open"], [F, "23", "16:00", "closed"],
    ["Ask us on WhatsApp", "23", "10:00", null], ["", "23", "10:00", null], ["Mon-Sat 8:00 AM – 4:00 PM", "23", "10:00", null],
    ["8:00 AM – 4:00 PM, later on Fridays", "23", "10:00", null], ["8 – 4", "23", "10:00", null],
    ["8:00 AM – 4:00 PM (closed Fridays)", "25", "10:00", "closed"], ["24/7", "25", "12:30", "open"]
  ];
  for (const [text, day, time, want] of cases) {
    const got = openStatus(text, at(day, time));
    if (got !== want) fail(`status: ${JSON.stringify(text)} on Dec ${day} ${time} Brunei: expected ${want}, got ${got}`);
  }
  return cases.length;
}

/* ---------- checks on the rendered page ---------- */
function newStructured() {
  const t = e => e ? e.textContent.replace(/\s+/g, " ").trim() : "";
  const rows = sel => [...document.querySelectorAll(sel)].map(tr => [...tr.children].map(c => t(c)));
  const chip = c => [...document.querySelectorAll("#menuFilters .chip")].find(b => b.dataset.cat === c);
  const filters = [...document.querySelectorAll("#menuFilters .chip")].map(b => t(b));
  const selected = t(document.querySelector('#menuFilters .chip[aria-pressed="true"]'));
  const notes = {};
  for (const c of [...document.querySelectorAll("#menuFilters .chip")].map(b => b.dataset.cat)) {
    chip(c).click();
    notes[c] = [...document.querySelectorAll("#menuExtra .menu-note")].map(t);
  }
  chip("All")?.click();
  const menu = [...document.querySelectorAll("#foodMenu .menu-item")].map(li => ({
    name: t(li.querySelector(".mi-name")), desc: t(li.querySelector(".mi-desc")),
    price: t(li.querySelector(".mi-price,.mi-pending")), badge: t(li.querySelector(".badge-off"))}));
  return {filters, selected, notes, menu,
    washer: rows(".lp-washer .lp-table tr"), dryer: rows(".lp-dryer .lp-table tr"),
    laundryHeads: [...document.querySelectorAll(".lp h3")].map(t),
    laundryFoot: [t(document.querySelector(".lp-free")), t(document.querySelector(".lp-unit"))],
    parcel: rows("#parcelPriceList tr"), shopping: rows("#shoppingFeeList tr")};
}

/* The hero's opening line and two buttons: the home screen or, on short windows, the top of About. Once, never twice. */
function movedOnce(lang, got, inv, rules, where) {
  const texts = rules.movesToAboutOnShortWindows.map(en => lang === "ms" ? inv.translations[en] : en);
  const full = squash(bare(got.home.full + " " + got.about.full));
  for (const t of texts) {
    const n = full.split(squash(t)).length - 1;
    if (n !== 1) fail(`${lang} ${where}: ${JSON.stringify(t.slice(0, 60))} appears ${n} times in home + about (must be exactly 1)`);
  }
  for (const [href, i] of [["#businesses", 1], ["#contact", 2]]) {
    const n = [...got.home.links, ...got.about.links].filter(x => x.href === href && squash(x.text).includes(squash(texts[i]))).length;
    if (n !== 1) fail(`${lang} ${where}: button ${JSON.stringify(texts[i])} to ${href} found ${n} times (must be exactly 1)`);
  }
  return texts;
}

async function renderedChecks(file, inv, rules) {
  const b = await launch();
  const url = q => pathToFileURL(file).href + q;
  try {
    await b.width(1280, 800);
    for (const lang of ["en", "ms"]) {
      await b.goto(url("?lang=" + lang));
      await b.run(() => localStorage.clear());
      await b.goto(url("?lang=" + lang));
      const want = inv.pages[lang];
      const meta = await b.run(collectMeta);
      same(`${lang} meta`, meta, {...want.meta, favicon: readFileSync(join(HERE, "icon.txt"), "utf8").trim(), logo: readFileSync(join(HERE, "logo.txt"), "utf8").trim()});
      const got = await b.run(collectScopes, SECTIONS);
      const moved = movedOnce(lang, got, inv, rules, "1280x800");
      for (const [name, w] of Object.entries(want.scopes)) {
        const g = got[name], full = squash(bare(g.full));
        for (const s of w.text) if (!(name === "home" && moved.includes(s)) && !full.includes(squash(s))) fail(`${lang} ${name}: missing text ${JSON.stringify(s)}`);
        for (const l of w.links) {
          if (name === "home" && l.parts.some(p => moved.includes(p))) continue;
          const at = g.links.filter(x => x.href === l.href);
          if (!at.length) fail(`${lang} ${name}: missing link to ${l.href} ${JSON.stringify(l.parts.join(" | "))}`);
          else if (!at.some(x => l.parts.every(p => squash(x.text).includes(squash(p)))))
            fail(`${lang} ${name}: link to ${l.href} lacks label ${JSON.stringify(l.parts.join(" | "))} (found ${JSON.stringify(at.map(x => x.text))})`);
        }
        /* the food picture's label may describe the new drawing, but the picture still needs one */
        if (g.labels.length < w.labels.length) fail(`${lang} ${name}: ${w.labels.length} pictures/controls had a label, now ${g.labels.length} (one each expected, the food picture included)`);
        for (const s of w.labels) {
          if (rules.relabelled.includes(s)) continue;
          /* the owner asked for headings that stay visible instead of a menu button */
          if (name === "header" && rules.menuButtonReplacedByHeadingsRow.includes(s)) continue;
          const alt = inv.translations[s];
          if (!g.labels.includes(s) && !(alt && g.labels.includes(alt))) fail(`${lang} ${name}: missing image/control label ${JSON.stringify(s)}`);
        }
      }
      const s = await b.run(newStructured), w = want.structured;
      /* every menu category open, and empty prices shown, before looking for em dashes */
      for (const d of await b.run(visibleDashes)) fail(`${lang}: em dash in visible text: ${d.slice(0, 120)}`);
      const empty = await b.run(() => { const r = laundryPrices.washer.rows[0], d = laundryPrices.dryer.rows[0], keep = [r.prices[0], d.price, d.extraPrice];
        r.prices[0] = null; d.price = null; d.extraPrice = null; render(); applyStatic();
        const out = document.getElementById("laundryPriceList").textContent; [r.prices[0], d.price, d.extraPrice] = keep; render(); applyStatic();
        return out; });
      if (empty.includes("\u2014")) fail(`${lang}: an empty laundry price shows an em dash`);
      if (empty.split(inv.translations && lang === "ms" ? inv.translations["Price to be confirmed"] : "Price to be confirmed").length - 1 !== 3) fail(`${lang}: empty laundry prices should read "Price to be confirmed"`);
      same(`${lang} menu filters`, s.filters, w.filters);
      same(`${lang} first filter`, s.selected, w.selected);
      same(`${lang} menu item`, s.menu, w.menu);
      same(`${lang} menu notes`, s.notes, w.notes);
      same(`${lang} washer table`, s.washer, w.washer);
      same(`${lang} dryer table`, s.dryer, w.dryer);
      same(`${lang} laundry headings`, s.laundryHeads, w.laundryHeads);
      same(`${lang} laundry notes`, s.laundryFoot.map(bare), w.laundryFoot);
      same(`${lang} parcel charges`, s.parcel, w.parcel);
      same(`${lang} shopping fees`, s.shopping, w.shopping);
      const extra = await b.run(() => ({
        /* every menu category shows its own illustration */
        art: [...document.querySelectorAll("#menuFilters .chip")].map(c => c.dataset.cat).filter(c => c !== "All").map(cat => {
          [...document.querySelectorAll("#menuFilters .chip")].find(c => c.dataset.cat === cat).click();
          const box = document.getElementById("menuArt"), pic = box.querySelector("svg,img,picture") || [...box.querySelectorAll("*")].find(e => getComputedStyle(e).backgroundImage.includes("url(") && e.getBoundingClientRect().width > 20);
          return {cat, mode: box.dataset.art, shown: !!pic, mark: pic ? box.innerHTML.length + ":" + box.innerHTML.replace(/ alt="[^"]*"/g, "").slice(-160) : ""};
        })}));
      const calc = await b.run(() => document.querySelectorAll("#loadEstimate, .lp-pick, #laundryPriceList button, #laundryPriceList [aria-pressed]").length);
      if (calc) fail(`${lang}: the laundry load calculator or price buttons are still on the page (${calc} elements)`);
      for (const a of extra.art) if (!a.shown || a.mode !== "art") fail(`${lang}: no illustration for menu category ${a.cat} (menu-${a.cat.toLowerCase().replace(/[^a-z0-9]+/g, "-")})`);
      const marks = extra.art.filter(a => a.shown).map(a => a.mark);
      if (new Set(marks).size !== marks.length) fail(`${lang}: two menu categories share one illustration`);
      /* narrow phone: nothing may push the page sideways */
      await b.width(360); await b.goto(url("?lang=" + lang));
      const wide = await b.run(() => { document.querySelector('#menuFilters [data-cat="All"]')?.click(); return document.documentElement.scrollWidth - 360; });
      if (wide > 0) fail(`${lang}: page is ${wide}px too wide on a 360px phone`);
      await b.width(1366, 600); await b.goto(url("?lang=" + lang));
      movedOnce(lang, await b.run(collectScopes, SECTIONS), inv, rules, "1366x600");
      await b.width(360, 640); await b.goto(url("?lang=" + lang));
      movedOnce(lang, await b.run(collectScopes, SECTIONS), inv, rules, "360x640");
      await b.width(1280, 800); await b.goto(url("?lang=" + lang));
      /* the menu opens on the first category with the owner's photo, else on the first category */
      const start = await b.run(() => { const open = () => { menuFilter = null; renderMenu(); return document.querySelector('#menuFilters [aria-pressed="true"]').dataset.cat; };
        images.menu = {}; const none = open(); const c = document.createElement("canvas"); images.menu = {Burger: c.toDataURL("image/jpeg")}; const withPhoto = open(); images.menu = {}; open(); return {none, withPhoto}; });
      same(`${lang} menu opening category`, start, {none: inv.data.menuItems[0].category, withPhoto: "Burger"});
    }
    await parcelRoute(b, url);

    /* the built-in editor, and the file it saves */
    await b.goto(url("?edit"));
    await b.run(() => localStorage.clear());
    await b.goto(url("?edit"));
    const ed = await b.run(collectEditor);
    const trimIcons = o => JSON.parse(JSON.stringify(o), (k, v) => typeof v === "string" && k !== "values" ? (["▲", "▼"].includes(v) ? v : bare(v)) : v);
    const cats = [...new Set(inv.data.menuItems.map(i => i.category))];
    const pics = ed.tabs.Pictures;
    same("editor menu photo fields", pics.fields.filter(x => / — menu photo$/.test(x)), cats.map(c => c + " — menu photo"));
    same("editor menu photo buttons", pics.buttons.filter(x => x === "Remove photo").length, cats.length);
    pics.fields = pics.fields.filter(x => !/ — menu photo$/.test(x));
    pics.buttons = pics.buttons.filter(x => x !== "Remove photo");
    pics.headings = pics.headings.filter(x => x !== "Menu photos");
    same("editor", trimIcons(ed), trimIcons(inv.editor));
    await photoChecks(b, url);
    await b.goto(url("?edit"));
    await b.run(() => localStorage.clear());
    await b.goto(url("?edit"));
    const saved = await b.run(() => {
      EDITED.clear();
      document.querySelector("#edBody input[type=checkbox]"); menuItems[0].price = 1.25; render(); saveDraft();
      setTextEdit(true);
      const h = document.querySelector("#about h2[contenteditable]");
      if (h) { h.textContent = "Checker edited heading"; h.dispatchEvent(new Event("input", {bubbles: true})); }
      const out = buildSaveFile(); localStorage.clear(); return {out, edited: !!h};
    });
    if (!saved.edited) fail("editor: the About heading cannot be edited directly");
    const copy = join(tmpdir(), "em-saved-" + process.pid + ".html");
    writeFileSync(copy, saved.out);
    try {
      const before = b.errors.length;
      await b.goto(pathToFileURL(copy).href + "?lang=en");
      const r = await b.run(() => {
        document.querySelector('#menuFilters [data-cat="All"]')?.click();
        return {items: document.querySelectorAll("#foodMenu .menu-item").length, first: document.querySelector("#foodMenu .mi-price")?.textContent,
          forms: document.querySelectorAll("#parcelButtons a").length, heading: document.querySelector("#about h2")?.textContent,
          edOn: /ed-(on|open|text)/.test(document.body.className), editable: document.querySelectorAll("[contenteditable]").length,
          scripts: document.querySelectorAll("body script").length, templates: document.querySelectorAll("template").length};
      });
      const orig = await (async () => { await b.goto(url("?lang=en")); return b.run(() => ({scripts: document.querySelectorAll("body script").length, templates: document.querySelectorAll("template").length})); })();
      same("saved file", r, {items: inv.data.menuItems.length, first: "BND 1.25", forms: inv.data.parcelButtons.length,
        heading: saved.edited ? "Checker edited heading" : r.heading, edOn: false, editable: 0, ...orig});
      if (b.errors.length > before) fail("saved file: script errors");
      await b.goto(pathToFileURL(copy).href + "?edit");
      if (!await b.run(() => document.body.classList.contains("ed-on") && !!document.querySelector("#edBody .ed-tabs"))) fail("saved file: editor does not open again");
    } finally { rmSync(copy, {force: true}); }
    [...new Set(b.errors)].forEach(e => fail("script error: " + e.split("\n")[0]));
  } finally { await b.close(); }
}

/* ---------- the owner's category photos ---------- */
async function photoChecks(b, url) {
  await b.goto(url("?edit")); await b.run(() => localStorage.clear()); await b.goto(url("?edit"));
  /* upload a 2000x1000 picture for Burger through the editor's own file box */
  const up = await b.run(async () => {
    const body = document.getElementById("edBody");
    [...body.querySelectorAll(".ed-tabs button")].find(x => x.textContent === "Pictures").click();
    const c = document.createElement("canvas"); c.width = 2000; c.height = 1000; c.getContext("2d").fillRect(0, 0, 900, 900);
    const blob = await new Promise(r => c.toBlob(r));
    const field = [...body.querySelectorAll(".ed-f")].find(x => x.querySelector("span")?.textContent === "Burger — menu photo");
    const input = field.querySelector("input[type=file]"), dt = new DataTransfer();
    dt.items.add(new File([blob], "burger.png", {type: "image/png"})); input.files = dt.files; input.dispatchEvent(new Event("change"));
    for (let i = 0; i < 40 && !images.menu.Burger; i++) await new Promise(r => setTimeout(r, 50));
    const size = await new Promise(r => { const im = new Image(); im.onload = () => r([im.width, im.height]); im.onerror = () => r(null); im.src = images.menu.Burger || ""; });
    return {type: (images.menu.Burger || "").slice(0, 23), size, inDraft: !!JSON.parse(localStorage.getItem("eratmenda_draft_v5")).images.menu.Burger};
  });
  same("menu photo upload", up, {type: "data:image/jpeg;base64,", size: [1200, 600], inDraft: true});
  const shown = () => b.run(() => ["Burger", "Lamb", "Drinks"].map(cat => {
    document.querySelector('#menuFilters [data-cat="' + cat + '"]').click();
    const box = document.getElementById("menuArt"), img = box.querySelector("img.menu-photo");
    return {cat, mode: box.dataset.art, alt: img ? img.alt : null};
  }));
  const want = [{cat: "Burger", mode: "photo", alt: "Burger"}, {cat: "Lamb", mode: "art", alt: null}];
  const removed = await b.run(() => {
    const keep = images.menu.Burger;
    const show = () => { document.querySelector('#menuFilters [data-cat="Burger"]').click(); const box = document.getElementById("menuArt");
      return {mode: box.dataset.art, photo: !!box.querySelector("img.menu-photo"), picture: !!box.querySelector("svg,img,picture") || [...box.querySelectorAll("*")].some(e => getComputedStyle(e).backgroundImage.includes("url(") && e.getBoundingClientRect().width > 20)}; };
    const withPhoto = show();
    const body = document.getElementById("edBody"); [...body.querySelectorAll(".ed-tabs button")].find(x => x.textContent === "Pictures").click();
    [...body.querySelectorAll(".ed-f")].find(x => x.querySelector("span")?.textContent === "Burger — menu photo").querySelector("button").click();
    const after = show(); images.menu.Burger = keep; render(); saveDraft(); return {withPhoto, after};
  });
  same("menu photo replaces the illustration; removing it brings the illustration back", removed,
    {withPhoto: {mode: "photo", photo: true, picture: true}, after: {mode: "art", photo: false, picture: true}});
  same("menu photo shown", (await shown()).slice(0, 2), want);
  await b.goto(url("?edit"));
  same("menu photo after reloading the draft", (await shown()).slice(0, 2), want);
  /* a draft made before photos existed */
  await b.run(() => { const d = JSON.parse(localStorage.getItem("eratmenda_draft_v5")); delete d.images.menu; d.menuItems[0].name = "Old draft item"; localStorage.setItem("eratmenda_draft_v5", JSON.stringify(d)); });
  await b.goto(url("?edit"));
  same("old draft without menu photos", await b.run(() => ({item: menuItems[0].name, menu: images.menu, mode: document.getElementById("menuArt").dataset.art === "photo"})), {item: "Old draft item", menu: {}, mode: false});
  /* saved file keeps the photo; a renamed category drops it */
  const out = await b.run(() => {
    const data = document.createElement("canvas").toDataURL("image/jpeg");
    images.menu.Burger = data; images.menu.Gone = data; render(); const file = buildSaveFile();
    menuItems.filter(i => i.category === "Burger").forEach(i => i.category = "Burgers"); render();
    document.querySelector('#menuFilters [data-cat="Burgers"]').click();
    const renamed = document.getElementById("menuArt").dataset.art, after = buildSaveFile();
    localStorage.clear(); return {file, data, renamed, gone: file.includes('"Gone"'), stale: after.includes('"Burger": "data:')};
  });
  if (out.renamed === "photo") fail("menu photo: a renamed category still shows the old photo");
  if (out.gone || out.stale) fail("menu photo: saved file keeps photos of categories that no longer exist");
  const copy = join(tmpdir(), "em-photo-" + process.pid + ".html");
  writeFileSync(copy, out.file);
  try {
    for (const lang of ["en", "ms"]) {
      await b.goto(pathToFileURL(copy).href + "?lang=" + lang);
      same("menu photo in the saved file (" + lang + ")", await b.run(data => {
        document.querySelector('#menuFilters [data-cat="Burger"]').click();
        const img = document.querySelector("#menuArt img.menu-photo"); return {same: img?.getAttribute("src") === data, alt: img?.alt};
      }, out.data), {same: true, alt: "Burger"});
    }
  } finally { rmSync(copy, {force: true}); }
}

/* ---------- no banned pictures (the lamb photo) anywhere in the website folder ---------- */
/* a 16x16 colour thumbnail: still matches after re-saving or resizing (not after heavy cropping) */
export function pictureSignature(src) {
  return new Promise(done => { const im = new Image(); im.onload = () => { const c = document.createElement("canvas"); c.width = c.height = 16;
    const x = c.getContext("2d"); x.drawImage(im, 0, 0, 16, 16); done([...x.getImageData(0, 0, 16, 16).data].filter((v, i) => i % 4 !== 3)); };
    im.onerror = () => done(null); im.src = src; });
}
/* The parcel follows the scroll to the middle between the two collection points, and back; a tap sends it to the chosen one. */
async function parcelRoute(b, url) {
  for (const [w, h] of [[1280, 800], [390, 844]]) {
    await b.width(w, h); await b.goto(url("?lang=en"));
    const r = await b.run(async () => {
      const q = s => document.querySelector(s), box = e => e.getBoundingClientRect();
      const wait = ms => new Promise(d => setTimeout(d, ms));
      /* half a second, and then two drawn frames: on a busy PC the box is only moved once the page has been drawn */
      const frame = () => new Promise(d => requestAnimationFrame(d));
      const go = async y => { scrollTo({top: y, behavior: "instant"}); await wait(500); await frame(); await frame(); };
      const mid = e => ({x: box(e).left + box(e).width / 2, y: box(e).top + box(e).height / 2});
      const card = k => q('.collect-card[data-point="' + k + '"]');
      const read = () => ({p: mid(q("#routeParcel")), size: box(q("#routeParcel")).height, shop: mid(q(".stop-shop i")), miri: mid(q(".stop-miri i")), t: mid(card("telisai")), k: mid(card("keramut"))});
      const routeTop = box(q("#route")).top + scrollY, cardsMid = (mid(card("telisai")).y + mid(card("keramut")).y) / 2 + scrollY;
      await go(routeTop - innerHeight * .9); const start = read();
      await go(cardsMid - innerHeight * .3); const down = read();
      await go(routeTop - innerHeight * .9); const back = read();
      await go(cardsMid - innerHeight * .5);
      const tapped = {};
      for (const k of ["keramut", "telisai"]) { card(k).click(); await wait(1700);
        const c = box(card(k)); tapped[k] = {...read(), top: c.top, bottom: c.bottom}; }
      return {motion: document.documentElement.classList.contains("mo"), start, down, back, tapped};
    });
    const where = `parcel route ${w}x${h}`;
    if (!r.motion) { fail(where + ": motion is off in the test browser, route not tested"); continue; }
    const near = (a, b2, limit) => Math.hypot(a.x - b2.x, a.y - b2.y) <= limit, n = Math.round;
    const d = r.down, target = (d.t.y + d.k.y) / 2;
    if (Math.abs(d.p.y - target) > d.size * .75) fail(`${where}: after scrolling down the box is ${n(d.p.y - target)}px from the middle between Telisai and Keramut (box is ${n(d.size)}px)`);
    if (w > 900 && d.p.x < d.miri.x - d.size) fail(where + ": after scrolling down the box has not reached Miri or beyond");
    if (!near(r.start.p, r.start.shop, r.start.size * 1.5)) fail(where + ": before scrolling into the route the box is not at the online shop");
    if (!near(r.back.p, r.back.shop, r.back.size * 1.5)) fail(where + ": scrolling back up does not bring the box back");
    for (const [k, t] of Object.entries(r.tapped)) {
      const own = k === "telisai" ? t.t : t.k, other = k === "telisai" ? t.k : t.t;
      if (t.p.y < t.top - t.size || t.p.y > t.bottom + t.size * .5 || Math.abs(t.p.y - own.y) >= Math.abs(t.p.y - other.y))
        fail(`${where}: tapping ${k} does not send the box to its card (box y ${n(t.p.y)}, card ${n(t.top)} to ${n(t.bottom)})`);
    }
  }
}

async function bannedPictures(file, rules) {
  const root = join(HERE, ".."), banned = rules.bannedPictures, found = [], pictures = new Map();
  const add = (buf, type, where) => { const sha = createHash("sha1").update(buf).digest("hex");
    if (banned.sha1.includes(sha)) fail("banned picture (lamb photo) in " + where);
    else if (!pictures.has(sha)) pictures.set(sha, {where, src: `data:image/${type};base64,${buf.toString("base64")}`}); };
  const walk = dir => readdirSync(dir, {withFileTypes: true}).forEach(e => {
    if (e.name === ".git") return;
    const p = join(dir, e.name); if (e.isDirectory()) return walk(p); found.push(p);
  });
  walk(root); if (!found.includes(file)) found.push(file);
  for (const p of found) {
    const name = relative(root, p);
    if (/lamb[ _-]?chop/i.test(p)) fail("banned picture by name: " + name);
    const ext = (p.match(/\.(webp|jpe?g|png)$/i) || [])[1];
    if (ext) add(readFileSync(p), ext.toLowerCase().replace("jpg", "jpeg"), name);
    else if (/\.(html|css|js|svg|json|txt)$/i.test(p))
      for (const m of readFileSync(p, "utf8").matchAll(/data:image\/(webp|jpeg|png);base64,([A-Za-z0-9+\/]{200,}={0,2})/g)) add(Buffer.from(m[2], "base64"), m[1], "a picture inside " + name);
  }
  const b = await launch();
  try {
    for (const {where, src} of pictures.values()) {
      const s = await b.run(pictureSignature, src);
      if (s && banned.signatures.some(ref => ref.reduce((a, v, i) => a + Math.abs(v - s[i]), 0) / ref.length < 12)) fail("picture looks like the banned lamb photo: " + where);
    }
  } finally { await b.close(); }
  return pictures.size;
}

/* ---------- main ---------- */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), noBrowser = args.includes("--no-browser");
    const file = resolve(args.find(a => !a.startsWith("--")) || join(HERE, "..", "index.html"));
    const approved = JSON.parse(readFileSync(join(HERE, "approved-changes.json"), "utf8"));
    const inv = withApproved(JSON.parse(readFileSync(join(HERE, "inventory.json"), "utf8")), approved);
    const html = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const bytes = statSync(file).size, size = (bytes / 1048576).toFixed(2) + " MB";
    console.log("page size: " + size);
    if (bytes > 1.5 * 1048576) console.log("WARNING: page is " + size + ", over 1.5 MB");
    if (!html.toLowerCase().includes(approved.rules.eatPictureGround)) fail("the food ground colour " + approved.rules.eatPictureGround + " is not in the page");
    if (!html.includes('rel="canonical" href="' + approved.rules.siteAddress + '"')) fail("canonical address is not " + approved.rules.siteAddress);
    sourceChecks(html, inv);
    const n = statusChecks(html);
    if (noBrowser) console.log("NOTE: rendered checks skipped (--no-browser)");
    else if (!existsSync(CHROME)) fail("Chrome not found, rendered checks not run: " + CHROME);
    else {
      console.log("pictures compared with the banned lamb photo: " + await bannedPictures(file, approved.rules));
      await renderedChecks(file, inv, approved.rules);
    }
    problems.forEach(p => console.log("x " + p));
    console.log(`${problems.length ? "FAILED: " + problems.length + " problem(s)" : "OK: nothing missing or changed"} — ${inv.data.menuItems.length} menu items, ${Object.keys(inv.translations).length} translation pairs, ${n} status cases  (${file})`);
    process.exitCode = problems.length ? 1 : 0;
  } catch (e) { console.error("check could not run: " + e.stack); process.exitCode = 2; }
}
