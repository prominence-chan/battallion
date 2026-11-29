"""ByteFight (Georgia Tech) scrapers: 2025 Snake and 2026 Paint.

Sources:
  - https://bytefight.org/comps/bf2025/downloads/game.zip (official 2025 Snake game files; text/AST only)
  - https://github.com/ByteFight-GT/Engine2026_Open (official 2026 Paint engine, public)
  - https://github.com/ByteFight-GT/app2 public/maps.json (official desktop app map list)
  - maps.json copies of the official map pools in public competitor repos (the 2025 pool is not published officially
    anymore); the repo list below is labelled by game, and only maps.json keys are read.
The two *-mechanic prompts are only partly rule-based (enum/class names); prose mechanics stay with the live list.
"""
import argparse, ast, io, json, zipfile
import common

SCRAPER = "scripts/scrape/bytefight.py"
BF2025_ZIP = "https://bytefight.org/comps/bf2025/downloads/game.zip"
ENGINE26 = "ByteFight-GT/Engine2026_Open"
MAP_FILES = [  # (repo, path, game)
    ("ByteFight-GT/Engine2026_Open", "engine/config/maps.json", "2026 Paint"),
    ("ByteFight-GT/app2", "public/maps.json", "2026 Paint"),
    ("AdityaaMK/bytefight-gt", "release/maps.json", "2025 Snake"),
    ("samWebster12/ByteFight2025", "maps.json", "2025 Snake"),
    ("TheConverseEngineer/AlphaSnake", "maps.json", "2025 Snake"),
    ("Ashwagandhae/bytefight-26", "maps.json", "2026 Paint"),
    ("Ashwagandhae/bytefight-26", "client_terminal/config/maps.json", "2026 Paint"),
    ("Broyojo/bytefight", "engine/config/maps.json", "2026 Paint"),
    ("slug22/ByteFight_2026", "config/maps.json", "2026 Paint"),
]


def head_sha(repo):
    d = json.loads(common.fetch(f"https://api.github.com/repos/{repo}/commits/HEAD"))
    return d["sha"]


def raw(repo, sha, path):
    return common.fetch(f"https://raw.githubusercontent.com/{repo}/{sha}/{path}")


def human(enum_name):
    return " ".join(w.capitalize() for w in enum_name.split("_"))


_ZIP = {}


def bf2025(path):
    if not _ZIP:
        _ZIP["z"] = zipfile.ZipFile(io.BytesIO(common.fetch(BF2025_ZIP, binary=True)))
    return _ZIP["z"].read(path).decode("utf-8", "replace")


def enum_members(tree, cls):
    for n in ast.walk(tree):
        if isinstance(n, ast.ClassDef) and n.name == cls:
            return [b.targets[0].id for b in n.body if isinstance(b, ast.Assign) and isinstance(b.targets[0], ast.Name)]
    return []


def q_playerboard_method():
    t = ast.parse(bf2025("game/player_board.py"))
    cls = next(n for n in t.body if isinstance(n, ast.ClassDef) and n.name == "PlayerBoard")
    ans = [{"answer": b.name, "note": "ByteFight 2025 PlayerBoard", "signals": {"file": "game/player_board.py"}}
           for b in cls.body if isinstance(b, ast.FunctionDef) and not b.name.startswith("_")]
    return [f"{BF2025_ZIP} game/player_board.py class PlayerBoard"], ans


DIRECTIONS = {"NORTH", "SOUTH", "EAST", "WEST", "NORTHEAST", "NORTHWEST", "SOUTHEAST", "SOUTHWEST"}


def q_snake_mechanic():
    t = ast.parse(bf2025("game/enums.py"))
    ans = [{"answer": human(m), "aliases": [m], "note": f"ByteFight 2025 Cell.{m}", "signals": {"enum": "Cell"}}
           for m in enum_members(t, "Cell")]
    ans += [{"answer": m if len(m) <= 2 else human(m), "aliases": [m], "note": f"ByteFight 2025 Action.{m}", "signals": {"enum": "Action"}}
            for m in enum_members(t, "Action") if m not in DIRECTIONS]
    return [f"{BF2025_ZIP} game/enums.py (Cell, Action)"], ans


def q_paint_mechanic():
    sha = head_sha(ENGINE26)
    structs = ast.parse(raw(ENGINE26, sha, "engine/game/game_structs.py"))
    board = ast.parse(raw(ENGINE26, sha, "engine/game/board.py"))
    ans = [{"answer": human(m), "aliases": [f"MoveType.{m}", m],
            "note": f"ByteFight 2026 MoveType.{m}", "signals": {"enum": "MoveType"}} for m in enum_members(structs, "MoveType")]
    for n in structs.body:
        if isinstance(n, ast.ClassDef) and n.name == "Action":
            ans += [{"answer": b.name, "aliases": [f"Action.{b.name}"], "note": f"ByteFight 2026 Action.{b.name}",
                     "signals": {"class": "Action"}} for b in n.body if isinstance(b, ast.ClassDef)]
    for n in board.body:  # game-object classes in board.py (Hill, ScheduledPowerup); Board/CellState/Parity are plumbing
        if isinstance(n, ast.ClassDef) and n.name not in ("Board", "CellState", "Parity"):
            ans.append({"answer": n.name, "aliases": common.aliases_for(n.name), "note": f"ByteFight 2026 board.py class {n.name}",
                        "signals": {"class": n.name}})
    return [f"https://github.com/{ENGINE26}@{sha} engine/game/game_structs.py, engine/game/board.py"], ans


def q_map():
    seen, sources = {}, []
    for repo, path, game in MAP_FILES:
        try:
            sha = head_sha(repo)
            d = json.loads(raw(repo, sha, path))
        except Exception as e:  # repo gone/private: skip, keep going
            print(f"  ! {repo}/{path}: {e}")
            continue
        sources.append(f"https://github.com/{repo}@{sha} {path} ({game})")
        for k in d:
            s = seen.setdefault(k, {"games": set(), "repos": set(), "official": False})
            s["games"].add(game)
            s["repos"].add(repo)
            s["official"] |= repo.startswith("ByteFight-GT/")
    ans = [{"answer": k, "aliases": common.aliases_for(k), "note": "ByteFight " + "/".join(sorted(v["games"])) + " map" +
            (" (official repo)" if v["official"] else ""), "signals": {"repos": len(v["repos"]), "official": v["official"],
                                                                     "games": sorted(v["games"])}} for k, v in seen.items()]
    return sources, ans


QIDS = {
    "bytefight-2025-snake-playerboard-method": q_playerboard_method,
    "bytefight-2025-snake-mechanic": q_snake_mechanic,
    "bytefight-2026-paint-mechanic": q_paint_mechanic,
    "bytefight-map": q_map,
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
