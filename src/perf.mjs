// Speed test of the built ../index.html in headless Chrome. Node 22+, no dependencies.
//   node src/perf.mjs [file.html]              laptop then phone, 3 runs each, pass/fail per case (exit 1 on a fail)
//   node src/perf.mjs [file.html] --drum       only the drum: evenness under scroll and what it repaints
//   node src/perf.mjs [file.html] --prove      checks that the tool notices lag added on purpose
//   options: --runs N   --setups laptop,tablet,phone   --json out.json        PERF_PROFILE=folder for the throwaway Chrome profiles
// Each run is its own process and they go one after another, so they do not disturb each other.
import {spawn, spawnSync} from "node:child_process";
import {readFileSync, writeFileSync, mkdtempSync, rmSync, statSync} from "node:fs";
import {tmpdir, cpus, freemem} from "node:os";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const ME = fileURLToPath(import.meta.url), HERE = dirname(ME);
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const sleep = ms => new Promise(r => setTimeout(r, ms));
const SETUPS = {
  laptop: {width: 1366, height: 768, scale: 1, mobile: false, cpu: 1, p95: 18},
  tablet: {width: 768, height: 1024, scale: 2, mobile: true, cpu: 2, p95: 20},
  phone: {width: 360, height: 800, scale: 3, mobile: true, cpu: 4, p95: 20}
};
const MAX_OTHER_LOAD = 30;   // per cent of the processor used by other programs; above this a timing means nothing
/* sampled just before a run, while our own browser is not yet open */
async function processorLoad(ms = 3000) {
  const read = () => cpus().reduce((a, c) => { const t = Object.values(c.times).reduce((x, y) => x + y, 0); return [a[0] + c.times.idle, a[1] + t]; }, [0, 0]);
  const a = read(); await sleep(ms); const b = read();
  return Math.round(100 * (1 - (b[0] - a[0]) / Math.max(1, b[1] - a[1])));
}
const LIMIT = {task: 50, tap: 100, cls: 0.1, heapMB: 2, nodes: 200, listeners: 20};

/* ---------- recorder that runs inside the page ---------- */
const RECORDER = `(() => {
  const P = window.__p = {on: false, frames: [], long: [], shifts: [], taps: [], loaf: [], shiftsAll: []};
  let last = 0;
  requestAnimationFrame(function tick(t) { if (P.on && last) P.frames.push(t - last); last = t; requestAnimationFrame(tick); });
  const watch = (type, fn) => { try { new PerformanceObserver(l => l.getEntries().forEach(fn)).observe({type, buffered: true}); } catch {} };
  watch("longtask", e => P.long.push({at: e.startTime, ms: e.duration}));
  watch("layout-shift", e => P.shiftsAll.push({at: e.startTime, v: e.value, input: e.hadRecentInput,
    what: (e.sources || []).map(s => s.node && s.node.nodeType === 1 ? s.node.tagName.toLowerCase() + (s.node.id ? "#" + s.node.id : "") + (typeof s.node.className === "string" && s.node.className ? "." + s.node.className.split(" ")[0] : "") : "text").join(",")}));
  watch("long-animation-frame", e => P.loaf.push({at: e.startTime, ms: e.duration,
    layout: e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0,
    scripts: e.scripts.map(s => ({who: (s.sourceFunctionName || s.invoker || s.invokerType) + " [" + s.invoker + "]", ms: Math.round(s.duration), forced: Math.round(s.forcedStyleAndLayoutDuration)}))}));
  for (const type of ["pointerup", "keydown"]) addEventListener(type, e => {
    if (!P.on) return;
    const from = e.timeStamp;
    requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = () => P.taps.push(performance.now() - from); c.port2.postMessage(0); });
  }, true);
})();`;

/* ---------- Chrome ---------- */
async function launch(cfg) {
  const profile = mkdtempSync(join(process.env.PERF_PROFILE || tmpdir(), "em-perf-"));
  const child = spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run",
    "--disable-extensions", "--disable-background-timer-throttling", `--window-size=${cfg.width},${cfg.height}`, "about:blank"], {stdio: "ignore"});
  let port;
  for (let i = 0; i < 150 && !port; i++) { await sleep(100); try { port = readFileSync(join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch {} }
  /* never leave a test browser behind */
  const kill = () => { try { child.kill(); } catch {} };
  process.once("exit", kill);
  for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, () => { kill(); process.exit(130); });
  const watchdog = setTimeout(() => { console.error("time-out: closing the test browser"); kill(); process.exit(2); }, 380000);
  if (!port) { child.kill(); throw new Error("Chrome did not start"); }
  let target;
  for (let i = 0; i < 50 && !target; i++) { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === "page"); if (!target) await sleep(100); }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ok, bad) => { ws.onopen = ok; ws.onerror = bad; });
  let id = 0, trace = null, traceDone = null; const waiting = new Map(), errors = [];
  ws.onmessage = m => {
    const d = JSON.parse(m.data);
    if (d.id) { const w = waiting.get(d.id); waiting.delete(d.id); d.error ? w.bad(new Error(d.error.message)) : w.ok(d.result); return; }
    if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description?.split("\n")[0]);
    if (d.method === "Tracing.dataCollected") trace?.push(...d.params.value);
    if (d.method === "Tracing.tracingComplete") traceDone?.();
  };
  const send = (method, params = {}) => new Promise((ok, bad) => { waiting.set(++id, {ok, bad}); ws.send(JSON.stringify({id, method, params})); });
  const run = async (fn, ...args) => {
    const r = await send("Runtime.evaluate", {expression: `(${fn})(...${JSON.stringify(args)})`, returnByValue: true, awaitPromise: true});
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  await send("Page.enable"); await send("Runtime.enable"); await send("HeapProfiler.enable");
  await send("Emulation.setDeviceMetricsOverride", {width: cfg.width, height: cfg.height, deviceScaleFactor: cfg.scale, mobile: cfg.mobile});
  if (cfg.mobile) await send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 5});
  await send("Page.addScriptToEvaluateOnNewDocument", {source: RECORDER});
  return {
    send, run, errors,
    async goto(url) {
      await run(() => { window.__old = true; });
      await send("Page.navigate", {url});
      for (let i = 0; i < 400; i++) { await sleep(50); try { if (await run(() => !window.__old && document.readyState === "complete")) return; } catch {} }
      throw new Error("page did not load");
    },
    async traceStart() { trace = []; await send("Tracing.start", {categories: "-*,cc,benchmark,disabled-by-default-devtools.timeline.frame", transferMode: "ReportEvents"}); },
    async traceStop() {
      const done = new Promise(r => traceDone = r); await send("Tracing.end"); await done;
      let shown = 0, dropped = 0;
      for (const e of trace) {
        if (e.name !== "PipelineReporter" || !["b", "X", "B"].includes(e.ph)) continue;
        const state = (e.args?.chrome_frame_reporter || e.args?.frame_reporter || {}).state || "";
        if (/DROPPED/.test(state)) dropped++; else if (/PRESENTED/.test(state)) shown++;
      }
      trace = null;
      return shown + dropped ? {shown, dropped} : null;
    },
    async traceRaw(categories, action) {
      trace = []; await send("Tracing.start", {categories, transferMode: "ReportEvents"});
      await action();
      const done = new Promise(r => traceDone = r); await send("Tracing.end"); await done;
      const out = trace; trace = null; return out;
    },
    async nodeName(backendNodeId) {
      try { const {node} = await send("DOM.describeNode", {backendNodeId}), a = node.attributes || [], get = k => { const i = a.indexOf(k); return i < 0 ? "" : a[i + 1]; };
        return node.localName ? node.localName + (get("id") ? "#" + get("id") : "") + (get("class") ? "." + get("class").split(" ")[0] : "") : node.nodeName; } catch { return "node " + backendNodeId; }
    },
    async close() {
      try { await Promise.race([send("Browser.close"), sleep(3000)]); } catch {}
      clearTimeout(watchdog); ws.close(); await sleep(500); child.kill();
      try { rmSync(profile, {recursive: true, force: true, maxRetries: 10, retryDelay: 200}); } catch {}
    }
  };
}

/* ---------- one run ---------- */
const startRec = () => { const P = window.__p; P.frames = []; P.taps = []; P.from = performance.now(); P.on = true; };
const stopRec = () => {
  const P = window.__p; P.on = false; const since = x => x.at >= P.from;
  return {frames: P.frames, taps: P.taps, long: P.long.filter(since), loaf: P.loaf.filter(since), shifts: P.shiftsAll.filter(since)};
};

async function oneRun(file, setup, {memory, onlyScroll}) {
  const cfg = SETUPS[setup], b = await launch(cfg), cases = {}, extra = {};
  const touch = cfg.mobile;
  try {
    await b.goto(pathToFileURL(file).href + "?lang=en");
    await b.run(() => { localStorage.clear(); });
    await b.goto(pathToFileURL(file).href + "?lang=en");
    if (cfg.cpu > 1) { await b.send("Emulation.setCPUThrottlingRate", {rate: cfg.cpu}); await b.goto(pathToFileURL(file).href + "?lang=en"); }
    extra.load = await b.run(() => ({fcp: performance.getEntriesByName("first-contentful-paint")[0]?.startTime, load: performance.getEntriesByType("navigation")[0].loadEventEnd}));

    const measure = async (name, action, {trace} = {}) => {
      if (trace) await b.traceStart();
      await b.run(startRec);
      const note = await action();
      const r = await b.run(stopRec);
      if (trace) r.pipeline = await b.traceStop();
      r.note = note || "";
      (cases[name] = cases[name] || []).push(r);
    };
    /* the page's own opening animation */
    await measure("page opening (first 5 s)", async () => { await sleep(5000); });
    const loadStuff = await b.run(() => ({long: window.__p.long.filter(t => t.at < performance.getEntriesByType("navigation")[0].loadEventEnd), shifts: window.__p.shiftsAll}));
    extra.load.longestLoadTask = Math.max(0, ...loadStuff.long.map(t => t.ms));
    extra.load.openingShift = loadStuff.shifts.filter(s => !s.input).reduce((a, s) => a + s.v, 0);
    extra.load.shiftSources = [...new Set(loadStuff.shifts.filter(s => s.v > 0.01).map(s => s.what))];

    const scroll = async (down, speed) => {
      const dist = await b.run(d => d ? document.documentElement.scrollHeight - innerHeight - scrollY : scrollY, down);
      await b.send("Input.synthesizeScrollGesture", {x: Math.round(cfg.width / 2), y: Math.round(cfg.height * (touch ? (down ? .75 : .3) : .5)),
        yDistance: (down ? -1 : 1) * (dist + 100), speed, preventFling: true, gestureSourceType: touch ? "touch" : "mouse"});
    };
    const where = () => b.run(() => Math.round(scrollY / (document.documentElement.scrollHeight - innerHeight) * 100));
    await measure("scroll down to footer", async () => { await scroll(true, 1600); await sleep(300); const at = await where(); return at < 95 ? "STOPPED at " + at + "%" : ""; }, {trace: true});
    await measure("scroll back up", async () => { await scroll(false, 1600); await sleep(300); const at = await where(); return at > 5 ? "STOPPED at " + at + "%" : ""; }, {trace: true});

    if (!onlyScroll) {
      /* a real tap or click in the middle of the element */
      const tap = async (selector) => {
        const p = await b.run(async sel => {
          const el = document.querySelector(sel);
          if (!el || !el.getClientRects().length) return null;
          el.scrollIntoView({block: "center", inline: "center", behavior: "instant"});
          await new Promise(r => setTimeout(r, 450));
          const r = el.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2, hit = document.elementFromPoint(x, y);
          return {x, y, ok: !!hit && (el === hit || el.contains(hit))};
        }, selector);
        if (!p) return null;
        return async () => {
          if (touch) {
            await b.send("Input.dispatchTouchEvent", {type: "touchStart", touchPoints: [{x: p.x, y: p.y}]});
            await b.send("Input.dispatchTouchEvent", {type: "touchEnd", touchPoints: []});
          } else {
            await b.send("Input.dispatchMouseEvent", {type: "mousePressed", x: p.x, y: p.y, button: "left", clickCount: 1});
            await b.send("Input.dispatchMouseEvent", {type: "mouseReleased", x: p.x, y: p.y, button: "left", clickCount: 1});
          }
          return p.ok ? "" : "covered: " + selector;
        };
      };
      const tapCase = async (name, selector, wait = 1100, check) => {
        const go = await tap(selector);
        if (!go) { (cases[name] = cases[name] || []).push({na: true}); return; }
        await measure(name, async () => { let note = await go(); await sleep(wait); if (check && !await b.run(check)) note = "NO EFFECT " + note; return note; });
      };
      const pressed = sel => `() => { const e = document.querySelector(${JSON.stringify(sel)}); return e.getAttribute("aria-pressed") === "true" || e.classList.contains("on"); }`;
      await b.run(() => scrollTo({top: 0, behavior: "instant"}));
      for (const [n, label] of [[1, "Eat"], [2, "Collect"], [0, "Wash"]]) { const s = `.word[data-go="${n}"]`; await tapCase("hero word " + label, s, 1800, pressed(s)); }
      for (const [name, s] of [["washer price", '.lp-pick[data-kind="washer"][data-row="0"][data-col="1"]'], ["dryer price", '.lp-pick[data-kind="dryer"][data-row="1"]']]) await tapCase(name, s, 700, pressed(s));
      await tapCase("extra dryer time +", '#loadEstimate [data-step="1"]', 700);
      for (const cat of ["Burger", "Lamb", "All"]) { const s = `#menuFilters [data-cat="${cat}"]`; await tapCase("menu category " + cat, s, 800, pressed(s)); }
      const focus = await tap("#menuSearch");
      if (focus) {
        await focus(); await sleep(500);
        await measure("typing in search", async () => {
          for (const ch of "kambing") { await b.send("Input.dispatchKeyEvent", {type: "keyDown", text: ch, key: ch}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: ch}); await sleep(160); }
          for (let i = 0; i < 7; i++) { await b.send("Input.dispatchKeyEvent", {type: "keyDown", key: "Backspace", windowsVirtualKeyCode: 8}); await b.send("Input.dispatchKeyEvent", {type: "keyUp", key: "Backspace", windowsVirtualKeyCode: 8}); await sleep(160); }
        });
        await b.run(() => document.activeElement.blur());
      }
      for (const point of ["telisai", "keramut"]) { const s = `.collect-card[data-point="${point}"]`; await tapCase("collection point " + point, s, 1700, pressed(s)); }
      await b.run(() => scrollTo({top: 0, behavior: "instant"})); await sleep(300);
      await tapCase("mobile menu open", "#menuToggle", 800, () => document.getElementById("navLinks").classList.contains("open"));
      await tapCase("mobile menu close", "#menuToggle", 800, () => !document.getElementById("navLinks").classList.contains("open"));
      await tapCase("switch to BM", '.lang-switch [data-lang="ms"]', 1000, () => document.documentElement.lang === "ms");
      await tapCase("switch to EN", '.lang-switch [data-lang="en"]', 1000, () => document.documentElement.lang === "en");
    }

    if (memory) {
      await b.run(() => scrollTo({top: 0, behavior: "instant"}));
      const read = async () => {
        await sleep(1500); await b.send("HeapProfiler.collectGarbage"); await b.send("HeapProfiler.collectGarbage");
        const h = await b.send("Runtime.getHeapUsage"), d = await b.send("Memory.getDOMCounters");
        return {heapMB: h.usedSize / 1048576, nodes: d.nodes, listeners: d.jsEventListeners};
      };
      const before = await read();
      for (let i = 0; i < 10; i++) { await scroll(true, 9000); await scroll(false, 9000); }
      extra.memory = {before, after: await read()};
    }
    extra.errors = b.errors;
  } finally { await b.close(); }
  return {cases, extra};
}

/* ---------- the washing-machine drum: is it even, and what does it repaint? ----------
   Frame time alone misses choppiness: a drum can hit 60 frames a second and still stand still, then jump. */
const DRUM = process.env.PERF_DRUM || ".door-dial";
const startDrum = sel => {
  const el = document.querySelector(sel), S = window.__d = {rows: [], on: true};
  const angle = () => { const c = getComputedStyle(el), m = c.transform.match(/matrix\(([^)]+)\)/); let a = 0;
    if (m) { const v = m[1].split(",").map(Number); a = Math.atan2(v[1], v[0]) * 180 / Math.PI; }
    return a + (parseFloat(c.rotate) || 0); };
  let raw = angle(), total = 0;
  requestAnimationFrame(function tick(t) {
    if (!S.on) return;
    const a = angle(); total += ((a - raw + 540) % 360) - 180; raw = a;
    S.rows.push({t, a: total, y: scrollY}); requestAnimationFrame(tick);
  });
};
const stopDrum = () => { window.__d.on = false; return window.__d.rows; };

export function evenness(rows) {
  const d = rows.slice(1).map((r, i) => Math.abs(r.a - rows[i].a));
  const moving = d.filter(x => x > 0.05);
  const range = rows.length ? Math.max(...rows.map(r => r.a)) - Math.min(...rows.map(r => r.a)) : 0;
  const scrolled = rows.length ? Math.max(...rows.map(r => r.y)) - Math.min(...rows.map(r => r.y)) : 0;
  if (moving.length < 5 || range < 3) return {moves: false, range, scrolled};
  const typical = pct(moving, .5), largest = Math.max(...moving);
  /* stall then jump: two nearly still frames are not needed, one is enough if the next one leaps */
  let stalls = 0;
  for (let i = 1; i < d.length; i++) if (d[i - 1] < typical * .2 && d[i] > typical * 2) stalls++;
  /* trail: the delay at which the angle follows the scroll position most closely */
  let lag = null;
  if (scrolled > 50) {
    const at = t => { let i = 1; while (i < rows.length - 1 && rows[i].t < t) i++; const p = rows[i - 1], q = rows[i]; return p.y + (q.y - p.y) * Math.max(0, Math.min(1, (t - p.t) / (q.t - p.t || 1))); };
    const corr = (x, y) => { const mx = x.reduce((a, b) => a + b, 0) / x.length, my = y.reduce((a, b) => a + b, 0) / y.length; let n = 0, a = 0, b = 0;
      for (let i = 0; i < x.length; i++) { n += (x[i] - mx) * (y[i] - my); a += (x[i] - mx) ** 2; b += (y[i] - my) ** 2; } return a && b ? n / Math.sqrt(a * b) : 0; };
    let best = 0;
    for (let l = 0; l <= 600; l += 8) { const c = Math.abs(corr(rows.map(r => r.a), rows.map(r => at(r.t - l)))); if (c > best) { best = c; lag = l; } }
    if (best < .6) lag = null;
  }
  return {moves: true, range, scrolled, typical, largest, ratio: largest / typical, stalls, lagMs: lag};
}

async function paintTrace(b, action) {
  const events = await b.traceRaw("-*,devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.invalidationTracking", action);
  const frames = events.filter(e => e.name === "FireAnimationFrame").map(e => Math.round(e.ts / 4000));
  const nFrames = new Set(frames).size || 1;
  const paints = events.filter(e => e.name === "Paint" && e.ph !== "E");
  const dur = names => events.filter(e => names.includes(e.name)).reduce((a, e) => a + (e.dur || 0), 0) / 1000;
  const byNode = {};
  for (const p of paints) { const id = p.args?.data?.nodeId; if (id) byNode[id] = (byNode[id] || 0) + 1; }
  const named = [];
  for (const [id, n] of Object.entries(byNode).sort((a, c) => c[1] - a[1]).slice(0, 5)) named.push(`${await b.nodeName(Number(id))} x${n}`);
  const why = {};
  for (const e of events) if (/InvalidationTracking|InvalidationSet/.test(e.name)) {
    const d = e.args?.data || {}; if (!d.nodeName) continue;
    const key = d.nodeName + (d.reason ? " (" + d.reason + ")" : "");
    why[key] = (why[key] || 0) + 1;
  }
  return {paintsPerFrame: paints.length / nFrames, layersPainted: Object.keys(byNode).length, paintMs: dur(["Paint"]) / nFrames, rasterMs: dur(["RasterTask"]) / nFrames,
    painted: named, invalidated: Object.entries(why).sort((a, c) => c[1] - a[1]).slice(0, 6).map(([k, n]) => `${k} x${n}`)};
}

async function drumRun(file, setup) {
  const cfg = SETUPS[setup], b = await launch(cfg), out = {};
  try {
    const open = async () => {
      if (cfg.cpu > 1) await b.send("Emulation.setCPUThrottlingRate", {rate: cfg.cpu});
      await b.goto(pathToFileURL(file).href + "?lang=en");
      await sleep(5500);                                   // let the opening animation finish
    };
    await open();
    if (!await b.run(s => !!document.querySelector(s), DRUM)) return {missing: DRUM};
    const record = async action => { await b.run(startDrum, DRUM); await action(); await sleep(700); return b.run(stopDrum); };
    const top = () => b.run(async () => { scrollTo({top: 0, behavior: "instant"}); await new Promise(r => setTimeout(r, 1500)); });
    const steady = () => b.send("Input.synthesizeScrollGesture", {x: Math.round(cfg.width / 2), y: Math.round(cfg.height * .7), yDistance: -cfg.height * 1.6,
      speed: 500, preventFling: true, gestureSourceType: cfg.mobile ? "touch" : "mouse"});
    const notches = async () => { for (let i = 0; i < 10; i++) { await b.send("Input.dispatchMouseEvent", {type: "mouseWheel", x: Math.round(cfg.width / 2), y: Math.round(cfg.height * .7), deltaX: 0, deltaY: 120}); await sleep(220); } };
    const turn = () => b.run(() => document.querySelector('.word[data-go="1"]')?.click());
    const cases = {"steady scroll": steady, ...(cfg.mobile ? {} : {"wheel notches (120 px)": notches}), "word tap (turn to Eat)": turn};
    for (const [name, action] of Object.entries(cases)) {
      await top(); await open();
      const rows = await record(action);
      await top(); await open();
      const paint = await paintTrace(b, async () => { await action(); await sleep(700); });
      out[name] = {...evenness(rows), ...paint};
    }
    /* A/B: the same turn with the moving groups inside the drawings held still */
    await open();
    const groups = await b.run(() => { const s = document.createElement("style"); s.textContent = ".door .w-water,.door .w-cloth,.door .e-layer,.door .e-plate,.door .c-box,.door .c-lid,.door .c-tick{rotate:none!important;translate:none!important;scale:none!important;transition:none!important}"; document.head.append(s); return document.querySelectorAll(".door .w-water,.door .w-cloth").length; });
    if (groups) out["word tap, inner SVG groups held still"] = await paintTrace(b, async () => { await turn(); await sleep(700); });
    out.svgGroups = groups;
  } finally { await b.close(); }
  return out;
}

function printDrum(setup, r) {
  console.log(`\n--- drum on ${setup} (${DRUM}) ---`);
  if (r.missing) return console.log("  no drum on this page");
  console.log(`  moving groups inside the drawings: ${r.svgGroups}`);
  for (const [name, v] of Object.entries(r)) {
    if (name === "svgGroups") continue;
    const even = v.moves === undefined ? "" : v.moves
      ? `typical step ${f1(v.typical)} deg, largest ${f1(v.largest)} (${f1(v.ratio)}x), stall-then-jump ${v.stalls}, trails scroll ${v.lagMs == null ? "-" : v.lagMs + " ms"}`
      : `drum does not move (turned ${f1(v.range)} deg while the page scrolled ${Math.round(v.scrolled)} px)`;
    console.log(`  ${name}: ${even}${even ? "\n     " : ""}paints/frame ${f1(v.paintsPerFrame)} over ${v.layersPainted} layers, paint ${v.paintMs.toFixed(2)} ms + raster ${v.rasterMs.toFixed(2)} ms per frame`);
    if (v.painted.length) console.log(`     repainted: ${v.painted.join(", ")}`);
    if (v.invalidated.length) console.log(`     invalidated: ${v.invalidated.join(", ")}`);
  }
}

/* ---------- adding up ---------- */
const sorted = a => [...a].sort((x, y) => x - y);
const pct = (a, p) => a.length ? sorted(a)[Math.min(a.length - 1, Math.ceil(a.length * p) - 1)] : null;
const f1 = n => n == null ? "-" : n.toFixed(1);

function summarise(r) {
  const fr = r.frames, long = Math.max(0, ...r.long.map(t => t.ms));
  return {median: pct(fr, .5), p95: pct(fr, .95), worst: fr.length ? Math.max(...fr) : null,
    over20: fr.length ? fr.filter(x => x > 20).length / fr.length * 100 : null, long,
    tap: r.taps.length ? Math.max(...r.taps) : null, cls: r.shifts.filter(s => !s.input).reduce((a, s) => a + s.v, 0),
    shiftInput: r.shifts.filter(s => s.input).reduce((a, s) => a + s.v, 0), dropped: r.pipeline ? r.pipeline.dropped / (r.pipeline.shown + r.pipeline.dropped) * 100 : null,
    frames: fr.length, note: r.note, loaf: r.loaf, shifts: r.shifts};
}
/* the run in the middle when ordered by 95th percentile, then longest task */
const middle = list => { const s = [...list].sort((a, b) => a.p95 - b.p95 || a.long - b.long); return s[Math.floor((s.length - 1) / 2)]; };

function culprits(m) {
  const worst = [...m.loaf].sort((a, b) => b.ms - a.ms)[0];
  const out = [];
  if (worst) out.push(`slowest frame ${Math.round(worst.ms)} ms: ` + (worst.scripts.length ? worst.scripts.sort((a, b) => b.ms - a.ms).slice(0, 3).map(s => `${s.who} ${s.ms} ms${s.forced ? " (forced layout " + s.forced + ")" : ""}`).join("; ") + "; " : "no long script; ") + `rendering ${Math.round(worst.layout)} ms`);
  const sh = m.shifts.filter(s => s.v > 0.02 && !s.input);
  if (sh.length) out.push("shifts: " + [...new Set(sh.map(s => s.what))].join(" | "));
  return out.join("  ");
}

const loads_ = [];
async function measured(file, setup, opts) {
  const load = await processorLoad(), freeGB = +(freemem() / 1073741824).toFixed(1);
  loads_.push(load);
  console.error(`  processor busy ${load}% with other programs, ${freeGB} GB memory free${load > MAX_OTHER_LOAD ? "  (too busy)" : ""}`);
  return {...child(file, setup, opts), machine: {load, freeGB}};
}

function child(file, setup, opts) {
  const out = join(mkdtempSync(join(process.env.PERF_PROFILE || tmpdir(), "em-perfout-")), "r.json");
  try {
    const p = spawnSync(process.execPath, [ME, "--child", file, setup, JSON.stringify(opts), out], {stdio: ["ignore", "inherit", "inherit"], timeout: 420000});
    if (p.status !== 0) throw new Error(`run failed (${setup}), status ${p.status}`);
    return JSON.parse(readFileSync(out, "utf8"));
  } finally { rmSync(dirname(out), {recursive: true, force: true}); }
}

const args = process.argv.slice(2);
if (args[0] === "--child") {
  const [, file, setup, opts, out] = args;
  const o = JSON.parse(opts);
  writeFileSync(out, JSON.stringify(o.drum ? await drumRun(file, setup) : await oneRun(file, setup, o)));
  process.exit(0);
}

const flag = n => args.indexOf(n) >= 0 ? args[args.indexOf(n) + 1] : null;
const runs = Number(flag("--runs") || 3), jsonOut = flag("--json");
const source = resolve(args.find((a, i) => !a.startsWith("--") && !["--runs", "--json", "--setups"].includes(args[i - 1])) || join(HERE, "..", "index.html"));
const work = mkdtempSync(join(process.env.PERF_PROFILE || tmpdir(), "em-perfpage-"));
const snapshot = join(work, "page.html");
writeFileSync(snapshot, readFileSync(source));      // measure one fixed copy even if the site is rebuilt meanwhile

try {
  if (args.includes("--prove")) {
    const html = readFileSync(snapshot, "utf8");
    const variants = {
      "as built": "",
      "40 ms of script every frame": "<script>(function f(){requestAnimationFrame(f);const t=performance.now();while(performance.now()-t<40);})()</script>",
      "heavy painting (no script cost)": "<style>body::after{content:'';position:fixed;inset:0;pointer-events:none;z-index:999;backdrop-filter:blur(60px) saturate(3);opacity:.99;animation:emlag .5s linear infinite alternate}@keyframes emlag{to{backdrop-filter:blur(140px) saturate(1)}}</style>"
    };
    console.log("Does the tool see lag added on purpose? (laptop, one scroll down and up)");
    for (const [name, add] of Object.entries(variants)) {
      const f = join(work, "v.html");
      writeFileSync(f, html.replace(/<\/body>(?![\s\S]*<\/body>)/, () => add + "</body>"));
      const r = await measured(f, "laptop", {onlyScroll: true});
      const s = summarise(r.cases["scroll down to footer"][0]);
      console.log(`  ${name.padEnd(34)} median ${f1(s.median)} ms  p95 ${f1(s.p95)}  over20 ${f1(s.over20)}%  longest task ${Math.round(s.long)} ms  dropped frames ${f1(s.dropped)}%`);
    }
  } else if (args.includes("--drum")) {
    for (const setup of (flag("--setups") || "laptop,phone").split(",")) { const d = await measured(snapshot, setup, {drum: true}); delete d.machine; printDrum(setup, d); }
  } else {
    let failed = 0; const all = {page: {bytes: statSync(snapshot).size}};
    console.log(`page size ${(all.page.bytes / 1048576).toFixed(2)} MB (one file; web fonts extra). File opened from this PC, so load times leave out the network.`);
    for (const setup of (flag("--setups") || "laptop,tablet,phone").split(",")) {
      const cfg = SETUPS[setup], results = [];
      for (let i = 0; i < runs; i++) { console.error(`  ... ${setup} run ${i + 1} of ${runs}`); results.push(await measured(snapshot, setup, {memory: i === 0})); }
      console.log(`\n=== ${setup.toUpperCase()} ${cfg.width}x${cfg.height} @${cfg.scale}x${cfg.mobile ? " touch" : ""}, CPU ${cfg.cpu}x slower; middle of ${runs} runs ===`);
      console.log("case                        median   p95  worst  >20ms  task  tap-to-paint  shift  dropped  result");
      const rows = [];
      for (const name of Object.keys(results[0].cases)) {
        const list = results.map(r => r.cases[name]?.[0]).filter(x => x && !x.na);
        if (!list.length) { console.log(`${name.padEnd(26)}  not on this screen`); continue; }
        const all3 = list.map(summarise), m = middle(all3);
        const med = k => pct(all3.map(x => x[k]).filter(v => v != null), .5);
        const v = {median: m.median, p95: med("p95"), worst: m.worst, over20: med("over20"), long: med("long"), tap: med("tap"), cls: med("cls"), dropped: med("dropped")};
        const why = [];
        if (v.p95 >= cfg.p95) why.push("frames");
        if (v.long > LIMIT.task) why.push("task");
        if (v.tap != null && v.tap >= LIMIT.tap) why.push("tap");
        if (v.cls >= LIMIT.cls) why.push("shift");
        const notes = [...new Set(all3.map(x => x.note).filter(Boolean))];
        if (notes.some(n => /NO EFFECT|STOPPED/.test(n))) why.push("action");
        if (why.length) failed++;
        console.log(`${name.padEnd(26)} ${f1(v.median).padStart(6)} ${f1(v.p95).padStart(5)} ${f1(v.worst).padStart(6)} ${(f1(v.over20) + "%").padStart(6)} ${String(Math.round(v.long)).padStart(5)} ${(v.tap == null ? "-" : Math.round(v.tap) + " ms").padStart(13)} ${v.cls.toFixed(3).padStart(6)} ${(v.dropped == null ? "-" : f1(v.dropped) + "%").padStart(8)}  ${why.length ? "FAIL (" + why.join(", ") + ")" : "pass"}${notes.length ? "  [" + notes.join("; ") + "]" : ""}`);
        rows.push({name, ...v, why, notes, cause: culprits(m), runs: all3.map(x => ({p95: x.p95, long: x.long, tap: x.tap}))});
      }
      const bad = rows.filter(r => r.why.length).sort((a, b) => b.long - a.long || b.p95 - a.p95);
      if (bad.length) { console.log("worst offenders:"); bad.slice(0, 6).forEach(r => console.log(`  ${r.name}: ${r.cause || "no long frame recorded"}`)); }
      const loads = results.map(r => r.extra.load), mid = k => pct(loads.map(l => l[k] || 0), .5), mem = results[0].extra.memory;
      const grow = {heapMB: mem.after.heapMB - mem.before.heapMB, nodes: mem.after.nodes - mem.before.nodes, listeners: mem.after.listeners - mem.before.listeners};
      const loadShift = mid("openingShift");
      const leak = grow.heapMB > LIMIT.heapMB || grow.nodes > LIMIT.nodes || grow.listeners > LIMIT.listeners;
      console.log(`load: first paint ${Math.round(mid("fcp"))} ms, load event ${Math.round(mid("load"))} ms, longest task during load ${Math.round(mid("longestLoadTask"))} ms (not counted against the 50 ms target)`);
      console.log(`layout shift on opening ${loadShift.toFixed(3)}  ${loadShift < LIMIT.cls ? "pass" : "FAIL: " + loads[0].shiftSources.join(" | ")}`);
      console.log(`memory after 10 full scrolls: heap ${f1(mem.before.heapMB)} -> ${f1(mem.after.heapMB)} MB, page nodes ${mem.before.nodes} -> ${mem.after.nodes}, listeners ${mem.before.listeners} -> ${mem.after.listeners}  ${leak ? "FAIL" : "pass"}`);
      const errs = [...new Set(results.flatMap(r => r.extra.errors))];
      if (errs.length) console.log("script errors: " + errs.join(" | "));
      failed += (loadShift >= LIMIT.cls) + leak + !!errs.length;
      const drum = await measured(snapshot, setup, {drum: true});
      delete drum.machine;
      printDrum(setup, drum);
      all[setup] = {rows, loads, memory: mem, drum};
    }
    const busy = Math.max(...loads_) > MAX_OTHER_LOAD;
    all.machine = {otherLoadPercentBeforeEachRun: loads_, busy, note: busy ? "machine was busy: timings are not reliable, repeat" : "machine was quiet"};
    if (jsonOut) writeFileSync(jsonOut, JSON.stringify(all, null, 1));
    console.log("\nprocessor load from other programs before each run: " + loads_.join("%, ") + "%");
    if (busy) { console.log("NO VERDICT: machine was busy (over " + MAX_OTHER_LOAD + "%). Repeat when it is quiet."); process.exitCode = 3; }
    else { console.log(failed ? "FAIL: " + failed + " target(s) missed" : "PASS: all targets met"); process.exitCode = failed ? 1 : 0; }
  }
} finally { rmSync(work, {recursive: true, force: true}); }
