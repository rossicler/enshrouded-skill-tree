# Game metadata migration

## Positioning (implemented)

Legacy `angle` / `distance` fields continue working unchanged (no committed
node uses them any more; imported nodes are Cartesian). Records can use a
discriminated `position`:

```ts
position: { kind: "polar", angle: 15, distance: 120 }
// Or normalized app units, relative to the center of the tree:
position: { kind: "cartesian", x: -96, y: 358 }
```

An explicit `position` takes precedence over legacy fields. Positive X is
right; positive Y is down. Both formats use the same icon, badge and interaction
renderer. `resolveNodePosition` preserves the old polar icon centers, including
the rotated wrapper's 2px offset. Cartesian coordinates are exact icon centers;
they do not receive that compatibility offset. Angle zero is valid.

Base paths target stable per-node IDs, not angles. An optional
`baseAnchor: { x, y }` supplies a normalized game-root endpoint. Otherwise the
endpoint is projected radially onto the existing 198-unit circle. The decorative
circle and class labels remain authored (Warrior and Ranger moved outward to
clear the imported layout). No saved IDs,
skill costs, level behavior or graph adjacency were changed.

## Metadata adapter (implemented)

The toolkit exports schema 1.2.0 JSON with raw resources, interpreted text
templates in every game locale, typed effects and provenance (see Skill
effects below; the importer still reads 1.1.0, which has no effects). Do not replace this app's nodes with
export-order IDs: existing saved/shared builds depend on the current IDs.

Run from this repository with a validated export from enshrouded-tools.
The tree data, its presentation and skill text live in the `@enshrouded/core`
workspace package, and the importer reads and writes them there:

| File | Import |
|---|---|
| `packages/core/src/constants/gameSkillData.json` | generated, written on `--apply` |
| `packages/core/src/locales/<lang>/nodes.json` | `game` sections written on `--apply`, one file per locale folder |
| `packages/core/src/constants/LegacyNodes.ts` | read only (authored presentation) |
| `scripts/skill-data-mapping.json` | identity mapping, written on `--apply` |
| `packages/react/assets/skills/<TYPE>.png` | checked for types with `hasIcon` |


```powershell
# Preview only: writes ignored .local/skill-data/{report,candidate}.json,
# summary.md and changes.proposed.json
yarn import-skills 'C:\path\to\skill-data.json'
# Apply after reviewing the report (and approving any structural changes):
yarn import-skills 'C:\path\to\skill-data.json' --apply
```

`scripts/skill-data-mapping.json` is the checked identity record:
`nodes` maps stable game IDs to app IDs/type keys, and `retired` keeps app IDs
removed by game updates so they are never reused. Imports match by game ID
through this mapping; name and neighbor matching only initializes a mapping
(`--initialize-mapping`) or suggests types for unseen game IDs. The one
explicit alias is game Healing Revive -> the placed `HEALER_REVIVE` type. All
269 skill edges and 21 base connections agreed with the former authored graph
for build 1076226 when it moved into generated data.

`gameSkillData.json` is the source of node membership, types, positions, base
links (`base`, `baseAnchor`) and edges. Edges are stored once as undirected
`[low, high]` app-ID pairs; the game's links are directed, but `Nodes.ts`
expands every pair into adjacency on both endpoints, so a skill unlocks from
whichever neighbor is selected first. `LegacyNodes.ts` holds only app-owned
presentation: type colors, icons/assets and fallback text, plus per-node
`tier`. `Nodes.ts` merges the two and rejects edges to unknown nodes or types
without authored presentation. Only types used by a node are part of the tree.
The coordinate center is the average of the 12 game roots; scale fits their
mean radius to 198 app units. The transform and original game provenance are
retained in generated JSON.

The same import writes the game's text to the `game` section of each locale
record whose app locale maps to a game locale. The app's languages are listed
once, in `packages/core/src/locales/locales.json` (app code, game language ID,
own name); `GAME_LOCALES` in `scripts/skill-data.mjs` reads it. Every one of the
game's 15 languages is listed (`en` -> `En_Us`, `de` -> `De_De`, `fr` ->
`Fr_Fr`, ... `zh-TW` -> `Zh_Tw`), and the import creates a listed locale's
`nodes.json` when it has none. Type metadata
lists those locales in `gameTextLocales`; `usesGameText`/`skillTextPrefix`
(`packages/core/src/utils/skillText.ts`) show a locale's `game` text whenever it is listed
there, and `validate-translations.js` checks the same record. Other locales
show their authored translation; those original locale fields remain intact as
fallbacks.

Descriptions are stored once per locale as i18next templates. Every locale uses
English's `{{gameValueN}}` numbering: a translation whose arguments are
reordered is renumbered by argument identity. Numeric substitutions live in app
metadata: `gameValues` for constants, `gameLevelValues` for values that change
with purchased level, and `gamePerLevelValues` for the per-level label. Values
that format differently in a locale (action labels) are stored in
`gameLocaleValues.<lang>` and replace the English ones there
(`getGameInterpolationValues`, `getGamePerLevelValues`). Per-level labels have
a separate template, so old interpolation cannot overwrite imported values.
Imported text still passes through DOMPurify.

Formatting comes from the game per locale: its decimal separator (`.` in
most languages, `,` in Russian and Polish) and its seconds abbreviation for Duration values
(`120 s`). `Input` arguments show the game's controls-menu label for the
action in brackets (`[Special Ability]`, `[Capacité spéciale]`), chosen per
input ID by `scripts/skill-data-inputs.json` (ID -> label key in the export's
`raw.uiText.gameplayActionLabels`). The game itself shows the player's key
binding; the ID -> label mapping is app-owned and listed in the preview report
under "Input action labels". `--inputs=path.json` can supply another mapping.
The keys are `GameplayAction` enum values, which a game update can renumber:
1.0 (build 1267041) inserted `AreaLoot` at 18, so the mapping was moved by enum
name (SpecialAbility 19, Block 71, Jump 73) and the UI field `weaponSkill`
became `specialAbility` with the same text. Check the report's enum names, not
just its IDs, after each update. Build 1321983 inserted an action before
`RangedCombatArm`, so Eagle Eye's ready-weapon label moved from 117 to 118.

A translation whose arguments differ from English (not merely reordered) is
unresolved and blocks apply, except the checked `ARGUMENT_EXCEPTIONS`: the
game's French Fatal Precision and Shroud Filter tags reuse one argument in
place of another. Their French wording is shown with English's arguments in
English order, so each number matches its sentence (the game shows the
repeated value). An exception applies only while both argument lists are
exactly the reviewed ones; the report lists each use.

Supported numeric configs are Float/Sint32/Uint32, constants and Linear
Self/Level scaling; normal, percentage and numeric-seconds duration formats.
`(Scaled)TimeImpactConfig` is supported with the Duration format only: its
value is `{ value: nanoseconds }` and its `scaleFactor` is in seconds, so a
level shows `value / 1e9 + scaleFactor * level` seconds. Frost (build 1076226:
1e9 ns, factor 2) gives 3/5/7 s for levels 1/2/3, which the maintainer
confirmed in game; level 0 previews the level-1 value, and the game's per-level
line also shows the level-1 value (3 s), not the 2 s increment. Build 1267041
(1.0) changed Frost to value 0 with factor 3, so 3/6/9 s.
Balancing IDs 0/1/2 resolve Health/Mana/Stamina per attribute point. Unknown
formats, sources, IDs and placeholder mismatches prevent applying an import.

Basic stats (`stats`, the six attributes the site's stats panel totals) come
from the game: Attribute nodes from their attribute config, and any other
skill from its always-on effects on a basic attribute's base value
(`Dexterity_Base`, ...), which must grow linearly by level. Ranger was the one
hand-typed exception (DEX and ENDURANCE +1 per level); since schema 1.2.0 its
program is typed, so its stats are imported like the rest. A changed basic
stat on an existing type blocks apply ("Basic stat change needs review").
The six Flame-scaled skills (`flameStats`, such as Thick Skin) have no
program and stay authored.

Frost used to keep its authored text because time configs were unsupported;
it now has game text in every app locale. The
authored FROST `perLevel` in `LegacyNodes.ts` is only a fallback.

Generated JSON and locale changes belong in source control; raw game exports
and local reports do not. Regenerate both outputs with the command, not by
hand. Build 1267041 (1.0) added nine skills (app IDs 223-231), rewired edges,
moved nodes and changed costs and one max level (Mass Destruction 3 -> 1). Its
existing icons are pixel-identical to the committed PNGs; only the three new
active skills' icons were copied in, under their app type keys.
Build 1321983 changed no structure, positions, costs or levels: only text
and values (Aerial Wand Attack costs 40 Mana instead of 25 Stamina, Wand
Evasion Attack 30 instead of 50; Chain Hit and Mass Destruction now name Wand
and Staff attacks; Counterstrike and Crash Down Attack text fixes; more
translation updates, mostly French, Turkish, Traditional Chinese and
Ukrainian; the Thai seconds abbreviation), plus the typed effects. French
Fatal Precision no longer needs its argument exception.

## Skill effects (implemented)

Export schema 1.2.0 adds what each skill's impact program does: its
`attributeChanges` (attribute, operation, per-level values, lasting or
one-time, always or behind conditions), the configs they read, what could not
be typed (`untyped`) and an `effectStatus`. The import stores them per node
type in `gameSkillData.json` (runtime schema 1.1.0), next to the type's costs
and values, so nodes sharing a type must agree (a difference is a type
conflict):

```json
"VETERAN": {
  "effectStatus": "typed",
  "effects": [{ "attribute": { "name": "CritChance_Adder_Melee", "guid": "1b61182f-..." },
    "operation": "Add", "change": "lasting", "target": "character",
    "format": "Percentage", "levels": [0.02, 0.04, 0.06] }]
}
```

- Values are float32 in the game (0.019999999552965164) and are rounded to six
  significant digits (`roundEffectValue`). `levels[L - 1]` is the value at
  purchased level L; a constant is repeated for every level.
- A value multiplied from several inputs (`MulValues`) is resolved where it
  can be: per-level configs and constants give `levels`; one character
  attribute among them gives `scaling: { attribute, levels }`, the per-level
  factor of that attribute (Life Essences, Athlete and Veiled Vigor: 3 per level
  times Intelligence, Strength or Dexterity; Battle Heal: 1% per level of max
  Health). Anything else keeps its compact program `inputs` and has no value.
- Conditional effects keep their program path as `conditions` (node, settings
  and compact inputs: a config with its per-level values or default, a
  constant, an attribute, or an event field).
- `target` is `character` for the player (the program's root or parent
  entity), else the event entity changed (`ForEachHitEvent.weaponEntity` for
  weapon Durability, `ForEachPlayerInRange.entityId` for Soul Leech).
- `untyped` lists each kind once (`no-program`, `active-skill`, `action` with
  the action node, `no-attribute-change`, `unread-config`), without the
  export's reasons. Attribute names and GUIDs are the export's; a new
  attribute needs no app change.
- An effect the importer cannot read (an unknown operation or change, an
  unresolved attribute, levels that do not match the max level) is a node
  error and blocks apply. A schema 1.1.0 export is refused once the tree has
  effects, so an older export cannot drop them.

Core's `getSkillEffects(selection, flameLevel)` returns the effects of a
selection at its levels, `getAlwaysOnEffectTotals` sums the lasting,
unconditional ones per attribute, and `getUntypedSkillEffects` /
`getSkillEffectInfo` list what is not typed (`packages/core/src/effects.ts`,
documented in `packages/README.md`). No program reads the Flame level, so the
Flame level argument is unused for now. `scripts/fixtures/synthetic-export.mjs`
writes the stored effects back as export fields, and the structure test
checks that an import reproduces them.

## Skill point budget (implemented)

The planner's points budget comes from the toolkit's progression export
(`tools/progression`), imported with:

```powershell
# Preview only: writes ignored .local/progression/{summary.md,candidate.json}
yarn import-progression 'C:\path\to\progression.json'
yarn import-progression 'C:\path\to\progression.json' --apply
```

`--apply` writes `packages/core/src/constants/gameProgression.json`: the
game's level cap and skill points per level (balancing table), the flame
level cap and attribute points per flame level (toolkit schema 1.1.0), and per app
biome the points and number of one-time skill point unlocks (Shroud Roots
grant 1, Elixir Wells 3). Each unlock counts toward the region of its entity
template, as the designers labelled it (`..._SkillPointPlant_04_desert`), and
`scripts/progression-regions.json` maps game regions to app biome IDs. A region
without a mapping, missing leveling or flame values, or unlocks that do not account for
every listed source block apply. The preview lists unlocks whose biome-map
cell lies in a different region (border placements); they still count by
template.

`Biomes.ts` derives `MAX_PLAYER_LEVEL`, `SP_PER_LEVEL`, each biome's
`explorationPoints` and `MAX_SKILL_POINTS_ABSOLUTE` from that file. Biome
order and level ranges are app-owned there, and each biome needs a
`biomes.<id>` name in every `packages/react/src/locales/<lang>.json`. Build 1267041 (1.0): level cap 50
(98 points) and 114 exploration points, 212 in total; Cinder's Cradle (game
region `ancientland`, levels 46-50) is new, and Tall Trees counts toward
Revelwood. The former hand-counted budget was 184 (level 45, 96 exploration).

`MAX_FLAME_LEVEL` (same file) is the flame level cap: 1 plus the number of
flame upgrade recipes in the game. The HUD flame control, the slice's
`setFlameLevel` and the stats dialog clamp the flame level to 1..cap with
`clampFlameLevel`. Build 1269579 (1.0 hotfix, same skill point data as
1267041): flame level cap 11, replacing the hard-coded 9. The game's
`apPerFlameLevel` (1) is imported but not used yet: `getStatsFromFlameAltar`
in `utils/stats.ts` keeps its own rule of flame level - 1 per attribute.

## Tree versioning

The checked import records the source game build and a SHA-256 revision of the
imported nodes (positions, types, base links), edges, type metadata and every
locale's game text. This content revision
ignores export timestamps, parser provenance and JSON key order; it changes
when the imported tree changes. The app shows the game update/build and short
revision in Settings, plus the update on wider tree layouts. This is distinct
from the app's package version. New share codes and JSON builds carry the full
content hash. Older unversioned builds still import; a build bearing a
different hash imports with a warning, since its IDs/levels may need review.

This is version identification, **not** a historical tree selector. Rendering
an older tree would require retaining its complete nodes, edges, assets and
translations as a separately selectable snapshot, plus migration rules for
builds. That can be added after the update workflow is reviewed.

## Structural changes in game updates (implemented)

A preview never aborts on structural differences. It compares the export with
the checked mapping and the previous import by stable game ID, then writes
`report.json`, a readable `summary.md`, and `changes.proposed.json`:

- **Added** game IDs: proposed new app IDs (one above the highest active or
  retired ID) and type keys (an existing type when the name matches, else
  UPPER_SNAKE of the name). A game ID that was retired before is proposed to
  restore its old app ID.
- **Removed** game IDs: proposed for retirement. A removed and an added ID with
  the same name are proposed as a **re-ID** (`reassign`), keeping the app ID,
  so saved builds continue working.
- **Renamed** nodes (same game ID, new name) are reported; their game text
  updates without a decision. If nodes sharing a type diverge, the report lists
  `typeConflicts`; give one node a new type with `retype`.
- **Graph** changes: added/removed edges and base links, in app-ID space.

`--apply` is refused while any blocker remains. Structural or graph changes
need a reviewed `.local/skill-data/changes.json` (or `--changes=path`). Start
from `changes.proposed.json`, edit decisions if needed, and rerun the preview
until it is clean. Approvals are tied to the export's game build, and the graph
section must match the computed graph exactly, so a stale approval cannot apply.
A successful apply renames the file to `changes.applied.json`.

```json
{
  "gameBuild": "<from the export>",
  "add": { "<new game ID>": { "appId": "223", "type": "NEW_SKILL" } },
  "reassign": { "<new game ID>": "<removed game ID>" },
  "remove": ["<removed game ID>"],
  "retype": { "<game ID>": "NEW_TYPE" },
  "graph": { "added": [], "removed": [], "baseAdded": [], "baseRemoved": [] }
}
```

New types also need authored presentation in `LegacyNodes.ts` (at least a
`color`; `hasIcon` plus `packages/react/assets/skills/<TYPE>.png` and `_GRAY.png`
for an icon). Apply is refused until it exists. A new node without an
authored `tier` renders as small (a warning). Locales with a game locale get
the new type's game text; unresolved game text in any of them blocks apply.
A locale without a game locale needs its own translation (at least a
`description`) before apply; a locale with game text needs none for the new type. `validate-translations.js` then checks the rest
at build time: a name, placeholders that resolve at every level, and a
per-level line in each locale's language.

Saved and shared builds are fitted to the current tree when loaded (share
code, JSON import, or a restored session): retired IDs, skills no longer
connected to a base node, and levels above a lowered max level are removed or
clamped, and the user is told which skills changed. Retired IDs keep their
English name in generated `retired` data for that message.

`scripts/skill-data-structure.test.mjs` covers additions (new and existing
types), removals and retired IDs, re-IDs, returning IDs, renames, shared-type
conflicts, edge and base-link changes, and two-way edges. It uses a synthetic
export rebuilt from the committed data (`scripts/fixtures/synthetic-export.mjs`),
including French texts and the UI strings formatting needs.

The tree's content hash (`treeVersion.contentHash`, which saved builds carry)
covers nodes, edges, type metadata and English text, but not other languages:
their text, `gameTextLocales` and `gameLocaleValues` are left out
(`candidateContentHash`). An import that changes only translations keeps the
applied hash, also one computed by an older definition (`nextContentHash`),
so adding a language never shows "made for a different tree version".

### Adding a language

When the game adds a language (the export's `locales` lists them):

1. Add it to `packages/core/src/locales/locales.json` (app code in BCP 47, the
   game's language ID, the language's own name; `aliases` for other codes it
   should answer to).
2. Add its loader to `skillTextLoaders` in `packages/core/src/locales.ts`.
3. Add `packages/react/src/locales/<code>.json` and its import in
   `packages/react/src/text.ts`, and `public/locales/<code>/common.json`
   (UI text: same keys as English; take biome and attribute names from the
   game's strings).
4. Run the import with `--apply`; it writes `locales/<code>/nodes.json`.
5. `yarn validate-translations` and `yarn test` (`scripts/locales.test.mjs`
   checks that every list matches the registry). The site's routes and
   language picker come from the registry.

## Agentic update skill

The full game-update workflow is the `enshrouded-game-update` skill in
enshrouded-tools (`.agents/skills/`, with a `.claude/skills/` wrapper). It
reads this document, so the structural review steps above apply to it.

Detailed source findings and examples are in the toolkit's
[metadata assessment](https://github.com/rossicler/enshrouded-tools/blob/main/docs/skill-metadata-assessment.md)
and [positioning decision](https://github.com/rossicler/enshrouded-tools/blob/main/docs/positioning-decision.md).

Run `yarn test` and `yarn tsc --noEmit --incremental false` for regression and
type checks. The positioning tests cover legacy polar records, explicit polar
and Cartesian positions, base endpoints and invalid coordinates. Browser visual
checks are also needed before shipping a new imported layout.

For the optional full-source integration check:

```powershell
$env:SKILL_DATA_EXPORT = 'C:\path\to\skill-data.json'
yarn test
```
