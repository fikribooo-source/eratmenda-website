// Builds ../index.html from the parts in this folder. Run: node src/build.mjs  (Node, no dependencies)
import {readFileSync, writeFileSync, existsSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const src = dirname(fileURLToPath(import.meta.url));
const out = join(src, "..", "index.html");
const warnings = [];
const read = name => {
  const p = join(src, name);
  if (!existsSync(p)) { warnings.push("missing " + name + " (left empty)"); return ""; }
  return readFileSync(p, "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
};

const appFile = read("app.js");
// app.js holds two scripts: the language part, then (after the marker line) data and logic.
const MARK = "\n//=== DATA AND LOGIC ===\n";
const at = appFile.indexOf(MARK);
if (at < 0) throw new Error("app.js: marker line '//=== DATA AND LOGIC ===' not found");
const i18n = appFile.slice(0, at), logic = appFile.slice(at + MARK.length);
const motion = read("motion.js");
for (const [name, code] of [["app.js", appFile], ["motion.js", motion]])
  if (/<\/script|<!--/i.test(code)) throw new Error(name + " contains '</script' or '<!--', which would break the page");

const parts = {
  STYLE: () => read("style.css").trim(),
  APP: () => `<script id="i18n">\n${i18n.trim()}\n</script>\n<script>\n${logic.trim()}\n</script>`,
  MOTION: () => motion.trim() ? `<script>\n${motion.trim()}\n</script>` : "",
  LOGO: () => read("logo.txt").trim(),
  ICON: () => read("icon.txt").trim()
};

let page = read("page.html");
if (!page) throw new Error("page.html is missing or empty");
// The editor saves what is above {{APP}} plus the scripts after it, so no markup may follow it.
const after = page.slice(page.indexOf("{{APP}}") + 7).replace(/\{\{MOTION\}\}|<script[\s\S]*?<\/script>|<!--[\s\S]*?-->|<\/(body|html)>/g, "").trim();
if (page.includes("{{APP}}") && after) warnings.push("page.html has markup after {{APP}}; it would be lost in the file the editor saves: " + after.slice(0, 80));
// {{STYLE}} may or may not already sit inside <style>, and {{MOTION}}/{{APP}} inside <script>.
const inside = (offset, tag, whole) => {
  const before = whole.slice(0, offset).toLowerCase();
  return before.lastIndexOf("<" + tag) > before.lastIndexOf("</" + tag);
};
// One pass only, with a function replacer, so "$" or "{{...}}" inside inserted content is left alone.
page = page.replace(/\{\{(STYLE|APP|MOTION|LOGO|ICON|art:([\w-]+))\}\}/g, (m, token, art, offset, whole) => {
  if (art) return read("art/" + art + ".svg").replace(/<\?xml[\s\S]*?\?>/, "").trim();
  if (token === "STYLE") { const css = parts.STYLE(); return inside(offset, "style", whole) ? css : `<style>\n${css}\n</style>`; }
  if (token === "MOTION") return inside(offset, "script", whole) ? motion.trim() : parts.MOTION();
  if (token === "APP") {
    if (inside(offset, "script", whole)) throw new Error("page.html: {{APP}} must not be inside a <script> tag (it brings its own)");
    return parts.APP();
  }
  return parts[token]();
});

/* {{img:NAME}} -> src/art/NAME.webp|jpg|jpeg|png as a data URI (works in page.html, style.css and art). */
const EMPTY_PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const TYPES = {webp: "webp", jpg: "jpeg", jpeg: "jpeg", png: "png"};
const pictures = new Map();
page = page.replace(/\{\{img:([\w-]+)\}\}/g, (m, name) => {
  if (!pictures.has(name)) {
    const ext = Object.keys(TYPES).find(e => existsSync(join(src, "art", name + "." + e)));
    if (!ext) warnings.push("missing picture art/" + name + ".webp/.jpg/.png (1x1 blank used)");
    pictures.set(name, ext ? "data:image/" + TYPES[ext] + ";base64," + readFileSync(join(src, "art", name + "." + ext)).toString("base64") : EMPTY_PNG);
  }
  return pictures.get(name);
});

/* Security headers, added here so every build (and every file the editor saves from it) has them.
   Inline scripts and styles must stay allowed: the whole site is one file that the editor rewrites. */
const CSP = ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com", "img-src 'self' data:", "connect-src 'none'", "object-src 'none'",
  "base-uri 'none'", "form-action 'none'"].join("; ");
page = page.replace(/\s*<meta\s+(http-equiv="Content-Security-Policy"|name="referrer")[^>]*>/gi, "");
if (!/<meta charset="UTF-8">/i.test(page)) throw new Error('page.html: <meta charset="UTF-8"> not found, cannot place the security policy');
page = page.replace(/<meta charset="UTF-8">/i, m => m + `\n<meta http-equiv="Content-Security-Policy" content="${CSP}">\n<meta name="referrer" content="no-referrer">`);
page = page.replace(/(<a\b[^>]*target="_blank"[^>]*?)rel="noopener"/g, (m, head) => head + 'rel="noopener noreferrer"');

const left = page.match(/\{\{(STYLE|APP|MOTION|LOGO|ICON|art:[\w-]+)\}\}/g);
if (left) warnings.push("tokens left in output: " + [...new Set(left)].join(", "));
for (const t of ["STYLE", "APP", "MOTION"])
  if (!read("page.html").includes("{{" + t + "}}")) warnings.push("page.html has no {{" + t + "}} token");

writeFileSync(out, page);
for (const w of [...new Set(warnings)]) console.warn("warning: " + w);
console.log("built " + out + " (" + Math.round(Buffer.byteLength(page) / 1024) + " KB)");
