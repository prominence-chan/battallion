"""Cambridge Battlecode (cambc) scrapers: spring 2026 (PyPI cambc 1.x) and 2026 Autumn (cambc 5.x CLI + public API).

Sources (no auth needed):
  - PyPI `cambc` 1.x wheels (spring game): cambc/_types.py, cambc/data/maps/*.map26 (read via HTTP range, text/AST only)
  - PyPI `cambc` 5.0.1 wheel (autumn CLI): the Rust binary embeds an xz tarball holding sdk/python/cambc/*.py; we
    decompress that data blob and parse the Python SDK with ast (nothing is executed)
  - https://2026a.battlecode.co.uk/api/v1/{tournaments,ladder,match-groups} (public JSON)
  - https://2026a.battlecode.co.uk/ landing bundle (sponsor tiers array)
Not scrapeable (Discord-only): cambc-2026-spring-lore, cambc-april-fools-2026, spring half of cambc-sponsors.
"""
import argparse, ast, io, json, lzma, re, sys, tarfile, urllib.request
import common
import pypi_wheel as pw

SCRAPER = "scripts/scrape/cambc.py"
API = "https://2026a.battlecode.co.uk/api/v1"
SITE = "https://2026a.battlecode.co.uk/"
AUTUMN_VERSION = "5.0.1"
SPRING_LAST = "1.8.0"
FINALS_NAME = "Finals"


def api(path):
    return json.loads(common.fetch(API + path))


def human(enum_name: str) -> str:
    """GEM_CLUSTER -> 'Gem Cluster'."""
    return " ".join(w.capitalize() for w in enum_name.split("_"))


# ---------------------------------------------------------------- autumn SDK (embedded in the 5.0.1 CLI binary)
_SDK = {}


def autumn_sdk() -> dict:
    """{'path': source text} for sdk/python/** in the cambc 5.0.1 CLI's embedded xz tarball."""
    if _SDK:
        return _SDK
    z, f = pw.wheel("cambc", AUTUMN_VERSION, prefer=("manylinux", "x86_64"))
    member = next(n for n in z.names() if n.endswith("/scripts/cambc"))
    blob = z.read(member)
    start = blob.find(b"\xfd7zXZ\x00")
    data = lzma.LZMADecompressor().decompress(blob[start:])
    tar = tarfile.open(fileobj=io.BytesIO(data))
    for m in tar.getmembers():
        if m.isfile() and m.name.startswith("sdk/python/") and m.name.endswith((".py", ".pyi")):
            _SDK[m.name] = tar.extractfile(m).read().decode("utf-8", "replace")
    _SDK["__source__"] = f"https://pypi.org/project/cambc/{AUTUMN_VERSION}/ {f['filename']} sha256:{f['digests']['sha256'][:16]}"
    return _SDK


def sdk_tree(name="sdk/python/cambc/__init__.py"):
    return ast.parse(autumn_sdk()[name])


def enum_members(tree, cls_name) -> list:
    """UPPER = ... members of every `class cls_name` (IntEnum under TYPE_CHECKING and the runtime shim)."""
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef) and node.name == cls_name:
            for b in node.body:
                tgt = b.targets[0] if isinstance(b, ast.Assign) else b.target if isinstance(b, ast.AnnAssign) else None
                if isinstance(tgt, ast.Name) and tgt.id.isupper() and tgt.id not in out:
                    out.append(tgt.id)
    return out


def public_methods(tree, cls_name) -> list:
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef) and node.name == cls_name:
            for b in node.body:
                if isinstance(b, (ast.FunctionDef, ast.AsyncFunctionDef)) and not b.name.startswith("_") and b.name not in out:
                    out.append(b.name)
    return out


def sdk_src(member="sdk/python/cambc/__init__.py"):
    return [f"{autumn_sdk()['__source__']} (scripts/cambc embedded xz tarball: {member})"]


def q_champions():
    t = sdk_tree()
    ans = [{"answer": human(m), "aliases": [m] if "_" in m else [], "note": f"ChampionType.{m} (cambc {AUTUMN_VERSION} Python SDK)",
            "signals": {"enum": "ChampionType"}} for m in enum_members(t, "ChampionType")]
    return sdk_src(), ans


def q_emblem_families():
    t = sdk_tree()
    passives = set(enum_members(t, "ItemPassive"))
    ans = [{"answer": human(m), "aliases": [f"{m.lower()} emblem", f"{m.lower()} shard"],
            "note": f"ItemFamily.{m} (cambc {AUTUMN_VERSION} SDK)", "signals": {"has_item_passive": m in passives}}
           for m in enum_members(t, "ItemFamily")]
    return sdk_src(), ans


def q_map_things():
    t = sdk_tree()
    ans = []
    for m in enum_members(t, "CampType"):
        ans.append({"answer": human(m), "aliases": [m], "note": f"CampType.{m}", "signals": {"kind": "camp"}})
    for node in ast.walk(t):
        if isinstance(node, ast.ClassDef) and node.name == "ConsumableType":
            for b in node.body:
                if isinstance(b, ast.AnnAssign) and isinstance(b.target, ast.Name) and b.target.id.isupper() \
                        and "ConsumableType" in ast.unparse(b.annotation):
                    ans.append({"answer": human(b.target.id), "aliases": [b.target.id], "note": f"ConsumableType.{b.target.id}",
                                "signals": {"kind": "consumable"}})
    gm = sdk_tree("sdk/python/cambc/game_map.py")
    for node in gm.body:  # map-feature bitboards: walls(), bushes(), holes(), altars(), spawn_region()
        if isinstance(node, ast.FunctionDef) and not node.name.startswith("_") and node.returns is not None \
                and ast.unparse(node.returns) == "Bitboard" and not node.name.endswith("_into"):
            ans.append({"answer": node.name, "note": f"cambc.game_map.{node.name}() map-feature bitboard",
                        "signals": {"kind": "map feature"}})
    return sdk_src() + sdk_src("sdk/python/cambc/game_map.py"), ans


def q_champion_method():
    t = sdk_tree()
    own = public_methods(t, "Champion")
    base = public_methods(t, "Unit")
    ans = [{"answer": m, "note": "Champion" if m in own else "inherited from Unit",
            "signals": {"defined_on": "Champion" if m in own else "Unit"}} for m in own + [b for b in base if b not in own]]
    return sdk_src(), ans


def q_passive_ability_buff():
    t = sdk_tree()
    ans = []
    for cls in ("PassiveType", "AbilityKind", "BuffTypes"):
        for m in enum_members(t, cls):
            if m in ("NONE", "COUNT"):
                continue
            ans.append({"answer": human(m) if m != "CC" else "CC", "aliases": [m] if "_" in m else [],
                        "note": f"{cls}.{m}", "signals": {"enum": cls}})
    return sdk_src(), ans


# ---------------------------------------------------------------- spring SDK (cambc 1.x wheels)
def spring_wheels():
    rel = pw.releases("cambc")
    for v in sorted((v for v in rel if v.split(".")[0] in ("0", "1")), key=lambda v: [int(x) for x in v.split(".")]):
        if any(f["filename"].endswith(".whl") for f in rel[v]):
            f = pw.pick_wheel(rel[v])
            yield v, f, pw.RemoteZip(f["url"], f["size"])


def q_spring_entities():
    seen = {}
    for v, f, z in spring_wheels():
        if "cambc/_types.py" not in z.entries:
            continue
        t = ast.parse(z.text("cambc/_types.py"))
        for m in enum_members(t, "EntityType"):
            seen.setdefault(m, []).append(v)
    ans = [{"answer": human(m), "aliases": [m] if "_" in m else [], "note": f"EntityType.{m} (cambc {vs[0]}..{vs[-1]})",
            "signals": {"releases": len(vs), "first": vs[0], "last": vs[-1]}} for m, vs in seen.items()]
    return [f"https://pypi.org/project/cambc/ 0.x-1.x wheels: cambc/_types.py class EntityType"], ans


def q_spring_map():
    seen = {}
    for v, f, z in spring_wheels():
        for n in z.names():
            if n.startswith("cambc/data/maps/") and n.endswith(".map26"):
                seen.setdefault(n.rsplit("/", 1)[1][:-6], []).append(v)
    ans = [{"answer": m, "aliases": common.aliases_for(m), "note": f"cambc/data/maps/{m}.map26 (cambc {vs[0]}..{vs[-1]})",
            "signals": {"releases": len(vs), "first": vs[0], "last": vs[-1]}} for m, vs in seen.items()]
    return [f"https://pypi.org/project/cambc/ 0.x-1.x wheels (last spring {SPRING_LAST}): cambc/data/maps/*.map26"], ans


# ---------------------------------------------------------------- autumn public API
def finals():
    ts = api("/tournaments")["tournaments"]
    tid = next(t["id"] for t in ts if t["name"] == FINALS_NAME and t["kind"] == "final")
    return tid, api(f"/tournaments/{tid}")


def q_finalists():
    tid, d = finals()
    ans = [{"answer": s["teamName"], "note": f"2026a Finals seed {s.get('seed')}",
            "signals": {"seed": s.get("seed"), "live_rank_at_snapshot": s.get("liveRank")}} for s in d["snapshots"]]
    return [f"{API}/tournaments/{tid} (status {d['tournament']['status']}, completed {d['tournament']['completedAt']})"], ans


def q_ladder_top50():
    d = api("/ladder?page=1&pageSize=100")
    teams = sorted(d["teams"], key=lambda t: t["rank"])[:50]
    ans = [{"answer": t["name"], "note": f"2026a final ladder #{t['rank']}", "signals": {"rank": t["rank"], "rating": round(t["rating"])}}
           for t in teams]
    return [f"{API}/ladder?page=1&pageSize=100 (updatedAt {d['updatedAt']}; frozen after the season)"], ans


def q_finals_maps():
    tid, d = finals()
    games, groups = {}, {}
    for m in d["bracket"]:
        if not m.get("groupId"):
            continue
        g = api(f"/match-groups/{m['groupId']}")
        for match in g["matches"]:
            name = match.get("map")
            if name:
                games[name] = games.get(name, 0) + 1
                groups.setdefault(name, set()).add(m["code"])
    ans = []
    for raw, n in games.items():
        base = re.sub(r"^\d+", "", raw)
        ans.append({"answer": base.replace("_", " "), "aliases": common.aliases_for(base.replace("_", " "), [raw, base]),
                    "note": f"2026a Finals map ({n} games)", "signals": {"games": n, "bracket_matches": len(groups[raw])}})
    return [f"{API}/match-groups/<groupId> for every bracket match of tournament {tid}"], ans


def q_sponsors():
    html = common.fetch(SITE)
    js_path = re.search(r'src="(/public-assets/landing-[^"]+\.js)"', html).group(1)
    js = common.fetch(SITE.rstrip("/") + js_path)
    ans = []
    for tier in re.finditer(r"\{name:`(Platinum|Gold|Silver|Bronze)`,sponsors:\[(.*?)\]\}", js):
        for s in re.finditer(r"\{name:`([^`]+)`,logo:`[^`]*`,url:`([^`]+)`", tier.group(2)):
            ans.append({"answer": s.group(1), "note": f"2026 Autumn {tier.group(1)} sponsor",
                        "signals": {"tier": tier.group(1), "url": s.group(2)}})
    return [f"{SITE.rstrip('/')}{js_path} (landing sponsor tiers)"], ans


QIDS = {
    "cambc-2026a-champions": q_champions,
    "cambc-2026a-emblem-families": q_emblem_families,
    "cambc-2026a-map-things": q_map_things,
    "cambc-2026a-champion-method": q_champion_method,
    "cambc-2026a-passive-ability-buff": q_passive_ability_buff,
    "cambc-2026-spring-entities": q_spring_entities,
    "cambc-2026-spring-map": q_spring_map,
    "cambc-2026a-finalists": q_finalists,
    "cambc-2026a-ladder-top50": q_ladder_top50,
    "cambc-2026a-finals-maps": q_finals_maps,
    "cambc-sponsors": q_sponsors,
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
