"""Shared helpers for the rule-based scrapers in scripts/scrape/.

Every scraper writes research/scraped/<qid>.json:
  {"qid": "...", "scraper": "scripts/scrape/<name>.py", "generated": "YYYY-MM-DD",
   "sources": ["https://github.com/owner/repo@<sha>", ...],
   "answers": [{"answer": "TowerTracker", "aliases": ["tower tracker"], "note": "short provenance",
                "signals": {...rule-based counts, e.g. repos/teams/years...}}]}
Scraped files hold ONLY rule-derived names (nothing invented). Tiers live separately in
research/scraped/tiers/<qid>.json (an LLM judgement pass), and scripts/merge_research.py folds both in.
"""
import json, os, re, shutil, subprocess, sys, tempfile, unicodedata, datetime, pathlib, contextlib, urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[2]
OUT = ROOT / "research" / "scraped"
UA = {"User-Agent": "battallion-scraper"}


def norm(s: str) -> str:
    """Python port of normalize() in src/lib/core.ts (what the matcher compares)."""
    t = unicodedata.normalize("NFKD", s)
    t = re.sub(r"[̀-ͯ]", "", t).lower().strip()
    t = t.replace("&", " and ").replace("+", " plus ").replace("#", " sharp ")
    t = re.sub(r"^the\s+", "", t)
    words = [w for w in re.split(r"[^a-z0-9]+", t) if w]
    if words and len(words[-1]) > 3 and re.search(r"[^sui]s$", words[-1]):
        words[-1] = words[-1][:-1]
    return "".join(words)


def split_words(name: str) -> str:
    """TowerTracker -> 'tower tracker', voronoi_core -> 'voronoi core', BFS20 -> 'bfs 20', HTTPServer -> 'http server'."""
    s = re.sub(r"[_\-.]+", " ", name)
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", s)
    s = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1 \2", s)
    s = re.sub(r"([A-Za-z])([0-9])", r"\1 \2", s)
    return re.sub(r"\s+", " ", s).strip().lower()


def aliases_for(name: str, extra=()) -> list:
    """Aliases that the matcher can't already derive: the spaced lowercase form only when it differs in
    normalized key (it usually doesn't, normalize() drops spaces/case/_), plus any explicit extras.
    Duplicates (same normalized key as the answer or each other) are dropped."""
    seen = {norm(name)}
    out = []
    for a in [split_words(name), *extra]:
        k = norm(a)
        if k and k not in seen:
            seen.add(k); out.append(a)
    return out


def run(cmd, cwd=None, check=True):
    return subprocess.run(cmd, cwd=cwd, check=check, capture_output=True, text=True)


@contextlib.contextmanager
def tempdir(prefix="bt-scrape-"):
    d = tempfile.mkdtemp(prefix=prefix)
    try:
        yield pathlib.Path(d)
    finally:
        shutil.rmtree(d, ignore_errors=True)


def shallow_clone(url: str, dest: pathlib.Path, ref: str | None = None) -> str | None:
    """git clone --depth 1 (optionally a branch/tag). Returns the HEAD sha, or None if the clone failed."""
    cmd = ["git", "clone", "--depth", "1", "--quiet", "--single-branch", "--no-tags"]
    if ref:
        cmd += ["--branch", ref]
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_LFS_SKIP_SMUDGE": "1"}
    r = subprocess.run(cmd + [url, str(dest)], capture_output=True, text=True, env=env)
    if r.returncode != 0:
        print(f"  ! clone failed {url}: {r.stderr.strip()[:200]}", file=sys.stderr)
        return None
    return run(["git", "rev-parse", "HEAD"], cwd=dest).stdout.strip()


def fetch(url: str, binary=False):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        b = r.read()
    return b if binary else b.decode("utf-8", "replace")


def write(qid: str, scraper: str, sources: list, answers: list, extra: dict | None = None):
    """Dedupe by normalized key (first wins, later notes/signals merged), sort, write research/scraped/<qid>.json."""
    OUT.mkdir(parents=True, exist_ok=True)
    by = {}
    for a in answers:
        k = norm(a["answer"])
        if not k:
            continue
        if k in by:
            b = by[k]
            for al in a.get("aliases", []):
                if norm(al) not in {norm(x) for x in [b["answer"], *b.get("aliases", [])]}:
                    b.setdefault("aliases", []).append(al)
            continue
        by[k] = {"answer": a["answer"], "aliases": a.get("aliases", []), "note": a.get("note", ""),
                 **({"signals": a["signals"]} if a.get("signals") else {})}
    doc = {"qid": qid, "scraper": scraper, "generated": datetime.date.today().isoformat(),
           "sources": sources, **(extra or {}), "answers": sorted(by.values(), key=lambda a: a["answer"].lower())}
    p = OUT / f"{qid}.json"
    p.write_text(json.dumps(doc, indent=1, ensure_ascii=False) + "\n")
    print(f"{qid}: {len(doc['answers'])} answers -> {p.relative_to(ROOT)}")
    return doc
