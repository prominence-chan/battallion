"""Rule-based scrapers for MIT Battlecode engine / official-site prompts.

Owns: mit-unit-any-year, mit-structure-any-year, game-action-exception-type, bc2011-component,
      bc2025-robotcontroller-method, bc2024-map, mit-game-title, mit-champion, mit-finalist-2023-2026.

Sources (all public, pinned):
  * engine enums read as single raw files from GitHub at a resolved commit sha (no clones needed):
    battlecode/* engine repos (2016-2026) and the community mirrors of older engines/javadocs that the
    live questions already cite (2009, 2010, 2011, 2012, 2013, 2014, 2015), plus the OCW 6.370 RoboCraft javadoc.
  * battlecode.org/past.html (titles + overall champions), api.battlecode.org (final-tournament matches,
    bc24 map list).

Rules (no hand-typed answer lists):
  * enum constants are parsed from the Java source (comments stripped, so commented-out constants such
    as the 2014 WALL/MEDBAY leftovers are ignored) or from javadoc "Enum Constant Detail" anchors.
    Constants annotated @Deprecated (or javadoc blocks saying "Deprecated") are skipped (none currently are).
  * structure vs unit, per year, from the engine itself: an isBuilding/isEncampment constructor flag,
    an isBuilding()/is_structure() predicate, canMove()/isRobotType() complements, SPEED == 0 (2019 specs),
    movementCooldown == -1 (2023), "no move delay listed" (2012 javadoc), chassis motor == BUILDING_MOTOR (2011).
    Tiny name rule: HQ (2013/2014) is treated as a structure (it has no move ability in those engines).
    2025 tower levels (LEVEL_ONE_/TWO_/THREE_) are folded into one answer each.
    Units = every robot/unit type that is not a structure; 2011 units = chassis that have a non-building motor.
  * maps: *.map24 files in battlecode24 engine/src/main/battlecode/world/resources (the shipped map pack),
    union the public maps listed by api.battlecode.org/api/episode/bc24/map/. Files under world/maps
    (test fixtures, e.g. test2.map24) are skipped.
  * RobotController methods: method declarations in the 2025 RobotController interface (no @Deprecated ones).
  * finalists: every team name appearing as a participant in the final-tournament matches (API).
  * champions/titles: <p class="winner"> [team] and <span class="year-name"> on battlecode.org/past.html.
"""
import argparse, html, json, os, re, subprocess, sys, urllib.request, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import common
from common import fetch, write, split_words

SCRAPER = "scripts/scrape/mit_engine.py"
RAW = "https://raw.githubusercontent.com/{repo}/{sha}/{path}"
GH_ENV = {**os.environ, "GH_CONFIG_DIR": os.environ.get("GH_CONFIG_DIR", os.path.expanduser("~/.config/gh-prominence"))}
_sha_cache = {}


def gh_json(path):
    try:
        r = subprocess.run(["gh", "api", path], capture_output=True, text=True, env=GH_ENV, timeout=120)
        if r.returncode == 0:
            return json.loads(r.stdout)
    except FileNotFoundError:
        pass
    return json.loads(fetch("https://api.github.com/" + path))


def head_sha(repo):
    if repo not in _sha_cache:
        br = gh_json(f"repos/{repo}")["default_branch"]
        _sha_cache[repo] = gh_json(f"repos/{repo}/commits/{br}")["sha"]
    return _sha_cache[repo]


def gh_file(repo, path, sources):
    sha = head_sha(repo)
    src = f"https://github.com/{repo}@{sha}"
    if src not in sources:
        sources.append(src)
    return fetch(RAW.format(repo=repo, sha=sha, path=path))


def api_json(url):
    return json.loads(fetch(url))


# ---------------------------------------------------------------- parsers
def strip_comments(src):
    src = re.sub(r"/\*.*?\*/", " ", src, flags=re.S)
    return re.sub(r"//[^\n]*", " ", src)


def split_top(s, sep=","):
    out, depth, cur = [], 0, ""
    for ch in s:
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        if ch == sep and depth == 0:
            out.append(cur); cur = ""
        else:
            cur += ch
    if cur.strip():
        out.append(cur)
    return out


def java_enum(src, name):
    """-> (list of (CONST, [args]), {param_name: index}). Skips @Deprecated constants."""
    raw = src
    src = strip_comments(src)
    m = re.search(r"\benum\s+%s\s*\{" % name, src)
    body = src[m.end():]
    depth, end = 0, len(body)
    for i, ch in enumerate(body):
        if ch in "({":
            depth += 1
        elif ch in ")}":
            if depth == 0:
                end = i; break
            depth -= 1
        elif ch == ";" and depth == 0:
            end = i; break
    consts = []
    for item in split_top(body[:end]):
        item = item.strip()
        dep = "@Deprecated" in item
        item = re.sub(r"@\w+(\([^)]*\))?", "", item).strip()
        mm = re.match(r"([A-Z][A-Z0-9_]*)\s*(\((.*)\))?\s*$", item, re.S)
        if not mm or dep:
            continue
        args = [a.strip() for a in split_top(mm.group(3) or "")]
        consts.append((mm.group(1), args))
    params = {}
    pm = re.search(r"\n\s*(?:private\s+)?%s\s*\(([^)]*)\)\s*\{" % name, src)
    if pm:
        for i, p in enumerate(split_top(pm.group(1))):
            params[p.split()[-1]] = i
    return consts, params


def java_predicate(src, method):
    """Constant names referenced in a boolean predicate body, e.g. isBuilding() { return this == HQ || ... }."""
    src = strip_comments(src)
    m = re.search(r"boolean\s+%s\s*\(\s*\)\s*\{(.*?)\n\s*\}" % method, src, re.S)
    return set(re.findall(r"this\s*==\s*(?:\w+\.)?([A-Z][A-Z0-9_]*)", m.group(1))) if m else set()


def javadoc_constants(page):
    """Constants from an old-style javadoc page: anchors in the "Enum Constant Detail" section (or "Field
    Detail" for pre-enum classes like RoboCraft's RobotType). Inherited fields (listed only in the summary,
    e.g. RoboCraft ObjectType.FLAG/MINE) are therefore not picked up."""
    i = page.find("Enum Constant Detail")
    if i < 0:
        i = page.find("Field Detail")
    ends = [k for k in (page.find("Constructor Detail", i), page.find("Method Detail", i)) if k > 0]
    sect = page[i:min(ends) if ends else len(page)]
    out = []
    for m in re.finditer(r'<A NAME="([A-Z][A-Z0-9_]*)"><!-- --></A><H3>\s*\1\s*</H3>(.*?)(?=<A NAME=|$)', sect, re.S):
        text = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", m.group(2))))
        if re.search(r"\bDeprecated\b", text):
            continue
        out.append((m.group(1), text))
    if i < 0 or not out:
        raise ValueError("no constant detail section found")
    return out


def human(const):
    return split_words(const).title()


def truthy(v):
    return v.strip() == "true"


# ---------------------------------------------------------------- unit / structure enums per year
def robot_types(sources):
    """-> list of dicts {const, year, kind: unit|structure, src} across all years."""
    rows = []

    def add(year, const, structure, src):
        rows.append({"const": const, "year": year, "kind": "structure" if structure else "unit", "src": src})

    # RoboCraft (OCW 6.370 javadoc; robocraft.common.RobotType); no stationary types
    url = "https://ocw.mit.edu/ans7870/6/6.370/contestants/spec/javadoc/robocraft/common/RobotType.html"
    sources.append(url)
    for c, _ in javadoc_constants(fetch(url)):
        add("2005", c, False, "RoboCraft RobotType javadoc")
    # 2009 (javadoc; no buildings that year)
    for c, _ in javadoc_constants(gh_file("ajpalkovic/b2009", "doc/battlecode/common/RobotType.html", sources)):
        add("2009", c, False, "BC2009 RobotType")
    # 2010 (source; isBuilding constructor flag)
    consts, params = java_enum(gh_file("ckwang/Battlecode-2010", "common-source/RobotType.java", sources), "RobotType")
    for c, a in consts:
        add("2010", c, truthy(a[params["isBuilding"]]), "BC2010 RobotType")
    # 2011 (Chassis: building iff motor is BUILDING_MOTOR; DUMMY/DEBRIS have no motor -> not a robot type)
    consts, _ = java_enum(gh_file("pwnall/battlecode-server", "src/main/battlecode/common/Chassis.java", sources), "Chassis")
    for c, a in consts:
        motor = a[-1] if a else "null"
        if motor == "null":
            continue
        add("2011", c, motor.endswith("BUILDING_MOTOR"), "BC2011 Chassis")
    # 2012 (javadoc; stationary iff no move delay listed)
    for c, text in javadoc_constants(gh_file("Cixelyn/bcode2012-bot", "doc/battlecode/common/RobotType.html", sources)):
        add("2012", c, "Move Delay" not in text, "BC2012 RobotType")
    # 2013 (isEncampment flag; HQ by name rule)
    consts, params = java_enum(gh_file("bovard/battlecode-server-2013-java18", "src/main/battlecode/common/RobotType.java", sources), "RobotType")
    for c, a in consts:
        add("2013", c, truthy(a[params["isEncampment"]]) or c == "HQ", "BC2013 RobotType")
    # 2014 (isBuilding flag; HQ by name rule)
    consts, params = java_enum(gh_file("kkme/battlecode-server-2014", "src/main/battlecode/common/RobotType.java", sources), "RobotType")
    for c, a in consts:
        add("2014", c, truthy(a[params["isBuilding"]]) or c == "HQ", "BC2014 RobotType")
    # 2015, 2016 (isBuilding flag)
    for year, repo in (("2015", "bovard/battlecode-server-2015"), ("2016", "battlecode/battlecode-server-2016")):
        consts, params = java_enum(gh_file(repo, "src/main/battlecode/common/RobotType.java", sources), "RobotType")
        for c, a in consts:
            add(year, c, truthy(a[params["isBuilding"]]), f"BC{year} RobotType")
    # 2017 (no stationary robot types; trees are not RobotTypes)
    consts, _ = java_enum(gh_file("battlecode/battlecode-server-2017", "src/main/battlecode/common/RobotType.java", sources), "RobotType")
    for c, _ in consts:
        add("2017", c, False, "BC2017 RobotType")
    # 2018 (Rust UnitType + is_structure())
    rs = strip_comments(gh_file("battlecode/battlecode-2018", "battlecode-engine/src/unit.rs", sources))
    body = re.search(r"pub enum UnitType\s*\{(.*?)\}", rs, re.S).group(1)
    struct = re.search(r"fn is_structure\(self\)\s*->\s*bool\s*\{(.*?)\n    \}", rs, re.S).group(1)
    structs = set(re.findall(r"(\w+)\s*=>\s*true", struct))
    for name in re.findall(r"^\s*([A-Z]\w*)\s*=\s*\d+", body, re.M):
        add("2018", name.upper(), name in structs, "BC2018 UnitType")
    # 2019 (coldbrew specs.json: SPEED 0 = structure)
    spec = json.loads(gh_file("battlecode/battlecode19", "coldbrew/specs.json", sources))
    names = [k for k in spec if isinstance(spec[k], int) and k not in ("RED", "BLUE")
             and re.fullmatch(r"[A-Z]+", k) and k not in ("MAX_ROUNDS", "MAX_TRADE", "MAX_ID")]
    names = sorted(names, key=lambda k: spec[k])
    for k in names:
        if spec[k] < len(spec["UNITS"]):
            add("2019", k, spec["UNITS"][spec[k]]["SPEED"] == 0, "BC2019 specs.json")
    # 2020-2023 RobotType
    eng = "engine/src/main/battlecode/common/"
    for year, repo, rule in (("2020", "battlecode/battlecode20", ("method", "isBuilding")),
                             ("2021", "battlecode/battlecode21", ("method_not", "canMove")),
                             ("2022", "battlecode/battlecode22", ("method", "isBuilding")),
                             ("2023", "battlecode/battlecode23", ("param_eq", "movementCooldown", "-1"))):
        src = gh_file(repo, eng + "RobotType.java", sources)
        consts, params = java_enum(src, "RobotType")
        if rule[0] == "method":
            s = java_predicate(src, rule[1]); is_s = lambda c, a: c in s
        elif rule[0] == "method_not":
            s = java_predicate(src, rule[1]); is_s = lambda c, a: c not in s
        else:
            idx = params[rule[1]]; is_s = lambda c, a: a[idx] == rule[2]
        for c, a in consts:
            add(year, c, is_s(c, a), f"BC{year} RobotType")
    # 2025, 2026 UnitType (2025 towers = !isRobotType())
    for year, repo in (("2025", "battlecode/battlecode25"), ("2026", "battlecode/battlecode26")):
        src = gh_file(repo, eng + "UnitType.java", sources)
        consts, _ = java_enum(src, "UnitType")
        robots = java_predicate(src, "isRobotType")
        for c, _ in consts:
            add(year, c, c not in robots, f"BC{year} UnitType")
    return rows


def group_types(rows, kind):
    by = {}
    for r in rows:
        if r["kind"] != kind:
            continue
        const = r["const"]
        base = re.sub(r"^LEVEL_(ONE|TWO|THREE)_", "", const)
        key = common.norm(base)
        e = by.setdefault(key, {"base": base, "consts": [], "years": [], "srcs": []})
        if const not in e["consts"]:
            e["consts"].append(const)
        if r["year"] not in e["years"]:
            e["years"].append(r["year"])
        if r["src"] not in e["srcs"]:
            e["srcs"].append(r["src"])
    out = []
    for e in by.values():
        chassis = any(s.endswith("Chassis") for s in e["srcs"])
        base = e["base"]
        name = (base if len(base) <= 3 else human(base)) + (" chassis" if chassis else "")  # HQ, TTM stay acronyms
        aliases = [c for c in dict.fromkeys([base, *e["consts"]]) if c != name and not (chassis and common.norm(c) == common.norm(name))]
        out.append({"answer": name, "aliases": aliases,
                    "note": "; ".join(e["srcs"]),
                    "signals": {"years": sorted(e["years"]), "n_years": len(e["years"]), "constants": e["consts"]}})
    return out


def scrape_units_structures(only):
    sources = []
    rows = robot_types(sources)
    if not only or only == "mit-unit-any-year":
        write("mit-unit-any-year", SCRAPER, sources, group_types(rows, "unit"))
    if not only or only == "mit-structure-any-year":
        write("mit-structure-any-year", SCRAPER, sources, group_types(rows, "structure"))


# ---------------------------------------------------------------- GameActionExceptionType
GAET_JAVA = [("2010", "ckwang/Battlecode-2010", "common-source/GameActionExceptionType.java"),
             ("2011", "pwnall/battlecode-server", "src/main/battlecode/common/GameActionExceptionType.java"),
             ("2013", "bovard/battlecode-server-2013-java18", "src/main/battlecode/common/GameActionExceptionType.java"),
             ("2014", "kkme/battlecode-server-2014", "src/main/battlecode/common/GameActionExceptionType.java"),
             ("2015", "bovard/battlecode-server-2015", "src/main/battlecode/common/GameActionExceptionType.java"),
             ("2016", "battlecode/battlecode-server-2016", "src/main/battlecode/common/GameActionExceptionType.java"),
             ("2017", "battlecode/battlecode-server-2017", "src/main/battlecode/common/GameActionExceptionType.java")] + \
            [(str(2000 + y), f"battlecode/battlecode{y}", "engine/src/main/battlecode/common/GameActionExceptionType.java")
             for y in (20, 21, 22, 23, 24, 25, 26)]
GAET_DOC = [("2009", "ajpalkovic/b2009", "doc/battlecode/common/GameActionExceptionType.html"),
            ("2010", "ckwang/Battlecode-2010", "doc/battlecode/common/GameActionExceptionType.html"),
            ("2011", "elcasteel/battlecode-pancake", "doc/battlecode/common/GameActionExceptionType.html"),
            ("2012", "Cixelyn/bcode2012-bot", "doc/battlecode/common/GameActionExceptionType.html")]


def scrape_gaet():
    sources, years = [], {}
    for year, repo, path in GAET_JAVA:
        for c, _ in java_enum(gh_file(repo, path, sources), "GameActionExceptionType")[0]:
            years.setdefault(c, set()).add(year)
    for year, repo, path in GAET_DOC:
        for c, _ in javadoc_constants(gh_file(repo, path, sources)):
            years.setdefault(c, set()).add(year)
    ans = [{"answer": c, "aliases": [split_words(c)], "note": "GameActionExceptionType BC" + ", ".join(sorted(y)),
            "signals": {"years": sorted(y), "n_years": len(y)}} for c, y in years.items()]
    write("game-action-exception-type", SCRAPER, sources, ans)


# ---------------------------------------------------------------- 2011 components / chassis
def scrape_bc2011():
    sources = []
    src_ct = gh_file("pwnall/battlecode-server", "src/main/battlecode/common/ComponentType.java", sources)
    src_ch = gh_file("pwnall/battlecode-server", "src/main/battlecode/common/Chassis.java", sources)
    doc_ct = gh_file("elcasteel/battlecode-pancake", "doc/battlecode/common/ComponentType.html", sources)
    doc_ch = gh_file("elcasteel/battlecode-pancake", "doc/battlecode/common/Chassis.html", sources)
    ans = []
    comp = {c: a for c, a in java_enum(src_ct, "ComponentType")[0]}
    for c, _ in javadoc_constants(doc_ct):
        comp.setdefault(c, None)
    for c, a in comp.items():
        cls = a[6].strip() if a and len(a) > 6 else "?"
        ans.append({"answer": human(c), "aliases": [c], "note": f"BC2011 ComponentType ({cls})",
                    "signals": {"in_source": a is not None, "class": cls}})
    ch = [c for c, _ in java_enum(src_ch, "Chassis")[0]] + [c for c, _ in javadoc_constants(doc_ch)]
    for c in dict.fromkeys(ch):
        ans.append({"answer": human(c) + " chassis", "aliases": [c], "note": "BC2011 Chassis"})
    write("bc2011-component", SCRAPER, sources, ans)


# ---------------------------------------------------------------- 2025 RobotController
def scrape_rc2025():
    sources = []
    src = strip_comments(gh_file("battlecode/battlecode25", "engine/src/main/battlecode/common/RobotController.java", sources))
    body = src[src.index("interface RobotController"):]
    names = {}
    for m in re.finditer(r"(@Deprecated\s+)?(?:[\w<>\[\],.]+\s+)+([a-z]\w*)\s*\([^)]*\)\s*(?:throws\s+[\w, ]+)?;", body):
        if m.group(1):
            continue
        names[m.group(2)] = names.get(m.group(2), 0) + 1
    ans = [{"answer": n, "aliases": [f"rc.{n}"], "note": "BC2025 RobotController", "signals": {"overloads": k}}
           for n, k in names.items()]
    write("bc2025-robotcontroller-method", SCRAPER, sources, ans)


# ---------------------------------------------------------------- 2024 maps
def scrape_bc24_maps():
    sources = []
    repo = "battlecode/battlecode24"
    sha = head_sha(repo)
    sources.append(f"https://github.com/{repo}@{sha}")
    tree = gh_json(f"repos/{repo}/git/trees/{sha}?recursive=1")["tree"]
    maps = {}
    for t in tree:
        p = t["path"]
        if p.endswith(".map24") and "/world/resources/" in p:
            maps.setdefault(pathlib.Path(p).stem, set()).add("engine resources")
    url = "https://api.battlecode.org/api/episode/bc24/map/"
    sources.append(url)
    for m in api_json(url):
        if m.get("is_public"):
            maps.setdefault(m["name"], set()).add("api map list")
    ans = [{"answer": n, "aliases": [split_words(n)] if " " in split_words(n) else [], "note": "BC2024 map (" + ", ".join(sorted(s)) + ")",
            "signals": {"sources": sorted(s)}} for n, s in maps.items()]
    write("bc2024-map", SCRAPER, sources, ans)


# ---------------------------------------------------------------- past.html: titles + champions
def past_page(sources):
    url = "https://battlecode.org/past.html"
    sources.append(url)
    page = fetch(url)
    years = []
    for sec in re.split(r"(?=<h2 id=)", page)[1:]:
        y = re.search(r'class="year-num">(\d{4})<', sec)
        if not y:
            continue
        t = re.search(r'class="year-name">([^<]+)<', sec)
        w = re.search(r'class="winner">.*?<strong>\[(.*?)\]</strong>', sec, re.S)
        years.append((y.group(1), html.unescape(t.group(1)).strip() if t else None,
                      html.unescape(w.group(1)).strip() if w else None))
    return years


def scrape_past(only):
    sources = []
    years = past_page(sources)
    if not only or only == "mit-game-title":
        write("mit-game-title", SCRAPER, sources,
              [{"answer": t, "note": f"Battlecode {y} (battlecode.org/past.html)", "signals": {"year": y}} for y, t, _ in years if t])
    if not only or only == "mit-champion":
        ans = []
        for y, _, w in years:
            if w:
                al = [w.replace("’", "'")] if "’" in w else []
                ans.append({"answer": w, "aliases": al, "note": f"{y} champion (battlecode.org/past.html)", "signals": {"year": y}})
        write("mit-champion", SCRAPER, sources, ans)


# ---------------------------------------------------------------- finalists (API)
FINALS = [("bc23", "bc23final", "2023"), ("bc24", "bc24final", "2024"), ("bc25java", "bc25javafinal", "2025 Java"),
          ("bc25python", "bc25pythonfinal", "2025 Python"), ("bc26", "bc26final", "2026")]


def scrape_finalists():
    sources, teams = [], {}
    for ep, tid, label in FINALS:
        url = f"https://api.battlecode.org/api/compete/{ep}/match/tournament/?tournament_id={tid}"
        sources.append(url)
        while url:
            d = api_json(url)
            for m in d["results"]:
                for p in m.get("participants") or []:
                    e = teams.setdefault(common.norm(p["teamname"]), {"names": [], "years": []})
                    if p["teamname"] not in e["names"]:
                        e["names"].append(p["teamname"])
                    if label not in e["years"]:
                        e["years"].append(label)
            url = d.get("next")
    ans = [{"answer": e["names"][0], "aliases": e["names"][1:], "note": "MIT BC final tournament " + ", ".join(e["years"]),
            "signals": {"finals": e["years"], "n_finals": len(e["years"])}} for e in teams.values()]
    write("mit-finalist-2023-2026", SCRAPER, sources, ans)


JOBS = {"mit-unit-any-year": scrape_units_structures, "mit-structure-any-year": scrape_units_structures,
        "game-action-exception-type": scrape_gaet, "bc2011-component": scrape_bc2011,
        "bc2025-robotcontroller-method": scrape_rc2025, "bc2024-map": scrape_bc24_maps,
        "mit-game-title": scrape_past, "mit-champion": scrape_past, "mit-finalist-2023-2026": scrape_finalists}

if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--only")
    args = ap.parse_args()
    if args.only:
        f = JOBS[args.only]
        f(args.only) if f in (scrape_units_structures, scrape_past) else f()
    else:
        scrape_units_structures(None); scrape_gaet(); scrape_bc2011(); scrape_rc2025()
        scrape_bc24_maps(); scrape_past(None); scrape_finalists()
