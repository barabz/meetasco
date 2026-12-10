"""Local duplicate-card detection (no external AI, no extra packages).

score = weighted mix of
  - title word overlap (after stop-words, light stemming and a small synonym map)
  - title character-trigram similarity (catches typos / word-order changes)
  - description word overlap (cosine), when both cards have a description
"""
import math
import re
from collections import Counter

STOP = set("""a an the and or but if of to in on at by for with from into onto over under is are was were be been being
this that these those it its as up down out off do does did done can could should would will may might must need
please new task card ticket todo to-do make add update create our your my we you i they them their there here
when while then than so very just also about after before again more most some any each every all both
""".split())

SYNONYMS = {
    "fix": "fix", "fixing": "fix", "repair": "fix", "resolve": "fix", "solve": "fix", "patch": "fix",
    "bug": "bug", "issue": "bug", "error": "bug", "problem": "bug", "defect": "bug", "glitch": "bug",
    "login": "login", "signin": "login", "sign-in": "login", "logon": "login", "log-in": "login",
    "logout": "logout", "signout": "logout",
    "page": "page", "screen": "page", "view": "page",
    "renew": "renew", "renewal": "renew", "refresh": "renew", "rotate": "renew",
    "cert": "certificate", "certificate": "certificate", "ssl": "ssl", "tls": "ssl", "https": "ssl",
    "a11y": "accessibility", "accessibility": "accessibility", "accessible": "accessibility",
    "dnd": "drag", "drag": "drag", "dragging": "drag", "drop": "drop",
    "polish": "polish", "smooth": "polish", "improve": "polish", "improvement": "polish", "tweak": "polish",
    "doc": "docs", "docs": "docs", "documentation": "docs", "readme": "docs",
    "notes": "notes", "note": "notes", "changelog": "notes",
    "publish": "publish", "release": "release", "ship": "release", "deploy": "release",
    "kanban": "board", "board": "board",
    "mockup": "mockup", "mockups": "mockup", "wireframe": "mockup", "design": "design",
    "slow": "speed", "smoother": "polish", "issues": "bug", "errors": "bug", "bugs": "bug", "faster": "speed", "speed": "speed", "performance": "speed", "perf": "speed",
}


def _stem(w: str) -> str:
    if w.endswith(("us", "ss", "is")):      # focus, access, analysis: leave alone
        return w
    for suf in ("ations", "ation", "ings", "ing", "ies", "ed", "es", "s"):
        if len(w) > len(suf) + 2 and w.endswith(suf):
            return w[: -len(suf)] + ("y" if suf == "ies" else "")
    return w


def tokens(text: str) -> list:
    words = re.findall(r"[a-z0-9]+(?:-[a-z0-9]+)?", (text or "").lower())
    out = []
    for w in words:
        if w in STOP or len(w) < 2 or w.isdigit():
            continue
        if w in SYNONYMS:            # known word: map it, don't stem it
            out.append(SYNONYMS[w])
            continue
        st = _stem(w)
        out.append(SYNONYMS.get(st, st))
    return out


def _trigrams(s: str) -> Counter:
    s = re.sub(r"[^a-z0-9 ]", " ", (s or "").lower())
    s = " " + re.sub(r"\s+", " ", s).strip() + " "
    return Counter(s[i:i + 3] for i in range(len(s) - 2))


def _dice(a: Counter, b: Counter) -> float:
    if not a or not b:
        return 0.0
    inter = sum((a & b).values())
    return 2 * inter / (sum(a.values()) + sum(b.values()))


def _jaccard(a: set, b: set) -> float:
    return len(a & b) / len(a | b) if a and b else 0.0


def _cosine(a: list, b: list) -> float:
    ca, cb = Counter(a), Counter(b)
    if not ca or not cb:
        return 0.0
    dot = sum(ca[k] * cb[k] for k in ca)
    return dot / (math.sqrt(sum(v * v for v in ca.values())) * math.sqrt(sum(v * v for v in cb.values())))


def _strip_md(text: str) -> str:
    text = re.sub(r"^\s*[-*]\s+\[[ xX]?\]\s*", " ", text or "", flags=re.M)   # checklist markers
    text = re.sub(r"^\s*>.*$", " ", text, flags=re.M)                          # revision notes
    return re.sub(r"[#*`_>\[\]()]", " ", text)


LOW_SIGNAL = set("get one also what when where which this that there their them they have work need make sure much many some any every each thing things way lot new use used using want like just more most only well good".split())


def _top_shared(a: list, b: list, skip: set, limit: int = 8) -> list:
    """The most telling words both texts use: frequent in both, not too generic, not already in the titles."""
    ca, cb = Counter(a), Counter(b)
    common = [w for w in ca.keys() & cb.keys() if w not in skip and w not in LOW_SIGNAL and len(w) >= 4]
    common.sort(key=lambda w: (min(ca[w], cb[w]), len(w)), reverse=True)
    return sorted(common[:limit])


def breakdown(title_a: str, desc_a: str, title_b: str, desc_b: str) -> dict:
    """The parts that make up the score, each 0-100, plus the shared (normalised) words."""
    ta, tb = tokens(title_a), tokens(title_b)
    da, db = tokens(_strip_md(desc_a)), tokens(_strip_md(desc_b))
    has_desc = len(da) >= 3 and len(db) >= 3
    return {
        "title_words": round(_jaccard(set(ta), set(tb)) * 100),
        "title_text": round(_dice(_trigrams(title_a), _trigrams(title_b)) * 100),
        "description": round(_cosine(da, db) * 100) if has_desc else None,
        "shared_title": sorted(set(ta) & set(tb)),
        "shared_desc": _top_shared(ta + da, tb + db, set(ta) & set(tb)),
    }


def matched_words(text: str, shared: set) -> list:
    """Original words in `text` whose normalised form is one of the shared tokens (for highlighting)."""
    out = set()
    for w in re.findall(r"[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?", text or ""):
        t = tokens(w)
        if t and t[0] in shared:
            out.add(w.lower())
    return sorted(out, key=len, reverse=True)


def similarity(title_a: str, desc_a: str, title_b: str, desc_b: str) -> tuple:
    """Return (score 0-100, shared words)."""
    ta, tb = tokens(title_a), tokens(title_b)
    da, db = tokens(_strip_md(desc_a)), tokens(_strip_md(desc_b))
    word = _jaccard(set(ta), set(tb))
    tri = _dice(_trigrams(title_a), _trigrams(title_b))
    if len(da) >= 3 and len(db) >= 3:
        desc = _cosine(da, db)
        raw = 0.5 * word + 0.25 * tri + 0.25 * desc
    else:
        raw = 0.62 * word + 0.38 * tri
    # a strong title match on its own is enough
    raw = max(raw, 0.9 * word if len(set(ta) & set(tb)) >= 3 else 0)
    shared = sorted(set(ta) & set(tb)) + [w for w in sorted(set(da) & set(db)) if w not in ta][:4]
    return round(min(1.0, raw) * 100), shared[:8]


THRESHOLD = 45   # flag at or above this score
