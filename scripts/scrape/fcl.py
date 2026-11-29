"""Florent Code League (FCL) scrapers: PyPI `fcode` wheels (fcode/_types.py), read via HTTP range and parsed with ast.

Scrapeable: fcl-entity-tile-resource (EntityType, Environment, ResourceType), fcl-controller-method (class Controller).
Not scraped:
  - fcl-ladder-map: https://code.florent.vc/api/maps needs a login (401), and the wheel bundles no maps.
  - fcl-ladder-top30: https://code.florent.vc/api/ladder is public, but it is the live off-season ladder (the FCL 2026
    season ended in August 2026 and the ladder kept running), not a frozen final standing.
"""
import argparse, ast, json
import common
import pypi_wheel as pw

SCRAPER = "scripts/scrape/fcl.py"
PKG = "fcode"


def human(enum_name: str) -> str:
    return " ".join(w.capitalize() for w in enum_name.split("_"))


def versions():
    rel = pw.releases(PKG)
    vs = sorted((v for v in rel if any(f["filename"].endswith(".whl") for f in rel[v])),
                key=lambda v: [int(x) for x in v.split(".")])
    return rel, vs


def types_trees():
    """[(version, ast)] of fcode/_types.py for every release (oldest first)."""
    rel, vs = versions()
    out = []
    for v in vs:
        f = pw.pick_wheel(rel[v])
        z = pw.RemoteZip(f["url"], f["size"])
        if "fcode/_types.py" in z.entries:
            out.append((v, ast.parse(z.text("fcode/_types.py"))))
    return out


def enum_members(tree, cls_name):
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef) and node.name == cls_name:
            for b in node.body:
                if isinstance(b, ast.Assign) and isinstance(b.targets[0], ast.Name) and b.targets[0].id.isupper():
                    out.append(b.targets[0].id)
    return out


def controller_methods(tree):
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef) and node.name == "Controller":
            out += [b.name for b in node.body if isinstance(b, ast.FunctionDef) and not b.name.startswith("_") and b.name not in out]
    return out


def q_entity_tile_resource(trees):
    seen = {}
    for v, t in trees:
        for cls in ("EntityType", "Environment", "ResourceType"):
            for m in enum_members(t, cls):
                seen.setdefault((cls, m), []).append(v)
    latest = trees[-1][0]
    ans = [{"answer": human(m), "aliases": [m], "note": f"FCL {cls}.{m}" + ("" if vs[-1] == latest else f" (until fcode {vs[-1]})"),
            "signals": {"enum": cls, "releases": len(vs), "first": vs[0], "last": vs[-1]}} for (cls, m), vs in seen.items()]
    return [f"https://pypi.org/project/fcode/ wheels {trees[0][0]}..{latest}: fcode/_types.py (EntityType, Environment, ResourceType)"], ans


def q_controller_method(trees):
    seen = {}
    for v, t in trees:
        for m in controller_methods(t):
            seen.setdefault(m, []).append(v)
    latest = trees[-1][0]
    ans = [{"answer": m, "note": "FCL Controller" + ("" if vs[-1] == latest else f" (removed after fcode {vs[-1]})"),
            "signals": {"releases": len(vs), "first": vs[0], "last": vs[-1], "in_latest": vs[-1] == latest}} for m, vs in seen.items()]
    return [f"https://pypi.org/project/fcode/ wheels {trees[0][0]}..{latest}: fcode/_types.py class Controller (public methods)"], ans


QIDS = {"fcl-entity-tile-resource": q_entity_tile_resource, "fcl-controller-method": q_controller_method}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only")
    a = ap.parse_args()
    trees = types_trees()
    for qid, fn in QIDS.items():
        if a.only and qid != a.only:
            continue
        sources, answers = fn(trees)
        common.write(qid, SCRAPER, sources, answers)


if __name__ == "__main__":
    main()
