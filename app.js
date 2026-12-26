import { Taste, features, nextStories, related } from "./rank.js";

const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem("strand." + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem("strand." + k, JSON.stringify(v)); } catch { toast("Storage is full. Export a backup in Taste."); } },
};
const S = {
  feed: null, events: store.get("events", []), saved: store.get("saved", []), seen: store.get("seen", {}),
  pins: store.get("pins", {}), mode: store.get("mode", "mix"), tab: "feed", shown: [], seed: 0, taste: null, scroll: 0,
};
S.taste = new Taste(S.events);

/* ---------- small helpers ---------- */
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
    else if (k === "class") n.className = v;
    else n.setAttribute(k, v === true ? "" : v);
  }
  n.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return n;
}
function svg(tag, props = {}, ...kids) {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(props)) n.setAttribute(k, v);
  n.append(...kids);
  return n;
}
const ICON = {
  like: "M12 20s-7.5-4.6-7.5-10A4.3 4.3 0 0 1 12 7.4 4.3 4.3 0 0 1 19.5 10c0 5.4-7.5 10-7.5 10z",
  dislike: "M6 6l12 12M18 6L6 18",
  save: "M6.500 4h11v16L12 15.800 6.500 20z",
};
const icon = (k) => svg("svg", { viewBox: "0 0 24 24", "aria-hidden": "true" }, svg("path", { d: ICON[k] }));
function ago(d) {
  const h = (Date.now() - Date.parse(d)) / 36e5;
  return h < 1 ? "just now" : h < 24 ? `${Math.floor(h)}h ago` : h < 48 ? "yesterday" : `${Math.floor(h / 24)} days ago`;
}
const link = (u) => (/^https?:\/\//.test(u) ? u : "#");
let toastTimer;
function toast(t) {
  const n = $("#toast"); n.textContent = t; n.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => n.classList.remove("on"), 2400);
}
const label = (k) => {
  const [kind, id] = [k.slice(0, k.indexOf(":")), k.slice(k.indexOf(":") + 1)];
  return kind === "t" ? S.feed?.topics[id]?.label || id : k === "x:paper" ? "Research papers" : k === "x:cross" ? "Biotech meets fashion" : id;
};

/* ---------- learning ---------- */
const has = (id, type) => S.events.some((e) => e.id === id && e.type === type);
function signal(s, type, on = true) {
  const drop = { like: ["dislike", "pass", "bounce"], dislike: ["like", "pass"], read: ["bounce", "pass"], visit: ["bounce", "pass"], save: ["pass", "bounce"] }[type] || [];
  if (on && type === "pass" && S.events.some((e) => e.id === s.id)) return;
  if (on && type === "bounce" && S.events.some((e) => e.id === s.id && e.type !== "pass")) return;
  S.events = S.events.filter((e) => !(e.id === s.id && (e.type === type || (on && drop.includes(e.type)))));
  if (on) S.events.push({ id: s.id, type, at: Date.now(), x: features(s) });
  if (S.events.length > 1500) {
    // Forget the weakest evidence first.
    const i = S.events.findIndex((e) => e.type === "pass");
    S.events.splice(i < 0 ? 0 : i, 1);
  }
  store.set("events", S.events);
  S.taste = new Taste(S.events);
}
function toggleSave(s) {
  const on = !S.saved.some((x) => x.id === s.id);
  S.saved = on ? [{ ...s, savedAt: Date.now() }, ...S.saved] : S.saved.filter((x) => x.id !== s.id);
  store.set("saved", S.saved);
  signal(s, "save", on);
  toast(on ? "Saved" : "Removed from saved");
  return on;
}

/* ---------- drawings for stories without a photo ---------- */
function weave(s) {
  let h = parseInt(s.id.slice(0, 8), 16);
  const r = () => ((h = Math.imul(h ^ (h >>> 13), 0x5bd1e995) >>> 0) % 1000) / 1000;
  const g = svg("svg", { class: "weave", viewBox: "0 0 400 92", preserveAspectRatio: "none", "aria-hidden": "true" });
  const phase = r() * 6, freq = 0.012 + r() * 0.012, amp = 22 + r() * 14;
  const y = (x, p) => 46 + Math.sin(x * freq * 2 + phase + p) * amp;
  if (s.s === "bio") {
    const line = (p) => "M" + Array.from({ length: 81 }, (_, i) => `${i * 5} ${y(i * 5, p).toFixed(1)}`).join("L");
    let rungs = "";
    for (let x = 4; x < 400; x += 9) rungs += `M${x} ${y(x, 0).toFixed(1)}V${y(x, Math.PI).toFixed(1)}`;
    g.append(svg("path", { d: rungs, "stroke-width": 0.5, opacity: 0.6 }), svg("path", { d: line(0), "stroke-width": 1.5 }), svg("path", { d: line(Math.PI), "stroke-width": 1.5 }));
  } else {
    let d = "";
    const step = 5 + Math.floor(r() * 4), shift = 1 + Math.floor(r() * 3);
    for (let j = 0, y0 = 2; y0 < 92; y0 += step, j++) for (let x = -20 + ((j * shift * step) % (step * 4)); x < 400; x += step * 4) d += `M${x} ${y0}h${step * 2.6}`;
    g.append(svg("path", { d, "stroke-width": 1.4 }));
  }
  return g;
}
function picture(s, eager) {
  if (!s.img) return weave(s);
  return el("img", { class: "pic", src: link(s.img), alt: "", loading: eager ? "eager" : "lazy", decoding: "async", onerror: (e) => e.target.replaceWith(weave(s)) });
}

/* ---------- story buttons ---------- */
function actions(s, onDislike) {
  const btn = (type, name, on, fn) => {
    const b = el("button", { "aria-label": name, "aria-pressed": String(on), "data-act": type, onclick: () => fn(b) }, icon(type));
    return b;
  };
  const row = el("div", { class: "acts" });
  const press = (t, v) => row.querySelector(`[data-act=${t}]`)?.setAttribute("aria-pressed", String(v));
  row.append(
    btn("like", "Like: more like this", has(s.id, "like"), () => {
      const on = !has(s.id, "like"); signal(s, "like", on); press("like", on); press("dislike", false);
      toast(on ? "More like this" : "Like removed");
    }),
    btn("dislike", "Dislike: fewer like this", has(s.id, "dislike"), () => {
      const on = !has(s.id, "dislike"); signal(s, "dislike", on); press("dislike", on); press("like", false);
      if (on) onDislike?.(); else toast("Dislike removed");
    }),
    btn("save", "Save", S.saved.some((x) => x.id === s.id), () => press("save", toggleSave(s))));
  return row;
}

/* ---------- feed ---------- */
function card(s, i, inFeed = true) {
  const why = inFeed && (s.wild ? "Wildcard: something outside your usual" : reason(s));
  const node = el("article", { class: `card ${s.s}${s.paper ? " paper" : ""}`, "data-id": s.id });
  const fill = () => node.replaceChildren(
    el("button", { class: "open", onclick: () => openStory(s) },
      s.img || (!s.paper && i % 3 === 0) ? picture(s, i < 2) : null,
      el("span", { class: "meta" }, el("span", {}, s.source), el("span", {}, ago(s.date))),
      el("h2", {}, s.title), s.summary ? el("p", {}, s.summary) : null, why ? el("span", { class: "why" }, why) : null),
    actions(s, () => {
      if (!inFeed) return;
      node.replaceChildren(el("div", { class: "gone" }, "You'll see fewer like this.",
        el("button", { onclick: () => { signal(s, "dislike", false); fill(); } }, "Undo")));
    }));
  fill();
  return node;
}
function reason(s) {
  if (s.cross) return "Biotech meets fashion";
  const r = S.taste.reasons(features(s));
  return r.length ? "Because you like " + r.map(label).join(" and ") : "";
}
const inMode = (s) => S.mode === "mix" || (S.mode === "studio" ? s.studio : s.s === S.mode);

function more() {
  const shown = new Set(S.shown.map((s) => s.id));
  const opened = new Set(S.events.filter((e) => ["read", "visit", "bounce", "dislike"].includes(e.type)).map((e) => e.id));
  const pool = S.feed.stories.filter((s) => inMode(s) && !shown.has(s.id));
  const next = nextStories(pool, 8, { mode: S.mode, taste: S.taste, seed: S.seed, now: Date.now(), seen: S.seen, opened, pins: S.pins, recent: S.shown });
  const list = $("#list");
  next.forEach((s) => { const c = card(s, S.shown.length); S.shown.push(s); list.append(c); watchCard.observe(c); });
  const end = $("#end");
  if (!next.length) {
    end.textContent = S.shown.length ? "You're all caught up." : "Nothing here right now. Check your hidden topics in Taste.";
    loader.unobserve(end);
  }
  return next.length;
}
const loader = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting) && S.tab === "feed" && $("#story").hidden) { const end = $("#end"); if (more()) { loader.unobserve(end); loader.observe(end); } } }, { rootMargin: "900px" });

// A story counts as scrolled past only after it was on screen for a moment and then left upwards.
const visibleSince = new Map();
const watchCard = new IntersectionObserver((es) => es.forEach((e) => {
  const id = e.target.dataset.id;
  if (e.isIntersecting) return visibleSince.set(id, performance.now());
  const t = visibleSince.get(id); visibleSince.delete(id);
  if (!t || !e.target.isConnected || !$("#story").hidden || performance.now() - t < 900 || e.boundingClientRect.top > 0) return;
  watchCard.unobserve(e.target);
  S.seen[id] = (S.seen[id] || 0) + 1; store.set("seen", S.seen);
  const s = S.shown.find((x) => x.id === id);
  if (s) signal(s, "pass");
}), { threshold: 0.35 });

function renderFeed() {
  watchCard.disconnect(); loader.disconnect(); visibleSince.clear();
  S.shown = []; S.seed = (Math.random() * 2 ** 32) >>> 0;
  const end = el("p", { id: "end", class: "page" }, "");
  $("#view").replaceChildren(el("div", { id: "list" }), end);
  if (S.feed) { more(); loader.observe(end); }
}

/* ---------- story page ---------- */
let reading = null;
function openStory(s, replace) {
  if (reading) finishReading();
  const box = $("#story"), g = S.feed.glossary, lens = s.s === "bio" ? "Stats lens" : "Studio note";
  const terms = s.ctx.filter((t) => g[t]).map((t) => [t, g[t].b, g[t].l]);
  for (const t of s.topics) {
    if (terms.filter((x) => x[0] !== "Preprint").length >= 2) break;
    const bg = S.feed.topics[t]?.bg; if (bg) terms.push(bg);
  }
  const who = s.ents.filter((e) => S.feed.wiki[e]);
  const rel = related(s, S.feed.stories);
  const visit = () => signal(s, "visit");
  const out = (url, small, text) => el("a", { class: "row", href: link(url), target: "_blank", rel: "noopener noreferrer", onclick: visit }, el("small", {}, small), text);
  box.className = s.s;
  box.replaceChildren(el("div", { class: "inner" },
    el("div", { class: "head" }, el("button", { id: "back", onclick: () => history.back() }, "Back"), actions(s, () => toast("You'll see fewer like this"))),
    picture(s, true),
    el("div", { class: "meta" }, el("span", {}, s.source), el("span", {}, ago(s.date))),
    el("h2", {}, s.title),
    el("p", { class: "sum" }, s.summary || "The publisher shared only a headline for this one. The background below still applies."),
    s.summary && el("p", { class: "note" }, `Excerpt from ${s.source}.`),
    el("a", { class: "go", href: link(s.url), target: "_blank", rel: "noopener noreferrer", onclick: visit }, `Read on ${s.source}`, el("span", { "aria-hidden": "true" }, "↗")),
    s.paywall && el("p", { class: "note" }, "This one needs a subscription."),
    s.nums && [el("h3", {}, "Numbers mentioned"), el("ul", { class: "nums" }, s.nums.map((n) => el("li", {}, n))),
      el("p", { class: "note" }, "Picked out automatically. Check them in the article.")],
    terms.length && [el("h3", {}, "Background"), terms.map(([t, b, l]) => el("div", { class: "term" }, el("b", {}, t), el("p", {}, b), el("p", { class: "lens" }, el("strong", {}, lens + ". "), l)))],
    who.length && [el("h3", {}, "Who's involved"), who.map((e) => el("div", { class: "term" }, el("b", {}, e), el("p", {}, S.feed.wiki[e].text),
      el("p", { class: "note" }, el("a", { href: link(S.feed.wiki[e].url), target: "_blank", rel: "noopener noreferrer" }, "Wikipedia"), ", CC BY-SA")))],
    s.also?.length && [el("h3", {}, "Also covered by"), s.also.map((a) => out(a.url, a.source, a.title))],
    rel.length && [el("h3", {}, "Related stories"), rel.map((r) => el("button", { class: "row", onclick: () => openStory(r, true) }, el("small", {}, r.source), r.title))]));
  if (!replace) history.pushState({ story: 1 }, "");
  box.hidden = false; box.scrollTop = 0; document.body.classList.add("locked");
  box.focus({ preventScroll: true });
  reading = { s, ms: 0, from: document.hidden ? 0 : performance.now() };
}
const pause = () => { if (reading?.from) { reading.ms += performance.now() - reading.from; reading.from = 0; } };
function finishReading() {
  if (!reading) return;
  pause();
  const { s, ms } = reading; reading = null;
  // Longer pages need longer to count as read.
  const enough = 9000 + Math.min(9000, (s.summary || "").length * 18);
  if (ms >= enough) signal(s, "read"); else if (ms < 2500) signal(s, "bounce");
}
function closeStory() {
  if ($("#story").hidden) return;
  const id = reading?.s.id;
  finishReading();
  $("#story").hidden = true; $("#story").replaceChildren(); document.body.classList.remove("locked");
  if (S.tab === "saved") renderSaved();
  else if (S.tab === "feed") {
    // Reflect likes and saves made on the story page.
    document.querySelectorAll("#list .card").forEach((c) => c.querySelectorAll("[data-act]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.act === "save" ? S.saved.some((x) => x.id === c.dataset.id) : has(c.dataset.id, b.dataset.act)))));
  }
  document.querySelector(`.card[data-id="${id}"] .open`)?.focus({ preventScroll: true });
}
addEventListener("popstate", closeStory);
addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("#story").hidden) history.back(); });

/* ---------- saved ---------- */
function renderSaved() {
  $("#view").replaceChildren(S.saved.length ? el("div", {}, S.saved.map((s) => card(s, 1, false)))
    : el("div", { class: "page" }, el("h2", {}, "Nothing saved yet"), el("p", {}, "Tap the bookmark on a story to keep it here, even after it leaves the feed.")));
}

/* ---------- taste ---------- */
function forest(k) {
  const w = S.taste.get(k), sd = 1 / Math.sqrt(w.q), X = (v) => 50 + Math.max(-1, Math.min(1, v / 2)) * 50;
  return svg("svg", { viewBox: "0 0 100 30", preserveAspectRatio: "none", "aria-hidden": "true" },
    svg("line", { class: "zero", x1: 50, x2: 50, y1: 0, y2: 30, "vector-effect": "non-scaling-stroke" }),
    svg("g", { class: w.n < 0.25 ? "weak" : "" },
      svg("line", { class: "ci", x1: X(w.m - 1.28 * sd), x2: X(w.m + 1.28 * sd), y1: 15, y2: 15, "vector-effect": "non-scaling-stroke" }),
      svg("rect", { class: "pt", x: X(w.m) - 1.6, y: 11, width: 3.2, height: 8 })));
}
function renderTaste() {
  if (!S.feed) return;
  const n = (t) => S.events.filter((e) => e.type === t).length;
  const strong = n("like") + n("dislike") + n("save") + n("visit") + n("read");
  const words = { 0: "Auto", 1: "More", "-1": "Hidden" };
  const rows = (sec) => Object.entries(S.feed.topics).filter(([, t]) => t.s === sec)
    .sort((a, b) => S.taste.get("t:" + b[0]).m - S.taste.get("t:" + a[0]).m)
    .map(([id, t]) => {
      const p = S.pins[id] || 0, w = S.taste.get("t:" + id);
      return el("div", { class: "fr" + (p < 0 ? " off" : "") }, el("span", {}, t.label), forest("t:" + id),
        el("button", { class: p ? "on" : "", "aria-label": `${t.label}: ${words[p]}. Estimate ${w.m.toFixed(1)}. Tap to change`, onclick: () => {
          const nx = p === 0 ? 1 : p === 1 ? -1 : 0; if (nx) S.pins[id] = nx; else delete S.pins[id];
          store.set("pins", S.pins); renderTaste();
        } }, words[p]));
    });
  const likes = [...S.taste.m].filter(([k, w]) => /^(e|src):/.test(k) && w.m > 0.12).sort((a, b) => b[1].m - a[1].m).slice(0, 8)
    .map(([k]) => (k.startsWith("src:") ? S.feed.stories.find((s) => s.src === k.slice(4))?.source : label(k))).filter(Boolean);
  const axis = () => el("div", { class: "axis" }, el("span", {}, ""), el("span", {}, el("span", {}, "less"), el("span", {}, "more")), el("span", {}, "Setting"));
  $("#view").replaceChildren(el("div", { class: "page" },
    el("h2", {}, strong ? "What the feed thinks you like" : "Still getting to know you"),
    el("p", {}, strong ? `Based on ${n("like")} likes, ${n("dislike")} dislikes, ${n("save")} saves and ${n("read") + n("visit")} reads. Lines are 80% credible intervals, and shorter means more certain.`
      : "Like, dislike, save and read stories, and these estimates will move. Lines are 80% credible intervals."),
    el("p", {}, "Tap a setting to always get more of a topic or to hide it."),
    el("h3", {}, "Biotech"), axis(), rows("bio"), el("h3", {}, "Fashion"), axis(), rows("fashion"),
    likes.length && [el("h3", {}, "Names and sources you lean towards"), el("p", {}, likes.join(", "))],
    el("h3", {}, "Your data"), el("p", {}, "Everything it learns stays on this phone. Export a backup before you change phones."),
    el("div", { class: "btns" }, el("button", { onclick: exportData }, "Export backup"), el("button", { onclick: importData }, "Import backup"), el("button", { onclick: resetData }, "Reset what it learned")),
    el("h3", {}, "Sources in the last update"),
    el("p", { class: "srcs" }, S.feed.sources.map((s) => (s.ok ? s.name : s.name + " (unavailable)")).join(", "))));
}
function exportData() {
  const blob = new Blob([JSON.stringify({ app: "strand", v: 1, events: S.events, saved: S.saved, pins: S.pins, seen: S.seen })], { type: "application/json" });
  const file = new File([blob], "strand-backup.json", { type: "application/json" });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] }).catch(() => {});
  const a = el("a", { href: URL.createObjectURL(blob), download: "strand-backup.json" }); a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function importData() {
  const input = el("input", { type: "file", accept: "application/json,.json" });
  input.onchange = async () => {
    try {
      const d = JSON.parse(await input.files[0].text());
      const okEvent = (e) => e && typeof e.id === "string" && typeof e.at === "number" && Array.isArray(e.x) && e.x.every((p) => typeof p[0] === "string" && Number.isFinite(p[1]));
      const okStory = (s) => s && [s.id, s.title, s.url, s.source, s.date].every((v) => typeof v === "string") && ["bio", "fashion"].includes(s.s) && [s.topics, s.ents, s.ctx].every(Array.isArray);
      if (d.app !== "strand" || !d.events.every(okEvent) || !d.saved.every(okStory)) throw 0;
      S.events = d.events; S.saved = d.saved; S.pins = d.pins || {}; S.seen = d.seen || {};
      for (const k of ["events", "saved", "pins", "seen"]) store.set(k, S[k]);
      S.taste = new Taste(S.events); renderTaste(); toast("Backup restored");
    } catch { toast("That file isn't a Strand backup"); }
  };
  input.click();
}
function resetData() {
  if (!confirm("Forget everything the feed learned about you? Saved stories stay.")) return;
  S.events = []; S.pins = {}; S.seen = {};
  for (const k of ["events", "pins", "seen"]) store.set(k, S[k]);
  S.taste = new Taste(); renderTaste(); toast("Starting fresh");
}

/* ---------- navigation and loading ---------- */
function show(tab) {
  if (S.tab === "feed") S.scroll = scrollY;
  const again = S.tab === tab;
  S.tab = tab;
  document.querySelectorAll("#tabs button").forEach((b) => b.dataset.tab === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  document.querySelectorAll("#modes button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
  $("#modes").hidden = tab !== "feed";
  if (tab === "feed") { if (again || !S.keep) renderFeed(); else { $("#view").replaceChildren(...S.keep); S.keep = null; scrollTo(0, S.scroll); return; } }
  else {
    if (!S.keep && $("#list")) S.keep = [...$("#view").childNodes];
    tab === "saved" ? renderSaved() : renderTaste();
  }
  scrollTo(0, 0);
}
async function load(manual) {
  $("#status").textContent = "Updating";
  try {
    const res = await fetch("data/feed.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    const feed = await res.json(), changed = feed.updated !== S.feed?.updated;
    S.feed = feed; S.loaded = Date.now();
    const live = new Set(feed.stories.map((s) => s.id));
    for (const id in S.seen) if (!live.has(id)) delete S.seen[id];
    $("#status").textContent = "Updated " + ago(feed.updated);
    if (manual || (changed && scrollY < 200) || !S.shown.length) { S.keep = null; if (S.tab === "feed" && $("#story").hidden) { renderFeed(); scrollTo(0, 0); } }
    if (manual) toast(changed ? "New stories are in" : "Reshuffled. No new stories yet");
  } catch {
    $("#status").textContent = S.feed ? "Offline" : "Could not load";
    if (!S.feed) $("#view").replaceChildren(el("div", { class: "page" }, el("h2", {}, "Stories didn't load"), el("p", {}, "Check your connection, then tap the status at the top right to try again.")));
  }
}
$("#modes").onclick = (e) => { const m = e.target.dataset.mode; if (m) { S.mode = m; store.set("mode", m); S.keep = null; show("feed"); } };
$("#tabs").onclick = (e) => e.target.dataset.tab && show(e.target.dataset.tab);
$("#refresh").onclick = () => load(true);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) return pause();
  if (reading) reading.from = performance.now();
  if (Date.now() - (S.loaded || 0) > 18e5) load();
});
if (history.state?.story) history.replaceState(null, "");
show("feed");
load();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
navigator.storage?.persist?.();
