// Security tests for the built ../index.html. Run: node src/security.mjs [file.html]   (exit 1 if any test fails)
import {writeFileSync, rmSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {launch} from "./check.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const file = resolve(process.argv[2] || join(HERE, "..", "index.html"));
const url = q => pathToFileURL(file).href + q;
let passed = 0; const failed = [];
const test = (name, ok, detail = "") => ok ? passed++ : failed.push(name + (detail ? ": " + detail : ""));

const HOSTILE = [
  '"><img src=x onerror="window.__pwn=1">', "'><svg onload='window.__pwn=2'>", "</script><script>window.__pwn=3</script>",
  "javascript:window.__pwn=4", "/* ======================= END OF BUSINESS SETTINGS const companyDetails", "<!--<script>",
  "constructor", "__proto__", "$& $' {{APP}} ${x} `", "a@b.co?bcc=evil@example.com", "https://ok.example/\"onmouseover=\"window.__pwn=5"
];
/* what must be true of any rendered state */
const audit = () => ({
  pwn: window.__pwn || null,
  handlers: [...document.querySelectorAll("*")].filter(e => [...e.attributes].some(a => /^on/i.test(a.name)) && !e.matches('link[rel="stylesheet"]')).map(e => e.outerHTML.slice(0, 80)),
  badLinks: [...document.querySelectorAll("a[href]")].map(a => a.getAttribute("href")).filter(h => !/^(https?:\/\/|#|mailto:[^?]*$|tel:\+?\d+$)/i.test(h)),
  badRel: [...document.querySelectorAll('a[target="_blank"]')].filter(a => !/noopener/.test(a.rel) || !/noreferrer/.test(a.rel)).map(a => a.outerHTML.slice(0, 80)),
  badPictures: [...document.querySelectorAll("img[src]")].map(i => i.getAttribute("src")).filter(s => !/^data:image\/(png|jpeg|webp);base64,/.test(s)),
  violations: window.__csp || []
});
const clean = (name, a) => {
  test(name + ": no injected script ran", !a.pwn, "marker " + a.pwn);
  test(name + ": no injected event handlers", !a.handlers.length, a.handlers[0]);
  test(name + ": only web, page, mail and phone links", !a.badLinks.length, a.badLinks[0]);
  test(name + ': new-tab links have rel="noopener noreferrer"', !a.badRel.length, a.badRel[0]);
  test(name + ": only PNG/JPEG/WebP data pictures", !a.badPictures.length, a.badPictures[0]?.slice(0, 60));
  test(name + ": nothing blocked by the security policy", !a.violations.length, a.violations[0]);
};

const b = await launch();
const copy = join(tmpdir(), "em-sec-" + process.pid + ".html");
try {
  await b.send("Page.addScriptToEvaluateOnNewDocument", {source: "window.__csp=[];document.addEventListener('securitypolicyviolation',e=>{if(!/fonts\\.g/.test(e.blockedURI))window.__csp.push(e.violatedDirective+' '+e.blockedURI.slice(0,60))})"});
  const fresh = async q => { await b.goto(url("?edit")); await b.run(() => localStorage.clear()); await b.goto(url(q)); };

  /* the built page itself */
  const html = readFileSync(file, "utf8");
  const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/g) || [];
  test("policy: exactly one Content-Security-Policy tag", csp.length === 1, String(csp.length));
  for (const d of ["default-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'", "connect-src 'none'", "img-src 'self' data:"])
    test("policy contains " + d, (csp[0] || "").includes(d));
  test("referrer policy present", /<meta name="referrer" content="no-referrer">/.test(html));
  test("no new-tab link without noreferrer in the file", !/<a\b[^>]*target="_blank"(?![^>]*noreferrer)[^>]*>/.test(html.replace(/<script[\s\S]*?<\/script>/g, "")));

  for (const lang of ["en", "ms"]) { await fresh("?lang=" + lang); clean("visitor page (" + lang + ")", await b.run(audit)); }
  const blocked = await b.run(async () => {
    const seen = []; document.addEventListener("securitypolicyviolation", e => seen.push(e.violatedDirective));
    await fetch("https://example.com/x").catch(() => {});
    new Image().src = "https://example.com/x.png";
    const base = document.createElement("base"); base.href = "https://example.com/"; document.head.append(base);
    const o = document.createElement("object"); o.data = "https://example.com/x.swf"; document.body.append(o);
    await new Promise(r => setTimeout(r, 400)); base.remove(); o.remove(); return seen.join(" ");
  });
  for (const d of ["connect-src", "img-src", "base-uri", "object-src"]) test("policy really blocks " + d, blocked.includes(d), blocked);

  /* hostile input typed into every editor field, one hostile value per pass */
  for (const [n, value] of HOSTILE.entries()) {
    console.error("  ... hostile text " + (n + 1) + " of " + HOSTILE.length);
    await fresh("?edit");
    const count = await b.run(async value => {
      const body = () => document.getElementById("edBody");
      const tab = name => [...body().querySelectorAll(".ed-tabs button")].find(x => x.textContent === name).click();
      let typed = 0;
      for (const name of ["Company", "Pictures", "Laundry", "Food", "Parcel", "Contact"]) {
        tab(name);
        const total = body().querySelectorAll("input[type=text]").length;
        for (let i = 0; i < total; i++) {
          const input = body().querySelectorAll("input[type=text]")[i];
          if (!input) break;
          input.value = value; input.dispatchEvent(new Event("input", {bubbles: true})); typed++;
        }
      }
      document.querySelector('#menuFilters [data-cat="All"]')?.click();
      return typed;
    }, value);
    const label = "typed #" + (n + 1) + " " + JSON.stringify(value.slice(0, 24));
    test(label + ": reached every text field", count > 200, String(count));
    clean(label + " editor", await b.run(audit));
    const saved = await b.run(() => { const s = JSON.stringify(settingsObj()); const out = buildSaveFile(); localStorage.clear(); return {s, out}; });
    writeFileSync(copy, saved.out);
    const before = b.errors.length;
    for (const q of ["?lang=en", "?lang=ms", "?edit"]) {
      await b.goto(pathToFileURL(copy).href + q);
      await b.run(() => document.querySelector('#menuFilters [data-cat="All"]')?.click());
      clean(label + " saved file " + q, await b.run(audit));
    }
    const back = await b.run(() => ({s: JSON.stringify(settingsObj()), items: document.querySelectorAll("#foodMenu .menu-item").length, csp: document.querySelectorAll('meta[http-equiv="Content-Security-Policy"]').length}));
    const strip = s => { const o = JSON.parse(s); o.images.menu = {}; return JSON.stringify(o); };
    test(label + ": saved file keeps exactly what was typed", strip(back.s) === strip(saved.s));
    test(label + ": saved file still works under the policy", back.items === 41 && back.csp === 1 && b.errors.length === before, JSON.stringify([back.items, back.csp, b.errors.slice(before, before + 1)]));
  }

  console.error("  ... drafts, uploads, edited text");
  /* damaged and hostile drafts */
  const evil = '"><img src=x onerror="window.__pwn=9">';
  const drafts = {
    "not JSON": "{oops", "null": "null", "a number": "5", "a list": "[1,2]", "empty object": "{}",
    "wrong types everywhere": JSON.stringify({companyDetails: [1], laundryPrices: {washer: null, dryer: {rows: "x"}}, menuItems: "x", parcelPrices: {}, personalShoppingFees: 3, parcelButtons: null, images: "x", menuNotes: 0}),
    "odd rows": JSON.stringify({menuItems: [null, 5, "x", {}, {name: {a: 1}, category: null, price: "-3", image: evil}], laundryPrices: {washer: {temps: [1], rows: [{}]}, dryer: {rows: [null, {price: "abc"}]}}, parcelPrices: [{price: "1e999"}], parcelButtons: [{label: evil, url: "javascript:window.__pwn=8"}]}),
    "hostile pictures and links": JSON.stringify({companyDetails: {mapsUrl: "javascript:window.__pwn=7", instagram: "data:text/html,x", email: "x\"@a.b?body=1"},
      images: {logo: "data:image/svg+xml;base64,PHN2Zz4=", cardFood: 'data:image/png;base64,AAAA" onerror="window.__pwn=6', cardParcel: "https://evil.example/x.png", menu: {Burger: "data:text/html;base64,AAAA", __proto__x: evil}}}),
    "prototype keys": '{"companyDetails":{"__proto__":{"polluted":1},"constructor":"x"},"images":{"menu":{"__proto__":"data:image/png;base64,AAAA"}}}'
  };
  for (const [name, draft] of Object.entries(drafts)) {
    await fresh("?lang=en");
    await b.run(d => localStorage.setItem("eratmenda_draft_v5", d), draft);
    const before = b.errors.length;
    await b.goto(url("?lang=en"));
    test("draft " + name + ": a visitor's page ignores it", await b.run(() => menuItems.length === 41 && !window.__pwn));
    await b.goto(url("?edit"));
    const r = await b.run(() => {
      for (const n of ["Company", "Pictures", "Laundry", "Food", "Parcel", "Contact"]) [...document.querySelectorAll(".ed-tabs button")].find(x => x.textContent === n).click();
      document.querySelector('#menuFilters [data-cat="All"]')?.click();
      return {on: document.body.classList.contains("ed-on"), tabs: !!document.querySelector("#edBody .ed-tabs"), polluted: ({}).polluted || Object.prototype.polluted || null, laundry: !!document.querySelector(".lp-washer")};
    });
    test("draft " + name + ": editor opens and page renders", r.on && r.tabs && r.laundry && b.errors.length === before, b.errors.slice(before)[0]);
    test("draft " + name + ": no prototype pollution", !r.polluted);
    clean("draft " + name, await b.run(audit));
  }

  /* uploads */
  await fresh("?edit");
  const uploads = await b.run(async () => {
    [...document.querySelectorAll(".ed-tabs button")].find(x => x.textContent === "Pictures").click();
    const input = document.querySelector("#edBody input[type=file]"), status = document.getElementById("edStatus"), out = {accept: input.accept};
    const png = await new Promise(r => { const c = document.createElement("canvas"); c.width = c.height = 4; c.toBlob(r); });
    const cases = {
      "text file": new File(["hello"], "a.txt", {type: "text/plain"}),
      "SVG": new File(['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'], "a.svg", {type: "image/svg+xml"}),
      "over 10 MB": new File([new Uint8Array(11 * 1048576)], "big.png", {type: "image/png"}),
      "damaged PNG": new File(["not a picture"], "bad.png", {type: "image/png"}),
      "good PNG": new File([png], "ok.png", {type: "image/png"})
    };
    for (const [name, f] of Object.entries(cases)) {
      status.textContent = ""; images.cardLaundry = "";
      const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files; input.dispatchEvent(new Event("change"));
      await new Promise(r => setTimeout(r, 500));
      out[name] = {stored: !!images.cardLaundry, message: status.textContent};
    }
    return out;
  });
  test("uploads: file box limited to PNG, JPEG, WebP", uploads.accept === "image/png,image/jpeg,image/webp", uploads.accept);
  for (const name of ["text file", "SVG", "over 10 MB", "damaged PNG"])
    test("upload " + name + ": refused with a message", !uploads[name].stored && /picture|PNG/.test(uploads[name].message), JSON.stringify(uploads[name]));
  test("upload good PNG: accepted", uploads["good PNG"].stored);

  /* page text edited directly: pasted or injected markup must not reach the saved file */
  await fresh("?edit");
  const edited = await b.run(evil => {
    setTextEdit(true);
    const el = document.querySelector("#about h2[contenteditable]");
    el.innerHTML = 'Safe <b>bold</b> <img src=x onerror="window.__edit=1"><script>window.__edit=2<\/script><a href="javascript:window.__edit=3">link</a><div style="x" onclick="y">line</div><svg onload="z"></svg>';
    el.dispatchEvent(new Event("input", {bubbles: true}));
    const out = buildSaveFile(); const d = new DOMParser().parseFromString(out, "text/html");
    const p = document.querySelector("#about .eyebrow[contenteditable], main p[contenteditable]"); p.focus();
    const data = new DataTransfer(); data.setData("text/html", evil); data.setData("text/plain", "PLAIN");
    getSelection().selectAllChildren(p); p.dispatchEvent(new ClipboardEvent("paste", {clipboardData: data, bubbles: true, cancelable: true}));
    return {html: d.querySelector("#about h2").innerHTML, pasted: p.innerHTML};
  }, evil);
  test("edited text: only simple formatting is saved", edited.html === "Safe <b>bold</b> <a>link</a>line", edited.html);
  test("paste: plain text only", edited.pasted === "PLAIN", edited.pasted);

  /* nothing leaves the browser */
  await fresh("?edit");
  const net = await b.run(() => performance.getEntriesByType("resource").map(e => e.name).filter(n => !/^data:|fonts\.g/.test(n)));
  test("editor makes no network requests of its own", !net.length, net[0]);
} finally { await b.close(); rmSync(copy, {force: true}); }

failed.forEach(f => console.log("x " + f));
console.log(`${failed.length ? "FAILED: " + failed.length : "OK"} — ${passed} security tests passed  (${file})`);
process.exitCode = failed.length ? 1 : 0;
