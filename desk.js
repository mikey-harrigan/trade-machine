// The owner's console page. It holds no data and no wording of its own, and it knows nothing about what it shows.
// It fetches an envelope of ciphertext (the format is documented in frontoffice/admin.py), derives the key from
// the password with PBKDF2 and opens it with AES-GCM, all in WebCrypto. A wrong password and a tampered file fail
// the same way, on the tag. What it opens is a presentation document: sections made of a few layout blocks
// (paragraph, grid of labelled cells, table, list of expandable rows, chart, ...), every word and number already
// written. "Stay unlocked" keeps the derived key, non-extractable, in IndexedDB: this browser can use it and
// nothing can read it back out, and the password is never stored. Every value reaches the page as a text node,
// never as markup.
"use strict";

const LIVE = document.body.dataset.live;
const BUNDLED = document.body.dataset.bundled;
const SCHEMA = Number(document.body.dataset.schema);
const MIN_ITERATIONS = Number(document.body.dataset.minIterations);
const KDF = "PBKDF2-HMAC-SHA256";
const POLL_MS = 3 * 60 * 1000;
const SVG = "http://www.w3.org/2000/svg";

const $ = (id) => document.getElementById(id);
const clockFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric" });
const utf8 = new TextEncoder();

// ---------------------------------------------------------------- the lock
const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const lockOf = (env) => `${env.v}|${env.kdf}|${env.iterations}|${env.salt}`;      // which key opens it
const aad = (env) => utf8.encode(`trade-machine-console|${lockOf(env)}`);         // the prefix is fixed by the envelope format

function readable(env) {
  return env && env.v === 1 && env.kdf === KDF && Number.isInteger(env.iterations) && env.iterations >= MIN_ITERATIONS
    && [env.salt, env.nonce, env.ciphertext].every((field) => typeof field === "string");
}

async function deriveKey(password, env) {
  const typed = await crypto.subtle.importKey("raw", utf8.encode(password.trim().normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: bytes(env.salt), iterations: env.iterations },
    typed, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
}

async function open(env, key) {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(env.nonce), additionalData: aad(env) }, key, bytes(env.ciphertext));
  const doc = JSON.parse(new TextDecoder().decode(plain));
  if (doc.schema !== SCHEMA) throw new Error(`schema ${doc.schema} is not ${SCHEMA}`);
  return doc;
}

async function fetchEnvelope(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`${response.status} from ${url}`);
  const env = await response.json();
  if (!readable(env)) throw new Error("not an envelope this page reads");
  return env;
}

let liveDown = false;

// Every copy of the console that can be fetched right now: the live one first, then the one bundled with the page.
async function envelopes() {
  const [live, bundled] = await Promise.allSettled([fetchEnvelope(LIVE), fetchEnvelope(BUNDLED)]);
  liveDown = live.status === "rejected";
  return [live, bundled].filter((copy) => copy.status === "fulfilled").map((copy) => copy.value);
}

// The newest document among `envs` that `key` opens, or null.
async function newest(envs, key, lock) {
  const docs = await Promise.all(envs.filter((env) => lockOf(env) === lock).map((env) => open(env, key).catch(() => null)));
  return docs.filter(Boolean).sort((a, b) => (a.generated_at < b.generated_at ? 1 : -1))[0] || null;
}

// The kept key: one record {lock, key} in IndexedDB. A browser that refuses the store just asks every time.
function keys(mode) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("desk", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result.transaction("keys", mode).objectStore("keys"));
    request.onerror = () => reject(request.error);
  });
}
const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});
const kept = () => keys("readonly").then((store) => settled(store.get("key"))).catch(() => null);
const keep = (session) => keys("readwrite").then((store) => settled(store.put(session, "key"))).catch(() => {});
const forget = () => keys("readwrite").then((store) => settled(store.delete("key"))).catch(() => {});

// ---------------------------------------------------------------- small parts
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.flat().filter((child) => child != null && child !== false));
  return node;
}

const stamp = (text, ink) => el("span", `stamp stamp--${ink}`, text);
const slip = (kind, ...children) => el("div", `slip${kind ? ` slip--${kind}` : ""}`, ...children);
const absent = (text) => el("p", "absent", text);

// A web address as a link, or as plain text when it is not one the browser can parse. The text of a link
// was written by someone else, so nothing about it is taken on trust.
function link(href, text) {
  if (!/^https?:\/\/\S+$/.test(href || "") || !URL.canParse(href)) return text || href;
  const a = el("a", "", text || new URL(href).hostname.replace(/^www\./, ""));
  a.href = href;
  a.rel = "noopener noreferrer";
  a.target = "_blank";
  return a;
}

// One section's nodes. A value of a shape the section does not expect (a date that is not one, say) costs
// that section and says so; it never keeps the page shut.
function drawn(draw, doc) {
  try {
    return draw(doc).filter(Boolean);
  } catch (error) {
    return [slip("alarm", absent(`This section could not be drawn (${error.name}). The rest of the page is unaffected.`))];
  }
}

// ---------------------------------------------------------------- time, on the reader's clock
let words = {};               // the document's words for relative times

const minutesSince = (iso) => Math.round((Date.now() - Date.parse(iso)) / 60000);
const fill = (template, value) => template.replace("{}", value);

function span(minutes) {
  if (minutes < 90) return `${minutes} ${words.min}`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} ${words.h}`;
  return `${Math.round(minutes / 1440)} ${words.days}`;
}

function timeText(iso, how) {
  const age = minutesSince(iso);
  if (how === "day") return dayFormat.format(new Date(iso));
  if (how === "span") return span(Math.max(0, age));
  if (how === "ago") return age < 1 ? words.now : fill(words.ago, span(age));
  if (how === "ahead") return age >= 0 ? words.past : fill(words.ahead, span(-age));
  return clockFormat.format(new Date(iso));
}

// A time node keeps its moment in its dataset so that it can be written again as the minutes pass.
function retime(node) {
  const { time, as, warnAfter, warnBefore } = node.dataset;
  const age = minutesSince(time);
  node.textContent = timeText(time, as);
  node.classList.toggle("red", (warnAfter != null && age > Number(warnAfter)) || (warnBefore != null && -age < Number(warnBefore)));
}

function retimeAll() {
  for (const node of document.querySelectorAll("[data-time]")) retime(node);
  for (const node of document.querySelectorAll("[data-since]")) node.hidden = minutesSince(node.dataset.since) <= Number(node.dataset.minutes);
}

function timeNode(part) {
  const node = el("span", "");
  Object.assign(node.dataset, { time: part.time, as: part.as || "clock" });
  if (part.warn_after != null) node.dataset.warnAfter = part.warn_after;
  if (part.warn_before != null) node.dataset.warnBefore = part.warn_before;
  retime(node);
  return node;
}

// ---------------------------------------------------------------- inline text
const TONES = { alert: "red", small: "fine", label: "label" };

function part(p) {
  if (typeof p === "string") return p;
  if (p.swatch) return el("span", `key key--${p.swatch}`);
  if (p.time) return timeNode(p);
  if (p.href) return link(p.href, p.text);
  return el(p.tone === "strong" ? "b" : "span", TONES[p.tone] || "", p.text);
}

// A string or a list of parts, nested as deep as the writer likes, as nodes.
const inline = (text) => [text].flat(Infinity).filter((p) => p != null && p !== false).map(part);

// ---------------------------------------------------------------- blocks
const PARAS = { lead: "lead", small: "fine", mono: "typed", alert: "red", note: "desknote" };
const width = (w) => (/^(auto|\d+(\.\d+)?(rem|fr|%|px))$/.test(w) ? w : "auto");

function meter(share) {
  const fill = el("i");
  fill.style.setProperty("--share", `${Math.round(100 * Math.min(Math.max(share || 0, 0), 1))}%`);
  return el("span", "meter", fill);
}

function badge(b) {
  return b.style === "dashed" ? el("span", "tag", b.text) : stamp(b.text, b.tone);
}

function more(b) {
  return el("details", "more", el("summary", "fine", b.cue), ...blocks(b.blocks));
}

function table(b) {
  const columns = b.widths.map(width).join(" ");
  const line = (className, cells) => {
    const node = el("div", className, ...cells.map((cell, i) => el("span", b.align[i] === "end" ? "end" : "", ...inline(cell))));
    node.style.setProperty("--columns", columns);
    return node;
  };
  return el("div", `table${b.compact ? " table--compact" : ""}`, line("table__head", b.head),
    ...b.rows.map((row) => line(row.mark ? "table__row table__row--mark" : "table__row", row.cells)));
}

function rowItem(item) {
  const side = item.badge ? badge(item.badge) : item.side != null && el("span", "row__side", ...inline(item.side));
  return el("li", "row", el("div", "row__top", el("span", "row__main", ...inline(item.main), item.sub && el("span", "fine row__sub", ...inline(item.sub))), side),
    ...blocks(item.blocks), item.more && more(item.more));
}

function fold(b, item) {
  const head = el("summary", "", ...item.cells.map((cell, i) => el("span", `fold__cell fold__cell--${i}`, ...inline(cell))));
  head.style.setProperty("--columns", b.widths.map(width).join(" "));
  return el("li", "fold", el("details", "", head, ...blocks(item.blocks)));
}

// Lines over one scale from zero, each series drawn in its own tone and the last point of the marked one dotted.
function chart(b) {
  const W = 320, H = 150, left = 30, right = 8, top = 10, bottom = 22;
  const lines = b.series.map((s) => ({ ...s, points: s.points.map(([at, value]) => [Date.parse(at), value]) }));
  const stamps = lines.flatMap((s) => s.points.map(([t]) => t));
  const t0 = Math.min(...stamps), t1 = Math.max(...stamps);
  const x = (t) => left + ((W - left - right) * (t - t0)) / Math.max(t1 - t0, 1);
  const y = (value) => top + (H - top - bottom) * (1 - value / b.ceiling);
  const picture = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": b.aria });
  for (const tick of b.ticks) {
    picture.append(svg("line", { class: "chart__grid", x1: left, x2: W - right, y1: y(tick.at), y2: y(tick.at) }),
      svg("text", { class: "chart__tick", x: left - 4, y: y(tick.at) + 3, "text-anchor": "end" }, tick.text));
  }
  const [first, last] = b.ends.map((end) => timeText(end.time, end.as));
  picture.append(svg("text", { class: "chart__tick", x: left, y: H - 6 }, first),
    svg("text", { class: "chart__tick", x: W - right, y: H - 6, "text-anchor": "end" }, last));
  for (const s of lines) {
    picture.append(svg("path", { class: `chart__line chart__line--${s.tone}`, d: s.points.map(([t, value], i) => `${i ? "L" : "M"}${x(t).toFixed(1)} ${y(value).toFixed(1)}`).join(" ") }));
    const [t, value] = s.points[s.points.length - 1];
    if (s.dot) picture.append(svg("circle", { class: "chart__dot", cx: x(t), cy: y(value), r: 3 }));
  }
  return el("figure", "chart", picture, el("figcaption", "fine", ...inline(b.caption)));
}

function svg(tag, attributes, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  if (text != null) node.textContent = text;
  return node;
}

function copyButton(b) {
  const button = el("button", "press", b.label);
  button.type = "button";
  button.onclick = async () => {
    try {
      await navigator.clipboard.writeText(b.text);
      button.textContent = b.done;
    } catch {
      button.textContent = b.failed;
    }
  };
  return button;
}

const BLOCKS = {
  slip: (b) => slip(b.tone, ...blocks(b.blocks)),
  columns: (b) => el("div", b.variant === "ruled" ? "sides" : "pair",
    ...b.columns.map((c) => el("div", "", c.heading && el("h3", "subhead", c.heading), ...blocks(c.blocks)))),
  label: (b) => el("h3", "label label--rule", b.text),
  heading: (b) => el("h3", "subhead", b.text),
  para: (b) => el("p", PARAS[b.tone] || "", ...inline(b.text)),
  headline: (b) => el("p", "headline", stamp(b.badge.text, b.badge.tone), el("span", "", ...inline(b.text))),
  split: (b) => el("div", "split", el("p", "", ...inline(b.text)), el("span", "fine", ...inline(b.side))),
  missing: (b) => absent(b.text),
  panel: (b) => el("div", `panel panel--${b.tone}`, ...blocks(b.blocks)),
  fields: (b) => el("dl", "fields", ...b.cells.map((c) => el("div", "", el("dt", "", c.label), el("dd", c.tone || "", ...inline(c.text))))),
  pairs: (b) => (b.variant === "ruled"
    ? el("dl", "ruled", ...b.pairs.map((p) => el("div", "", el("dt", "", p.label), el("dd", p.tone || "", ...inline(p.text)))))
    : el("dl", "pairs", ...b.pairs.flatMap((p) => [el("dt", "", p.label), el("dd", p.tone || "", ...inline(p.text))]))),
  table,
  chips: (b) => el("div", "chips", ...b.items.map((item) => el("span", "chip", item))),
  bullets: (b) => el("ul", b.variant || "", ...b.items.map((item) => el("li", TONES[b.tone] || "", ...inline(item)))),
  rows: (b) => el("ul", `rows rows--${b.variant || "ruled"}`, ...b.items.map(rowItem)),
  more,
  folds: (b) => el("ul", "folds", ...b.items.map((item) => fold(b, item))),
  meters: (b) => el("div", "bars", ...b.rows.flatMap((r) => [el("span", "", ...inline(r.label), r.note && el("small", "", r.note)), meter(r.share), el("b", "", r.value)])),
  chart,
  copy: copyButton,
};

function block(b) {
  const make = BLOCKS[b.kind];
  if (!make) return null;
  const node = make(b);
  if (b.after) Object.assign(node.dataset, { since: b.after.since, minutes: b.after.minutes });
  return node;
}

const blocks = (list) => (list || []).map(block).filter(Boolean);

// ---------------------------------------------------------------- showing and keeping fresh
let session = null;           // {lock, key} once the console is open
let shown = null;             // the document on screen
let waiting = null;           // a newer document held back while the reader is using the page
let touched = false;

function footer() {
  $("updated").replaceChildren(...inline([shown.footer, liveDown && ` ${shown.footer_fallback}`]));
  retimeAll();
}

function sectionNode(s) {
  return el("section", "", Object.assign(el("h2", "head", s.heading), { id: `${s.id}-heading` }),
    el("div", `stack stack--${s.layout}`, ...drawn(() => blocks(s.blocks), s)));
}

function render(doc) {
  shown = doc;
  words = doc.clock || {};
  waiting = null;
  touched = false;
  $("fresh").hidden = true;
  $("fresh").textContent = doc.refresh_prompt;
  $("tabs").replaceChildren(...doc.sections.map((s) => Object.assign(el("a", "", s.tab), { href: `#${s.id}` })));
  $("sections").replaceChildren(...doc.sections.map((s) => Object.assign(sectionNode(s), { id: s.id })));
  footer();
  $("lock").hidden = true;
  $("console").hidden = false;
}

// Show a newer document at once, or, when the reader has touched the page since the last draw, hold it back.
function present(doc) {
  if (shown && doc.generated_at <= shown.generated_at) return;
  if (shown && touched) {
    waiting = doc;
    $("fresh").hidden = false;
  } else render(doc);
}

async function refresh() {
  const doc = await newest(await envelopes(), session.key, session.lock);
  if (doc) present(doc);
  if (shown) footer();
}

function say(text, denied) {
  $("lock-said").textContent = text;
  const mark = $("lock-stamp");
  mark.hidden = !denied;
  mark.classList.remove("stamp--thunk");
  void mark.offsetWidth;                      // restart the stamp for a second wrong try
  if (denied) mark.classList.add("stamp--thunk");
}

async function unlock(password, stay) {
  const envs = await envelopes();
  if (!envs.length) return say("Nothing to open. No copy has been published here, or it cannot be reached.", false);
  for (const lock of new Set(envs.map(lockOf))) {
    const key = await deriveKey(password, envs.find((env) => lockOf(env) === lock));
    const doc = await newest(envs, key, lock);
    if (doc) {
      session = { lock, key };
      if (stay) await keep(session);
      return render(doc);
    }
  }
  return say("That does not open it.", true);
}

$("unlock").onsubmit = async (event) => {
  event.preventDefault();
  const button = $("unlock-button");
  button.disabled = true;
  say("Working the lock.", false);
  try {
    await unlock($("password").value, $("stay").checked);
  } catch {
    say("This browser could not work the lock. It needs a current browser on a secure connection.", false);
  }
  $("password").value = "";
  button.disabled = false;
};

$("relock").onclick = async () => {
  await forget();
  location.reload();
};
$("fresh").onclick = () => waiting && render(waiting);
for (const gesture of ["pointerdown", "keydown"]) document.addEventListener(gesture, () => { touched = true; });
setInterval(() => { if (session && !document.hidden) refresh(); }, POLL_MS);
setInterval(() => { if (shown) retimeAll(); }, 60 * 1000);

// A device that stayed unlocked opens without asking; a kept key that no longer fits any copy is dropped.
(async () => {
  const saved = await kept();
  if (!saved) return;
  const envs = await envelopes();
  const doc = await newest(envs, saved.key, saved.lock);
  if (doc) {
    session = saved;
    render(doc);
  } else if (envs.length) await forget();
})();
