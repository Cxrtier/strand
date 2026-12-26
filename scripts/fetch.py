#!/usr/bin/env python3
"""Collect stories from public RSS feeds and add topics, background and numbers.

Standard library only: no packages, keys or paid services.
"""
import hashlib, html, json, re, sys, time, urllib.parse, urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FEED, WIKI = ROOT / "data/feed.json", ROOT / "data/wiki.json"
UA = "StrandReader/1.0 (personal RSS reader)"
NOW = datetime.now(timezone.utc)
KEEP_DAYS, KEEP_PER_SECTION, WIKI_DAYS = 14, 220, 30
MAX_BYTES = 8_000_000


def load(name):
    return json.loads((ROOT / "content" / name).read_text("utf-8"))


def rx(p):
    return re.compile(p, re.I)


SOURCES = load("sources.json")
TOPIC_BG = load("topic_background.json")
TOPICS = [{**t, "re": rx(r"(?<!\w)(?:%s)(?!\w)" % t["m"])} for t in load("topics.json")]
GLOSSARY = [{**g, "re": None if g["m"] == "$paper" else rx(r"(?<!\w)(?:%s)(?!\w)" % g["m"])}
            for g in load("glossary.json")]
ENTITIES = [{"s": e[0], "name": e[1], "wiki": e[2],
             "re": rx(r"(?<!\w)(?:%s)(?!\w)" % (e[3] if len(e) > 3 else re.escape(e[1])))}
            for e in load("entities.json")]
# Shopping lists and horoscopes drown out stories.
JUNK = rx(r"\b(?:best .{0,40}(?:deals?|sales?|gifts?|to (?:buy|shop))|gift guide|gifts? for|promo codes?|"
          r"coupons?|on sale now|shop(?:ping)? (?:the|our|these)|under \$\d+|horoscopes?|crossword|"
          r"new arrivals from|our edit of|eyeliners?|mascaras?|skin-?care|lipsticks?|make-?up|beauty (?:and|&) wellness|"
          r"hair(?:styles?|cuts?| colou?r)|perfumes?|"
          r"black friday|boxing day (?:sale|deal)s?|cyber monday|webinar|sponsored|whitepaper|job of the day|season.s greetings)\b")
NUMBERS = rx(r"(?:\b(?:HR|OR|RR|AUC|AUROC|hazard ratio|odds ratio|risk ratio)\b[ ,:=]*(?:of |was )?\d+\.\d+"
             r"(?:[ ,;(\[]*95% ?(?:CI|CrI)[ ,:=]*\d+\.\d+ ?(?:-|–|to|,) ?\d+\.\d+)?"
             r"|\bp ?[<=>≤] ?0?\.\d+|\bn ?= ?\d[\d,]*"
             r"|\b\d[\d,]* (?:patients|participants|adults|women|men|children|people|individuals)\b"
             r"|\b\d+(?:\.\d+)?% (?:reduction|increase|decrease|improvement|lower|higher|response rate))")


class Redirect(urllib.request.HTTPRedirectHandler):
    def http_error_308(self, req, fp, code, msg, headers):  # Python < 3.11 ignores 308
        return self.http_error_302(req, fp, 301, msg, headers)


urllib.request.install_opener(urllib.request.build_opener(Redirect))


def get(url, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(MAX_BYTES)


def local(tag):
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def clean(s):
    s = re.sub(r"<!\[CDATA\[|\]\]>", "", html.unescape(s or ""))
    s = re.sub(r"(?is)<(script|style|figure|figcaption)\b.*?</\1>", " ", s)
    s = re.sub(r"(?i)</(p|div|li|h\d)>|<br ?/?>", "\n", s)
    s = html.unescape(re.sub(r"<[^>]+>", " ", s))
    s = re.sub(r"(?<=[a-z]{2}\.)(?=[A-Z][a-z])", " ", s)
    s = re.sub(r"[ \t\r\f\v\xa0]+", " ", s)
    return re.sub(r"\s*\n\s*", "\n", s).strip()


def safe_url(u):
    u = html.unescape((u or "").strip())
    try:
        p = urllib.parse.urlsplit(u)
    except ValueError:
        return ""
    if p.scheme not in ("http", "https") or not p.netloc:
        return ""
    q = [(k, v) for k, v in urllib.parse.parse_qsl(p.query)
         if not k.lower().startswith("utm_") and k.lower() not in ("rss", "cid", "ref")]
    return urllib.parse.urlunsplit((p.scheme, p.netloc, p.path, urllib.parse.urlencode(q), ""))


def parse_date(s):
    s = (s or "").strip()
    if not s:
        return None
    try:
        d = parsedate_to_datetime(s)
    except (TypeError, ValueError, IndexError):
        try:
            d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        except ValueError:
            return None
    if d.tzinfo is None:
        d = d.replace(tzinfo=timezone.utc)
    return min(d.astimezone(timezone.utc), NOW)


def image(node, raw):
    best, width = "", -1
    for el in node.iter():
        name, url = local(el.tag), el.get("url", "")
        kind = (el.get("type") or el.get("medium") or "image").lower()
        if name in ("content", "thumbnail", "enclosure") and url and "image" in kind:
            try:
                w = int(el.get("width") or 0)
            except ValueError:
                w = 0
            if w > width:
                best, width = url, w
    if not best:
        m = re.search(r"""<img[^>]+src=["']([^"']+)""", html.unescape(raw), re.I)
        best = m.group(1) if m else ""
    best = html.unescape(best).replace("/csz/news/tmb/", "/csz/news/800a/")
    if not best.startswith("https://") or re.search(r"pixel|1x1|gravatar|\.svg", best):
        return ""
    return best


def sentences(text):
    out = []
    for para in text.split("\n"):
        out += re.split(r"(?<=[.!?])(?<!\bvs\.)(?<!\bDr\.)(?<!\bal\.)(?<!\bU\.S\.)(?<!e\.g\.)(?<!i\.e\.)\s+(?=[A-Z“\"‘'(])", para)
    return [s.strip() for s in out if len(s.strip()) > 25]


BOILER = rx(r"^the post .* appeared first|^read more|^continue reading|^announce type|^arxiv:|sign up|subscribe|newsletter|"
            r"^click here|^photo|^image|^credit|getty images|all rights reserved|©|unauthorized use")


def summarise(title, desc, body, paper):
    """A short excerpt in the publisher's own words. Never the full article."""
    if paper:
        ss = [s for s in sentences(desc or body) if not BOILER.search(s)]
        key = [s for s in ss[1:] if re.search(r"\b(we (?:show|find|found|propose|present|develop|introduce)|results?|"
                                              r"conclu\w+|outperform\w*|demonstrat\w+|suggest\w*)\b", s, re.I)]
        pick = ss[:1] + key[:1] + (key[-1:] if len(key) > 1 else [])
        limit = 620
    else:
        ss = [s for s in sentences(desc) if not BOILER.search(s)]
        if sum(map(len, ss)) < 170:
            seen = " ".join(ss).lower()
            ss += [s for s in sentences(body)[:6] if not BOILER.search(s) and s.lower()[:50] not in seen]
        pick, limit = ss[:3], 420
    out = ""
    for s in pick:
        if out and len(out) + len(s) > limit:
            break
        if out and out[-1].isalnum():
            out += "."
        out = (out + " " + s).strip()
    if not out:
        out = desc.replace("\n", " ")
    if len(out) > limit:
        out = out[:limit].rsplit(" ", 1)[0].rstrip(",;: ") + "…"
    if words(out) <= words(title):
        return ""  # the feed only repeated its headline
    return re.sub(r"\s*\[(?:…|\.\.\.|&hellip;)\]\s*$", "…", out)


def numbers(text):
    out = []
    for m in NUMBERS.finditer(text):
        v = re.sub(r"\s+", " ", m.group(0)).strip(" ,;([")
        if v.lower() not in (o.lower() for o in out):
            out.append(v)
        if len(out) == 5:
            break
    return out


def read_source(src):
    try:
        root = ET.fromstring(get(src["url"]).lstrip())
    except Exception as e:  # one bad feed must not stop the others
        return src, [], f"{type(e).__name__}: {str(e)[:80]}"
    items = [el for el in root.iter() if local(el.tag) in ("item", "entry")]
    out = []
    for node in items:
        f, cats = {}, []
        for ch in node:
            n = local(ch.tag)
            if n == "category":
                cats.append(ch.text or ch.get("term") or "")
            elif n == "link" and not (ch.text or "").strip():
                if ch.get("rel", "alternate") == "alternate":
                    f.setdefault("link", ch.get("href", ""))
            elif n == "content" and ch.get("url"):
                continue
            else:
                text = "".join(ch.itertext()) if n in ("title", "description", "summary", "content") else (ch.text or "")
                f.setdefault(n, text)
        s = story(src, node, f, cats)
        if s:
            out.append(s)
        if len(out) >= src.get("max", 20):
            break
    return src, out, "" if items else "no items"


def story(src, node, f, cats):
    title = clean(f.get("title")).replace("\n", " ")
    title = re.sub(r"\s*\(arXiv:.*$", "", title)
    url = safe_url(f.get("link") or f.get("guid"))
    when = parse_date(f.get("pubdate") or f.get("published") or f.get("date") or f.get("updated"))
    if not title or not url or not when or NOW - when > timedelta(days=KEEP_DAYS) or JUNK.search(title):
        return None
    raw_desc = f.get("description") or f.get("summary") or ""
    raw_body = f.get("encoded") or f.get("content") or ""
    desc = re.sub(r"(?s)^arXiv:.*?Abstract:\s*", "", clean(raw_desc))
    body, cat = clean(raw_body), " ; ".join(cats)
    paper = bool(src.get("paper"))
    lead = f"{title}\n{desc[:900]}\n{cat}"
    if "needs" in src and not re.search(src["needs"], lead, re.I):
        return None
    if "needs_category" in src and not re.search(src["needs_category"], cat, re.I):
        return None
    if "needs_url" in src and not re.search(src["needs_url"], url, re.I):
        return None

    sec = src["section"]
    scored = []
    for t in TOPICS:
        if t["s"] != sec:
            continue
        n = 3 * len(t["re"].findall(title)) + min(3, len(t["re"].findall(desc[:900] + "\n" + cat)))
        if n:
            scored.append((n, t["id"]))
    topics = [t for _, t in sorted(scored, key=lambda p: -p[0])]
    if "require" in src and not set(src["require"]) & set(topics):
        return None
    if src.get("require_any") and not topics:
        return None
    topics = topics[:4]
    topics += [t for t in src.get("tags", []) if t not in topics]
    if not topics:
        topics = ["discovery" if sec == "bio" else "culture"]

    # Background: terms in the headline first, then in the text.
    terms = [(0 if g["re"].search(title) else 1, i) for i, g in enumerate(GLOSSARY)
             if g["re"] and g["s"] == sec and g["re"].search(f"{title}\n{desc[:900]}")]
    ctx = [GLOSSARY[i]["t"] for _, i in sorted(terms)][:3]
    if paper:
        ctx = ctx[:2] + ["Preprint"]
    ents = [e["name"] for e in ENTITIES if e["s"] == sec and e["re"].search(f"{title}\n{desc[:400]}")][:3]

    alltext = f"{title}\n{desc}\n{body[:4000]}"
    cross = (sec == "bio" and bool(re.search(r"\b(textiles?|fabrics?|leather|fashion|clothing|garments?|spider silk)\b", lead, re.I))
             or sec == "fashion" and bool(re.search(r"\b(biotech\w*|mycelium|biomaterials?|bio-?fabricat\w*|lab-grown|microbes?|enzymes?|bacteria)\b", lead, re.I)))
    s = {"id": hashlib.sha1(url.encode()).hexdigest()[:12], "s": sec, "src": src["id"], "source": src["name"],
         "title": title, "url": url, "date": when.strftime("%Y-%m-%dT%H:%M:%SZ"),
         "summary": summarise(title, desc, body, paper), "topics": topics, "ctx": ctx, "ents": ents}
    img = image(node, raw_desc + raw_body)
    if img:
        s["img"] = img
    if paper:
        s["paper"] = 1
    if cross:
        s["cross"] = 1
    # Useful to someone building a label: clearly about it, not a passing mention.
    weight = {t: n for n, t in scored}
    build = sum(weight.get(t, 0) for t in ("emerging", "founder", "materials"))
    near = max(weight.get("craft", 0), weight.get("sustain", 0), weight.get("designers", 0))
    if sec == "fashion" and (build >= 2 or near >= 3 or src["id"] == "juststyle") or cross:
        s["studio"] = 1
    if title.startswith("STAT+"):
        s["paywall"], s["title"] = 1, re.sub(r"^STAT\+:?\s*", "", title)
    if sec == "bio" and (nums := numbers(f"{title}\n{desc}\n{body[:6000]}")):
        s["nums"] = nums
    return s


STOP = set("the a an and or of to in on for with at by from is are as its it this that how why what after new says will be has have".split())


def words(t):
    return {w for w in re.findall(r"[a-z0-9]{3,}", t.lower()) if w not in STOP}


def merge(stories):
    """Fold different outlets' coverage of one event into a single story."""
    kept = []
    for s in sorted(stories, key=lambda s: s["date"], reverse=True):
        w = words(s["title"])
        for k, kw in kept:
            if k["s"] == s["s"] and len(w & kw) >= 4 and len(w & kw) / max(1, len(w | kw)) >= 0.45:
                if s["src"] != k["src"] and all(a["url"] != s["url"] for a in k.setdefault("also", [])):
                    k["also"].append({"source": s["source"], "title": s["title"], "url": s["url"]})
                for a in s.get("also", []):
                    if a["url"] != k["url"] and all(b["url"] != a["url"] for b in k.setdefault("also", [])):
                        k["also"].append(a)
                break
        else:
            kept.append((s, w))
    return [k for k, _ in kept]


def wiki_for(stories):
    cache = json.loads(WIKI.read_text("utf-8")) if WIKI.exists() else {}
    want = {n for s in stories for n in s["ents"]}
    for e in ENTITIES:
        old = cache.get(e["name"])
        if e["name"] not in want or old and time.time() - old["at"] < WIKI_DAYS * 86400:
            continue
        try:
            d = json.loads(get("https://en.wikipedia.org/api/rest_v1/page/summary/" +
                               urllib.parse.quote(urllib.parse.unquote(e["wiki"]), safe="")))
            if d.get("type") != "standard":
                raise ValueError(f"page type {d.get('type')}")
            text = d["extract"]
            cut = " ".join(re.split(r"(?<=[a-z0-9)]\.)\s+(?=[A-Z])", text)[:2])
            cache[e["name"]] = {"text": cut[:380].rsplit(" ", 1)[0] + "…" if len(cut) > 380 else cut,
                                "url": d["content_urls"]["desktop"]["page"], "at": int(time.time())}
            time.sleep(0.6)
        except Exception as err:
            print(f"  wiki {e['name']}: {err}", file=sys.stderr)
    return cache


def main():
    old = json.loads(FEED.read_text("utf-8")) if FEED.exists() else {"stories": []}
    fresh, status = {}, []
    with ThreadPoolExecutor(10) as pool:
        for src, items, err in pool.map(read_source, SOURCES):
            print(f"{src['id']:14} {len(items):3} {err}")
            status.append({"name": src["name"], "s": src["section"], "n": len(items), "ok": not err})
            fresh.update({s["id"]: s for s in items})
    if not any(s["ok"] for s in status):
        sys.exit("Every source failed; keeping the previous stories.")
    limit = (NOW - timedelta(days=KEEP_DAYS)).strftime("%Y-%m-%dT%H:%M:%SZ")
    active = {s["id"] for s in SOURCES}
    pool_ = {s["id"]: s for s in old["stories"] if s["date"] > limit and s["src"] in active}
    pool_.update(fresh)
    stories = merge(pool_.values())
    stories = [s for sec in ("bio", "fashion") for s in [x for x in stories if x["s"] == sec][:KEEP_PER_SECTION]]
    stories.sort(key=lambda s: s["date"], reverse=True)
    wiki = wiki_for(stories)
    WIKI.write_text(json.dumps(wiki, ensure_ascii=False, indent=0, sort_keys=True), "utf-8")
    used = {n for s in stories for n in s["ents"]}
    out = {"updated": NOW.strftime("%Y-%m-%dT%H:%M:%SZ"), "sources": status,
           "topics": {t["id"]: {"label": t["label"], "s": t["s"], "bg": TOPIC_BG[t["id"]]} for t in TOPICS},
           "glossary": {g["t"]: {"b": g["b"], "l": g["l"]} for g in GLOSSARY},
           "wiki": {k: {"text": v["text"], "url": v["url"]} for k, v in wiki.items() if k in used},
           "stories": stories}
    FEED.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), "utf-8")
    print(f"{len(stories)} stories, {FEED.stat().st_size // 1024} KB")


if __name__ == "__main__":
    main()
