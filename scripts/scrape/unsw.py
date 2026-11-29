"""UNSW Battlecode 2026 scrapers.

Sources (public, no auth):
  - https://github.com/unswcpmsoc/unswbc (official engine repo; shallow clone): engine/include/engine/*.h enums,
    engine/src/protocol.cc wire protocol, maps/*.map MAP_NAME lines, examples/*/helper.py
  - PyPI `unswbc` wheels (every release): unswbc/templates/python/helper.py and unswbc/templates/maps/*.map (HTTP range)
  - https://game.battlecode.au/tournaments/{sprint,qualifier,final}/__data.json (SvelteKit devalue payloads; archived season)
  - https://game.battlecode.au/leaderboard JS chunk holding the rank-tier table
unsw-2026-game-term is only partly rule-based (death reasons, protocol commands/headers, rank tiers, edge kinds,
game-end reasons); entity/mechanic words from the prose docs are left to the live list.
"""
import argparse, ast, json, re
import common
import pypi_wheel as pw

SCRAPER = "scripts/scrape/unsw.py"
REPO = "https://github.com/unswcpmsoc/unswbc"
SITE = "https://game.battlecode.au"
TOURNAMENTS = ("sprint", "qualifier", "final")


# ---------------------------------------------------------------- helpers
def devalue(arr):
    """Unflatten a SvelteKit devalue array (index-referenced JSON)."""
    memo = {}

    def h(i):
        if not isinstance(i, int) or i < 0:
            return None
        if i in memo:
            return memo[i]
        v = arr[i]
        if isinstance(v, list):
            if v and isinstance(v[0], str) and v[0] in ("Date", "Set", "Map", "BigInt", "RegExp", "null"):
                memo[i] = v[1:]
                return memo[i]
            out = []
            memo[i] = out
            out.extend(h(x) for x in v)
            return out
        if isinstance(v, dict):
            out = {}
            memo[i] = out
            for k, x in v.items():
                out[k] = h(x)
            return out
        memo[i] = v
        return v

    return h(0)


def page_data(path):
    d = json.loads(common.fetch(f"{SITE}{path}/__data.json"))
    merged = {}
    for n in d["nodes"]:
        if n and n.get("type") == "data":
            merged.update(devalue(n["data"]))
    return merged


_REPO = {}


def repo_files():
    """{relpath: text} for the files we read from a shallow clone of the official repo, plus 'sha'."""
    if _REPO:
        return _REPO
    with common.tempdir() as d:
        sha = common.shallow_clone(REPO + ".git", d / "r")
        root = d / "r"
        for p in root.rglob("*"):
            rel = p.relative_to(root).as_posix()
            if p.is_file() and (rel.startswith("engine/") and rel.endswith((".h", ".cc"))
                                or rel.startswith("maps/") and rel.endswith(".map")
                                or rel.startswith("examples/") and rel.endswith("helper.py")):
                _REPO[rel] = p.read_text(errors="replace")
        _REPO["sha"] = sha
    return _REPO


def wheels():
    rel = pw.releases("unswbc")
    vs = sorted((v for v in rel if any(f["filename"].endswith(".whl") for f in rel[v])), key=lambda v: [int(x) for x in v.split(".")])
    for v in vs:
        f = pw.pick_wheel(rel[v], prefer=("none-any",))
        yield v, pw.RemoteZip(f["url"], f["size"])


def cpp_enum(src, name):
    m = re.search(r"enum class " + name + r"\b[^{]*\{(.*?)\};", src, re.S)
    return [x.strip().split("=")[0].strip() for x in m.group(1).split(",") if x.strip()] if m else []


def split_camel(s):
    return re.sub(r"(?<=[a-z])(?=[A-Z])", " ", s)


# ---------------------------------------------------------------- qids
def q_helper_method():
    seen = {}
    srcs = []
    for v, z in wheels():
        for n in z.names():
            if n.endswith("templates/python/helper.py"):
                srcs.append((f"unswbc {v}", z.text(n)))
    r = repo_files()
    for rel, text in r.items():
        if rel.endswith("helper.py"):
            srcs.append((f"repo {rel}", text))
    for label, text in srcs:
        t = ast.parse(text)
        for node in t.body:
            if isinstance(node, ast.FunctionDef) and not node.name.startswith("_"):
                seen.setdefault(node.name, {"where": "module", "in": []})["in"].append(label)
            elif isinstance(node, ast.ClassDef) and not node.name.startswith("_"):
                for b in node.body:
                    if isinstance(b, ast.FunctionDef) and not b.name.startswith("_"):
                        seen.setdefault(b.name, {"where": node.name, "in": []})["in"].append(label)
    ans = []
    for name, info in seen.items():
        pkg = [x for x in info["in"] if x.startswith("unswbc ")]
        ans.append({"answer": name, "note": f"helper.py {info['where']}.{name}" if info["where"] != "module" else f"helper.py {name}()",
                    "signals": {"class": info["where"], "wheel_releases": len(dict.fromkeys(pkg)),
                                "first": pkg[0] if pkg else None, "last": pkg[-1] if pkg else None,
                                "repo_examples": sum(1 for x in info["in"] if x.startswith("repo "))}})
    return [f"https://pypi.org/project/unswbc/ wheels: unswbc/templates/python/helper.py (all releases)",
            f"{REPO}@{r['sha']} examples/*/helper.py"], ans


def q_map():
    r = repo_files()
    names = {}
    for rel, text in r.items():
        if rel.startswith("maps/") and rel.endswith(".map"):
            m = re.search(r"^MAP_NAME (.+)$", text, re.M)
            nm = m.group(1).strip() if m else rel.rsplit("/", 1)[1][:-4]
            names.setdefault(nm, {"src": set(), "files": set()})["src"].add("repo")
            names[nm]["files"].add(rel.rsplit("/", 1)[1][:-4])
    stems = {f for v in names.values() for f in v["files"]}
    for v, z in wheels():
        for n in z.names():
            if "/templates/maps/" in n and n.endswith(".map"):
                stem = n.rsplit("/", 1)[1][:-4]
                if stem not in stems:  # map shipped only in some wheel release: read its MAP_NAME
                    m = re.search(r"^MAP_NAME (.+)$", z.text(n), re.M)
                    nm = m.group(1).strip() if m else stem
                    names.setdefault(nm, {"src": set(), "files": set()})["files"].add(stem)
                    stems.add(stem)
                for nm, info in names.items():
                    if stem in info["files"]:
                        info["src"].add("pypi")
    for t in TOURNAMENTS:
        d = page_data(f"/tournaments/{t}")
        for g in games_of(d):
            if g.get("map"):
                names.setdefault(g["map"], {"src": set(), "files": set()})["src"].add(t)
    ans = [{"answer": nm, "aliases": common.aliases_for(nm, sorted(info["files"])),
            "note": "UNSW 2026 map (" + ", ".join(sorted(info["src"])) + ")", "signals": {"sources": sorted(info["src"])}}
           for nm, info in names.items()]
    return [f"{REPO}@{r['sha']} maps/*.map MAP_NAME", "https://pypi.org/project/unswbc/ wheels: unswbc/templates/maps/*.map"] + \
           [f"{SITE}/tournaments/{t}/__data.json" for t in TOURNAMENTS], ans


def games_of(d):
    if "series" in d:  # Grand Final
        for s in d["series"]:
            yield from s.get("games") or []
    t = d.get("tournament") or {}
    for rd in (t.get("rounds") or []) + (t.get("losersRounds") or []):
        for m in rd:
            yield from m.get("games") or []


def q_tournament_team():
    best = {}
    for t in TOURNAMENTS:
        d = page_data(f"/tournaments/{t}")
        if "series" in d:  # Grand Final: 10 qualified teams, all of them count
            for s in d["series"]:
                for side in ("a", "b"):
                    if s.get(side):
                        best.setdefault(s[side]["name"], []).append(f"final:{s['round']}")
            continue
        rounds = d["tournament"]["rounds"]
        for i, rd in enumerate(rounds):
            if len(rd) > 8:  # before the round of 16
                continue
            label = {8: "R16", 4: "QF", 2: "SF", 1: "F"}.get(len(rd), f"R{2 * len(rd)}")
            for m in rd:
                for side in ("a", "b"):
                    if m.get(side):
                        best.setdefault(m[side]["name"], []).append(f"{t}:{label}")
    ans = []
    for name, rs in best.items():
        rs = list(dict.fromkeys(rs))
        ans.append({"answer": name, "note": "UNSW 2026 " + ", ".join(rs), "signals": {"stages": rs}})
    return [f"{SITE}/tournaments/{t}/__data.json" for t in TOURNAMENTS], ans


def q_game_term():
    r = repo_files()
    hdr = "\n".join(v for k, v in r.items() if k.startswith("engine/include/"))
    proto = r.get("engine/src/protocol.cc", "")
    ans = []
    for m in cpp_enum(hdr, "DragonDeathReason"):
        ans.append({"answer": split_camel(m), "aliases": [m], "note": "DragonDeathReason (cause of death)", "signals": {"kind": "death"}})
    for m in cpp_enum(hdr, "EdgeKind"):
        if m != "Empty":
            ans.append({"answer": m, "note": "EdgeKind (map edge)", "signals": {"kind": "edge"}})
    for m in cpp_enum(hdr, "GameEndReason"):
        ans.append({"answer": split_camel(m), "aliases": [m], "note": "GameEndReason", "signals": {"kind": "game end"}})
    for c in dict.fromkeys(re.findall(r'command == "([A-Z_]+)"', proto)):
        ans.append({"answer": c, "note": "wire protocol bot command", "signals": {"kind": "command", "direction": "bot->engine"}})
    for lit in re.findall(r'"((?:[A-Z][A-Z_]+[^"]*))"', proto):
        for tok in re.findall(r"(?:^|\\n)([A-Z][A-Z_]{2,})\b", lit):
            if tok not in {a["answer"] for a in ans} and tok != "NESW":
                ans.append({"answer": tok, "note": "wire protocol engine->bot header", "signals": {"kind": "header", "direction": "engine->bot"}})
    helper = next((v for k, v in r.items() if k.endswith("helper.py")), "")
    for tok in re.findall(r'startswith\("([A-Z][A-Z_]+)"\)', helper):
        if tok not in {a["answer"] for a in ans}:
            ans.append({"answer": tok, "note": "wire protocol token read by the helper", "signals": {"kind": "header", "direction": "engine->bot"}})
    html = common.fetch(f"{SITE}/leaderboard")
    tiers_src = None
    for c in re.findall(r'href="\.?(/_app/immutable/[^"]+\.js)"', html):
        js = common.fetch(SITE + c)
        tiers = re.findall(r"\{name:`([^`]+)`,min:([0-9e.]+)", js)
        if len(tiers) >= 4:
            tiers_src = SITE + c
            for name, mn in tiers:
                ans.append({"answer": name, "note": f"ladder rank tier (min {int(float(mn))})", "signals": {"kind": "rank", "min": int(float(mn))}})
            break
    return [f"{REPO}@{r['sha']} engine/include/engine/*.h (DragonDeathReason, EdgeKind, GameEndReason), engine/src/protocol.cc",
            tiers_src or f"{SITE}/leaderboard JS (rank tiers not found)"], ans


QIDS = {
    "unsw-2026-helper-method": q_helper_method,
    "unsw-2026-map": q_map,
    "unsw-2026-tournament-team": q_tournament_team,
    "unsw-2026-game-term": q_game_term,
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only")
    a = ap.parse_args()
    for qid, fn in QIDS.items():
        if a.only and qid != a.only:
            continue
        sources, answers = fn()
        common.write(qid, SCRAPER, sources, answers)


if __name__ == "__main__":
    main()
