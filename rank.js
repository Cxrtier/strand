// The taste model. Runs only on the phone; nothing is sent anywhere.
//
// Bayesian logistic regression with a diagonal Gaussian posterior. Every feature
// (topic, brand, source, headline word) has a weight with a mean and a precision.
// Your actions update both, and the feed is ranked by Thompson sampling: it draws
// from the posterior, so topics it is unsure about still get a chance to appear.

export const SIGNALS = {
  like:    { y: 1, w: 3.0 },
  dislike: { y: 0, w: 3.0 },
  save:    { y: 1, w: 2.0 },
  visit:   { y: 1, w: 1.4 }, // opened the full article
  read:    { y: 1, w: 0.9 }, // stayed on the story page
  bounce:  { y: 0, w: 0.35 }, // opened it and left at once
  pass:    { y: 0, w: 0.1 }, // scrolled past
};
const HALF_LIFE_DAYS = 60; // old signals fade so your taste can change
const DAY = 864e5;

const STOP = new Set(("about after again against amid among being below between could does doing down during each " +
  "first from have having here into just like made make many more most much need never next only other over says " +
  "should some such than that their them then there these they this those through under until very want were what " +
  "when where which while will with without would your year years 2024 2025 2026 2027 week best using study data based").split(" "));

export function features(s) {
  const f = [["sec:" + s.s, 0.5]];
  s.topics.forEach((t, i) => f.push(["t:" + t, i < 2 ? 1 : 0.7]));
  s.ents.forEach((e) => f.push(["e:" + e, 0.8]));
  f.push(["src:" + s.src, 0.5]);
  if (s.paper) f.push(["x:paper", 0.6]);
  if (s.cross) f.push(["x:cross", 0.6]);
  const seen = new Set();
  for (const w of s.title.toLowerCase().match(/[\p{L}\d-]{4,}/gu) || []) {
    if (!STOP.has(w) && !seen.has(w) && seen.size < 7) { seen.add(w); f.push(["w:" + w, 0.3]); }
  }
  const norm = Math.hypot(...f.map((p) => p[1]));
  return f.map(([k, v]) => [k, +(v / norm).toFixed(3)]);
}

// Small head start for the topics closest to the reader's background.
const PRIOR = { "t:biostat": 0.5, "t:trials": 0.4, "t:ai": 0.3, "t:emerging": 0.5, "t:founder": 0.5, "t:materials": 0.4, "x:cross": 0.6 };
const PRIOR_PRECISION = 1;
const sigmoid = (z) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

export class Taste {
  constructor(events = [], now = Date.now()) {
    this.m = new Map();
    this.bias = { m: 0, q: 4, n: 0 };
    for (const e of [...events].sort((a, b) => a.at - b.at)) this.learn(e, now);
  }
  get(k) {
    return this.m.get(k) || { m: PRIOR[k] || 0, q: PRIOR_PRECISION, n: 0 };
  }
  learn(e, now) {
    const sig = SIGNALS[e.type];
    if (!sig) return;
    const c = sig.w * 0.5 ** (Math.max(0, now - e.at) / DAY / HALF_LIFE_DAYS);
    // A few Newton-style steps so one like or dislike has a visible effect.
    const rows = e.x.map(([k, v]) => [k, v, { ...this.get(k) }]);
    const p0 = sigmoid(this.mean(e.x));
    const info = c * Math.max(0.05, p0 * (1 - p0));
    const err = c * (sig.y - p0);
    for (const [k, v, w] of rows) {
      w.q += info * v * v;
      w.m += (err * v) / w.q;
      w.n += c * v;
      this.m.set(k, w);
    }
    this.bias.q += info;
    this.bias.m += err / this.bias.q;
  }
  mean(x) {
    return x.reduce((z, [k, v]) => z + v * this.get(k).m, this.bias.m);
  }
  sample(x, gauss) {
    const variance = x.reduce((s, [k, v]) => s + (v * v) / this.get(k).q, 0);
    return this.mean(x) + gauss * Math.sqrt(variance) * 0.6;
  }
  reasons(x, n = 2) {
    return x.filter(([k]) => /^(t|e|x):/.test(k) && this.get(k).n > 0.25)
      .map(([k, v]) => [k, v * this.get(k).m]).filter((p) => p[1] > 0.08)
      .sort((a, b) => b[1] - a[1]).slice(0, n).map((p) => p[0]);
  }
}

// Repeatable noise: the order is stable within a visit and changes on the next one.
function gaussFor(id, seed) {
  let h = seed >>> 0;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  const next = () => {
    h = (h + 0x6d2b79f5) >>> 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next());
}

/**
 * Choose the next `count` stories.
 * ctx: { mode, taste, seed, now, seen: {id: views}, opened: Set, pins: {topic: 1|-1}, recent: [stories already shown] }
 */
export function nextStories(pool, count, ctx) {
  const { mode, taste, seed, now, seen, opened, pins, recent } = ctx;
  const scored = pool
    .filter((s) => !s.topics.some((t) => pins[t] === -1))
    .map((s) => {
      const x = features(s);
      const age = Math.max(0, now - Date.parse(s.date)) / 36e5;
      const fresh = 0.5 ** (age / (s.paper ? 120 : 60));
      let score = taste.sample(x, gaussFor(s.id, seed)) + 1.3 * fresh;
      if (s.topics.some((t) => pins[t] === 1)) score += 0.9;
      if (s.also) score += Math.min(0.5, 0.25 * s.also.length); // several outlets covered it
      if (!s.summary) score -= 0.5;
      score -= Math.min(1.8, 0.45 * (seen[s.id] || 0));
      if (opened.has(s.id)) score -= 2.5;
      const known = x.filter(([k]) => k.startsWith("t:")).reduce((n, [k]) => n + taste.get(k).n, 0);
      return { s, score, known };
    })
    .sort((a, b) => b.score - a.score);

  const out = [];
  const tail = recent.slice(-6);
  // Keep the mixed feed mixed: taste may tilt it, but never below about a third.
  const lean = sigmoid(1.2 * (taste.get("sec:bio").m - taste.get("sec:fashion").m));
  const bioShare = Math.max(0.36, Math.min(0.64, lean));
  while (out.length < count && scored.length) {
    const n = recent.length + out.length;
    let want = null;
    if (mode === "mix") {
      const bio = [...recent, ...out].filter((s) => s.s === "bio").length;
      want = bio <= n * bioShare ? "bio" : "fashion";
      const last = tail.slice(-2);
      if (last.length === 2 && last[0].s === last[1].s) want = last[0].s === "bio" ? "fashion" : "bio";
      if (!scored.some((c) => c.s.s === want)) want = null;
    }
    const ok = scored.filter((c) => !want || c.s.s === want);
    const wild = n % 9 === 7;
    let best = null, bestVal = -Infinity;
    for (const c of ok.slice(0, wild ? 80 : 50)) {
      let v = wild ? -c.known + 0.3 * c.score : c.score;
      tail.forEach((t, i) => {
        const near = (i + 1) / tail.length;
        if (t.src === c.s.src) v -= 0.9 * near;
        v -= 0.35 * near * t.topics.slice(0, 2).filter((k) => c.s.topics.slice(0, 2).includes(k)).length;
        v -= 0.5 * near * t.ents.filter((k) => c.s.ents.includes(k)).length;
      });
      if (v > bestVal) { bestVal = v; best = c; }
    }
    scored.splice(scored.indexOf(best), 1);
    out.push(wild ? { ...best.s, wild: 1 } : best.s);
    tail.push(best.s);
    if (tail.length > 6) tail.shift();
  }
  return out;
}

export function related(story, pool, n = 3) {
  const a = new Map(features(story));
  return pool.filter((s) => s.id !== story.id)
    .map((s) => [s, features(s).reduce((d, [k, v]) => d + (k.startsWith("src:") || k.startsWith("sec:") ? 0 : v * (a.get(k) || 0)), 0)])
    .filter((p) => p[1] > 0.25).sort((x, y) => y[1] - x[1]).slice(0, n).map((p) => p[0]);
}
