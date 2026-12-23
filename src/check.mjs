// Checks the built ../index.html against inventory.json (the stock-take of the old site).
// Run: node src/check.mjs [file.html] [--no-browser]     Node 22+, no dependencies; rendered checks use installed Chrome.
// Exit code 0 = nothing missing or changed, 1 = something is, 2 = the check itself could not run.
import {spawn} from "node:child_process";
import {readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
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
    async width(w) { await send("Emulation.setDeviceMetricsOverride", {width: w, height: 800, deviceScaleFactor: 1, mobile: w < 700}); },
    async close() {
      try { await Promise.race([send("Browser.close"), sleep(3000)]); } catch {}
      ws.close(); await sleep(400); child.kill();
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
  const STRUCTURED = "#laundryPriceList,#loadEstimate,#foodMenu,#menuFilters,#menuExtra,#menuArt,#parcelPriceList,#shoppingFeeList,#statusLaundry,#statusFood";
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

/* ---------- checks that only need the file ---------- */
function sourceChecks(html, inv) {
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

async function renderedChecks(file, inv) {
  const b = await launch();
  const url = q => pathToFileURL(file).href + q;
  try {
    for (const lang of ["en", "ms"]) {
      await b.goto(url("?lang=" + lang));
      await b.run(() => localStorage.clear());
      await b.goto(url("?lang=" + lang));
      const want = inv.pages[lang];
      const meta = await b.run(collectMeta);
      same(`${lang} meta`, meta, {...want.meta, favicon: readFileSync(join(HERE, "icon.txt"), "utf8").trim(), logo: readFileSync(join(HERE, "logo.txt"), "utf8").trim()});
      const got = await b.run(collectScopes, SECTIONS);
      for (const [name, w] of Object.entries(want.scopes)) {
        const g = got[name], full = squash(bare(g.full));
        for (const s of w.text) if (!full.includes(squash(s))) fail(`${lang} ${name}: missing text ${JSON.stringify(s)}`);
        for (const l of w.links) {
          const at = g.links.filter(x => x.href === l.href);
          if (!at.length) fail(`${lang} ${name}: missing link to ${l.href} ${JSON.stringify(l.parts.join(" | "))}`);
          else if (!at.some(x => l.parts.every(p => squash(x.text).includes(squash(p)))))
            fail(`${lang} ${name}: link to ${l.href} lacks label ${JSON.stringify(l.parts.join(" | "))} (found ${JSON.stringify(at.map(x => x.text))})`);
        }
        for (const s of w.labels) {
          const alt = inv.translations[s];
          if (!g.labels.includes(s) && !(alt && g.labels.includes(alt))) fail(`${lang} ${name}: missing image/control label ${JSON.stringify(s)}`);
        }
      }
      const s = await b.run(newStructured), w = want.structured;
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
        estimate: (() => { document.querySelector('.lp-pick[data-kind="washer"][data-row="0"][data-col="1"]')?.click();
          document.querySelector('.lp-pick[data-kind="dryer"][data-row="1"]')?.click();
          document.querySelector('#loadEstimate [data-step="1"]')?.click();
          return document.querySelector("#loadEstimate .est-total strong")?.textContent; })(),
        /* Only Lamb has a photo for now; other categories may be empty, but art that exists must still be shown. */
        art: (() => {
          const has = e => !!e && !!e.querySelector("svg,img,picture");
          const mode = () => document.getElementById("menuArt").dataset.art;
          const slugs = [...document.querySelectorAll("#menuFilters .chip")].map(b => b.dataset.cat);
          return slugs.map(cat => {
            [...document.querySelectorAll("#menuFilters .chip")].find(b => b.dataset.cat === cat).click();
            const slug = cat.toLowerCase().replace(/[^a-z0-9]+/g, "-");
            const tpl = document.getElementById("art-menu-" + slug) || null;
            const fallback = document.getElementById("art-menu-all");
            const src = tpl && tpl.innerHTML.trim() ? tpl : fallback;
            return {cat, mode: mode(), shown: has(document.getElementById("menuArt")), expected: cat === "Lamb" || (!!src && has(src.content))};
          });
        })()}));
      if (extra.estimate !== "$8.00") fail(`${lang} load estimate: 14kg warm + 20kg dryer + one extra should be $8.00, got ${extra.estimate}`);
      if (!extra.art.some(a => a.cat === "Lamb")) fail(`${lang}: Lamb category not found`);
      for (const a of extra.art) if (a.mode !== (a.shown ? "art" : "none")) fail(`${lang}: #menuArt data-art is ${a.mode} for ${a.cat}`);
      for (const a of extra.art) if (a.expected && !a.shown) fail(`${lang}: no picture in #menuArt for ${a.cat}`);
      /* narrow phone: nothing may push the page sideways */
      await b.width(360); await b.goto(url("?lang=" + lang));
      const wide = await b.run(() => { document.querySelector('#menuFilters [data-cat="All"]')?.click(); return document.documentElement.scrollWidth - 360; });
      if (wide > 0) fail(`${lang}: page is ${wide}px too wide on a 360px phone`);
      await b.width(1280);
    }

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

/* ---------- main ---------- */
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2), noBrowser = args.includes("--no-browser");
    const file = resolve(args.find(a => !a.startsWith("--")) || join(HERE, "..", "index.html"));
    const inv = JSON.parse(readFileSync(join(HERE, "inventory.json"), "utf8"));
    const html = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    const bytes = statSync(file).size, size = (bytes / 1048576).toFixed(2) + " MB";
    console.log("page size: " + size);
    if (bytes > 1.5 * 1048576) console.log("WARNING: page is " + size + ", over 1.5 MB");
    sourceChecks(html, inv);
    const n = statusChecks(html);
    if (noBrowser) console.log("NOTE: rendered checks skipped (--no-browser)");
    else if (!existsSync(CHROME)) fail("Chrome not found, rendered checks not run: " + CHROME);
    else await renderedChecks(file, inv);
    problems.forEach(p => console.log("x " + p));
    console.log(`${problems.length ? "FAILED: " + problems.length + " problem(s)" : "OK: nothing missing or changed"} — ${inv.data.menuItems.length} menu items, ${Object.keys(inv.translations).length} translation pairs, ${n} status cases  (${file})`);
    process.exitCode = problems.length ? 1 : 0;
  } catch (e) { console.error("check could not run: " + e.stack); process.exitCode = 2; }
}
