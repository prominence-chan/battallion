# Scrape decisions per prompt

Every prompt in `public/data/questions.json`: is its answer set gatherable RULE-BASED (an official enum / API /
file list / structured page, or a mechanical walk over public top-team repos), and from where. Scraped prompts
have a scraper in `scripts/scrape/` that writes `research/scraped/<qid>.json`; researched prompts got verified
additions (web / GitHub / public changelogs, each with a source) in `research/additions_*.json` (kept local, like
the rest of `research/`).

Pipeline (`python3 scripts/scrape/run_all.py --tier --merge`):
1. scrapers (`mit_engine.py`, `cambc.py`, `fcl.py`, `unsw.py`, `bytefight.py`, `cross.py`, `bot_modules.py`) fetch
   public sources (shallow / sparse / blob-filtered clones in temp dirs, PyPI wheels read by HTTP range, public APIs),
   normalize, and write `research/scraped/<qid>.json`: rule-derived names + rule signals only, nothing invented.
2. tiers are a judgement pass, not a rule: `scripts/scrape/tier_llm.py <qid>` (batched `claude -p`) or a hand
   review writes `research/scraped/tiers/<qid>.json` (tier per new answer, `drop` for junk, optional gems only
   where a prompt has fewer than 2). Rule signals (how many teams/repos/years contain a name) are the input.
3. `scripts/merge_research.py` rebuilds questions.json from the curated research, then appends researched
   additions and scraped answers that don't already match a listed answer (same normalize() as the matcher).
   Hand-curated answers, tiers, gems and notes are untouched. A prompt that would pass 300 answers keeps its
   scraped extras in `q.more`: the client plays them as answers (after the listed ones, so judge indices stay
   valid) but the LLM judge only gets the curated list. Today that is only `bc-bot-module`.

bc-bot-module details: `scripts/scrape/bot_repos.json` lists 244 public repos of finalist / top-placed /
qualifier teams (203 distinct codebases after byte-identical mirrors), each with placement evidence. The scraper
takes file stems and declared type names from bot source (Java/Kotlin/Python/C/C++/Rust/TS/JS/Go/C#), skips
engine/client/scaffold/example/vendored/test/build dirs and generated files, folds version/backup suffixes
(`MicroV2`, `Soldier_old`) into the base name, and applies a stoplist + 4-char minimum. 4420 names; the LLM pass
dropped 333 as junk (tooling scripts, throwaway names, bare words, offensive names) and tiered the rest. The
matcher also accepts a source-file name for a listed module (`TowerTracker.java`).

Totals: 2470 → 6693 answers.

| qid | decision | answers before → after | source / why |
|---|---|---|---|
| `mit-unit-any-year` | scraped | 62 → 66 | mit_engine.py: RobotType/UnitType enums per year from battlecode org engines 2016-26 + community mirrors 2009-15, BC2011 Chassis, OCW RoboCraft javadoc; units = types the engine doesn't flag as structures |
| `mit-structure-any-year` | scraped | 42 → 43 | mit_engine.py: same enums, the engine's own per-year structure rule (isBuilding/isEncampment/is_structure/canMove/speed 0/movement cooldown -1/building motor) |
| `mit-resource-any-year` | researched | 26 → 26 | no common enum across years (only BC2023 has ResourceType); nothing missing found |
| `mit-game-title` | scraped | 10 → 10 | mit_engine.py: year-name labels on battlecode.org/past.html |
| `mit-champion` | scraped | 25 → 25 | mit_engine.py: winner lines on battlecode.org/past.html (2001-2026) |
| `mit-finalist-2023-2026` | scraped | 57 → 57 | mit_engine.py: api.battlecode.org final-tournament match participants (bc23, bc24, bc25java, bc25python, bc26) |
| `bc2011-component` | scraped | 40 → 41 | mit_engine.py: ComponentType + Chassis enums (pwnall/battlecode-server) + battlecode-pancake javadoc |
| `bc2025-robotcontroller-method` | scraped | 68 → 68 | mit_engine.py: battlecode25 RobotController.java interface methods |
| `bc2024-map` | scraped | 78 → 78 | mit_engine.py: battlecode24 shipped *.map24 + api.battlecode.org bc24 public map list |
| `game-action-exception-type` | scraped | 47 → 47 | mit_engine.py: GameActionExceptionType source 2010-2026 + javadocs 2009-2012 |
| `mit-sponsor` | researched | 61 → 73 | no structured list; archived battlecode.org sponsor pages (web.archive.org) |
| `bc-pathfinding-technique` | researched | 28 → 39 | techniques live in postmortem prose, not identifiers |
| `bc-bytecode-trick` | researched | 23 → 34 | idioms from guides/postmortems, not identifiers |
| `bc-communication-method` | researched | 21 → 36 | API mechanics already listed; encoding schemes are prose-only |
| `bc-micro-technique` | researched | 23 → 37 | combat tactics named only in postmortems |
| `bc-strategy-archetype` | researched | 24 → 36 | open-ended meta vocabulary |
| `bc-named-strategy` | researched | 31 → 60 | community nicknames tied to a year, prose-only |
| `bc-jargon` | researched | 33 → 47 | informal usage, no canonical list |
| `bc-bot-module` | scraped | 90 → 3940 | bot_modules.py: file stems + declared class/struct/enum/trait names in 202 public top-team repos (scripts/scrape/bot_repos.json: MIT 2009-26, cambc spring+autumn, UNSW, FCL, ByteFight, BattleHack), junk rules + LLM drop/tier pass |
| `bc-symmetry` | researched | 15 → 16 | the three symmetries are listed; detection techniques are prose-only |
| `bc-data-structure` | researched | 18 → 23 | custom structures named inconsistently; purpose is prose-only |
| `cambc-2026a-champions` | scraped | 13 → 13 | cambc.py: ChampionType enum in the cambc 5.0.1 SDK (PyPI, parsed with ast) |
| `cambc-2026a-emblem-families` | scraped | 14 → 14 | cambc.py: ItemFamily enum, cambc 5.0.1 SDK |
| `cambc-2026a-map-things` | scraped | 18 → 18 | cambc.py: camp/consumable types + map-feature functions in the SDK |
| `cambc-2026a-finalists` | scraped | 16 → 16 | cambc.py: 2026a.battlecode.co.uk/api/v1/tournaments/<Finals> |
| `cambc-2026a-ladder-top50` | scraped | 50 → 50 | cambc.py: /api/v1/ladder (frozen since season end, 2026-11-15) |
| `cambc-2026a-finals-maps` | scraped | 63 → 63 | cambc.py: /api/v1/match-groups for all 31 Finals bracket matches |
| `cambc-2026-spring-entities` | scraped | 16 → 16 | cambc.py: EntityType across every cambc 0.x-1.x wheel |
| `cambc-2026-spring-lore` | researched | 23 → 45 | lore posted on Discord; archived battlecode.cam/lore pages (Wayback) |
| `cambc-sponsors` | scraped | 14 → 14 | cambc.py: Autumn sponsor tiers from 2026a.battlecode.co.uk landing JS (spring sponsors researched from archived logos, all already listed) |
| `battlecode-announcers` | not scrapeable | 46 → 46 | Discord #announcements, no public export; unchanged |
| `cross-competition` | researched | 23 → 32 | open-ended, needs judgement |
| `cross-bot-language` | scraped | 27 → 38 | cross.py: language/starter-kit lists of Halite I-III, Lux S1-S3, Robocode Tank Royale, MIT 2018, Google AI Challenge, Battlesnake, CodinGame |
| `cross-shared-unit` | researched | 31 → 36 | needs cross-game matching |
| `cross-resource-non-mit` | researched | 42 → 45 | live list already built from the enums |
| `cross-game-title` | researched | 39 → 51 | titles spread over blogs/repos (battlecode.org/past.html part already listed) |
| `cross-champion` | researched | 46 → 50 → 122 | results spread over many sites; see "Tournament winners sweep" below |
| `cross-win-condition` | researched | 45 → 58 | needs judgement; specs |
| `cross-terrain` | researched | 42 → 47 | needs judgement; specs |
| `cross-host` | researched | 22 → 27 | open-ended |
| `cross-compute-limit` | researched | 20 → 26 | open-ended |
| `cross-tournament-stage` | researched | 27 → 32 | open-ended |
| `cross-sponsor` | researched | 23 → 27 | open-ended |
| `fcl-entity-tile-resource` | scraped | 18 → 18 | fcl.py: fcode/_types.py across all fcode wheels |
| `fcl-controller-method` | scraped | 91 → 93 | fcl.py: class Controller across all fcode wheels |
| `fcl-ladder-map` | researched | 30 → 82 | code.florent.vc/api/maps needs login; 2026-season maps from a public ladder per-map chart + maps/ synced into bot repos |
| `fcl-ladder-top30` | researched | 30 → 32 | public /api/ladder is the live off-season ladder, not a final standing |
| `unsw-2026-game-term` | scraped (partly) | 32 → 39 | unsw.py: engine enums (causes of death, game-end reasons), protocol.cc commands/headers, rank tiers in site JS; prose mechanics stay hand-curated |
| `unsw-2026-helper-method` | scraped | 44 → 44 | unsw.py: templates/python/helper.py in every unswbc wheel + examples in unswcpmsoc/unswbc |
| `unsw-2026-map` | scraped | 52 → 52 | unsw.py: MAP_NAME in repo/wheel maps + game.battlecode.au tournament __data.json |
| `unsw-2026-tournament-team` | scraped | 24 → 24 | unsw.py: game.battlecode.au tournament brackets (__data.json) |
| `bytefight-2026-paint-mechanic` | scraped (partly) | 22 → 23 | bytefight.py: MoveType, Action classes, game objects in ByteFight-GT/Engine2026_Open board.py |
| `bytefight-2025-snake-mechanic` | scraped (partly) | 20 → 20 | bytefight.py: Cell + non-direction Action enums in the official game.zip |
| `bytefight-2025-snake-playerboard-method` | scraped | 75 → 75 | bytefight.py: game/player_board.py in bytefight.org bf2025 game.zip |
| `bytefight-map` | scraped | 36 → 36 | bytefight.py: Engine2026_Open/app2 maps.json (2025 pool via competitor-repo copies) |
| `cambc-2026a-champion-method` | scraped | 58 → 58 | cambc.py: public methods on Champion + inherited Unit, cambc 5.0.1 SDK |
| `cambc-2026-spring-map` | scraped | 104 → 104 | cambc.py: .map26 files across every 0.x-1.x wheel |
| `cambc-2026a-passive-ability-buff` | scraped | 18 → 18 | cambc.py: PassiveType, AbilityKind, BuffTypes in the SDK |
| `discord-midseason-bug-fix` | researched | 36 → 58 | Discord-only; public substitute: MIT spec changelogs 2020-26 + Battlehack changelog |
| `discord-nerfed` | researched | 29 → 41 | Discord-only; spec changelogs |
| `discord-buffed` | researched | 31 → 46 | Discord-only; spec changelogs |
| `discord-map-talk` | researched | 42 → 51 | Discord-only; map fixes in spec changelogs |
| `discord-meme` | not scrapeable | 32 → 32 | Discord-only, nothing public; unchanged |
| `discord-tournament-mishap` | not scrapeable | 32 → 32 | Discord-only, nothing public found; unchanged |
| `discord-prize-perk` | researched | 26 → 28 | Discord-only; public prize pages |
| `discord-nickname` | researched | 21 → 22 | Discord-only; changelog usage |
| `discord-ai-moment` | not scrapeable | 17 → 17 | Discord-only; unchanged |
| `discord-midseason-addition` | researched | 25 → 39 | Discord-only; spec changelogs |
| `discord-custom-emoji` | not scrapeable | 29 → 29 | Discord-only; unchanged |
| `cambc-april-fools-2026` | not scrapeable | 14 → 14 | Discord-only; the Mar 31/Apr 2 wheels only hold real balance changes; unchanged |
| `aic-unit-any-year` | scraped (partly) | new → 48 | AI Coliseum (coliseum.ai): UnitType/StructureType enums in the public javadoc 2019-2025 (coliseum.ai/api/doc/aicYYYY), 2018-2019 from the Catalan spec PDFs |
| `aic-unitcontroller-method` | scraped | new → 196 | UnitController methods in the AIC javadoc 2019-2025; singular/plural pairs folded; tier by how many years have the method |
| `aic-2025-minecraft-item` | scraped | new → 40 | Material, Craftable (blueprints folded into their structure), StructureType, Biome and Upgrade enums in the AIC2025 javadoc |
| `aic-hall-of-fame-team` | scraped | new → 82 | coliseum.ai/hall-of-fame (static data in the site bundle): final top 12 per year 2018-2025 + Sprint / Challenge / Eduard Khil / OIcat winners |

AI Coliseum (AIC, coliseum.ai): XSquare and Grassmann's Java competition run by FIB/UPC students and alumni in Barcelona,
yearly since 2018 (AIC2018-AIC2025 on the platform's own /api/tournaments). Researched additions to the cross prompts
(competition, game title, champion, host, compute limit, tournament stage, win condition, terrain, resource, shared unit)
come from the official spec PDFs (/api/tournaments/aicYYYY/description/{en,ca}), the Hall of Fame and FIB news; ladder
pool names from the public /api/tournaments/aicYYYY/leagues/global/ranking (live ladder, so ranks past the Hall of Fame's
frozen top 4 are current, not final). Not found in any public source, so not added: an AIC 2026 edition, an AIC meme
tournament (the closest is AIC2021's Eduard Khil Tournament), named sponsors, a ~5k EUR prize (every edition says >€1000).

Tournament winners sweep (cross-champion, 68 → 122, research/additions_winners.json, appended after the AIC answers):
- cambc spring 2026 (game.battlecode.cam is gone, so from the Wayback copies of its ladder/tournament server
  functions, the stream captions and #announcements): Sprint 1 The Rational Merlin; Sprints 2, 3, 5 and pong
  Blue Dragon; Sprint 4 and International Qualifiers Kessoku Band; UK Qualifiers randomusergroup; Novice Clankers;
  Grand Finals Pantheon; meme tournament something else; meme (exploit) tournament test (tiered tooclever).
- MIT sprint / HS / newbie / qualifier / mystery winners 2019-2026 from challonge brackets (/module view),
  api.battlecode.org and #announcements; FCL sprint and Nordic-final winners; ByteFight 2025/2026 finals.
- players on winning teams where a public roster exists (MIT 2026 champion from api.battlecode.org, cambc spring
  and 2026a winners from the platform ladders), plus XSquare (MIT 2020, Java Best Waifu).
- not added: om nom, The Complex Merlin, cin to win (no tournament win found); brackets whose final was played live
  and never recorded (MIT 2022 HS/newbie, 2023 HS, 2025 python final/US quals); ByteFight CS 3600 class rounds.
teams.json: +223 cambc spring 2026 teams from the archived spring ladder (rated teams only; places say "spring").
