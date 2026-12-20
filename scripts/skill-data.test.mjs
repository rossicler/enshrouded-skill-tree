import { describe, expect, it } from "vitest";
import fs from "node:fs";
import i18next from "i18next";
import { formatValue, renderText, buildTextTemplate, resolveArgument, loadAuthoredPresentation, runImport, treeContentHash, candidateContentHash,
  appliedCandidate, nextContentHash,
  alignText, localeFormat, GAME_LOCALES, buildEffects, statsFromEffects, roundEffectValue } from "./skill-data.mjs";
import { getGameInterpolationValues, getGamePerLevelValues } from "../packages/core/src/utils/skillInterpolation";
import { isDifferentTreeVersion, SKILL_TREE_CONTENT_HASH, SKILL_TREE_GAME_BUILD, SKILL_TREE_UPDATE } from "../packages/core/src/constants/skillTreeVersion";
import runtime from "../packages/core/src/constants/gameSkillData.json";
import locale from "../packages/core/src/locales/en/nodes.json";
import frLocale from "../packages/core/src/locales/fr/nodes.json";
import mapping from "./skill-data-mapping.json";
import inputs from "./skill-data-inputs.json";

const config = {
  variantType: "keen::impact::ScaledFloatImpactConfig",
  value: { configId: { value: 1 }, value: 0, scaleFactor: 0.1, valueFormat: "Percentage", isSigned: false,
    function: "Linear", source: { sourceEntity: "Self" } },
};
const node = { configValues: { simple: [], scaled: [config] } };
const interpreted = { effects: [{ sourcePath: "configValues.scaled[1]", sourceAttribute: { name: "Level" } }] };
const data = { raw: { balancing: [{ data: { playerHealthPerAP: 50, playerManaPerAP: 20, playerStaminaPerAP: 10 } }] } };

const uiText = {
  gameplayActionLabels: { specialAbility: { status: "resolved", texts: { En_Us: "Special Ability", Fr_Fr: "Capacité spéciale" } },
    guard: { status: "unresolved", texts: {} } },
  punctuation: { decimalSeparator: { status: "resolved", texts: { En_Us: ".", Fr_Fr: "," } } },
  timeUnitsAbbreviations: { status: "resolved", texts: { En_Us: "d,h,min,s", Fr_Fr: "j,h,m,sec" } },
};

describe("game argument formatting", () => {
  it("formats percentage noise, signed values and durations", () => {
    expect(formatValue(0.10000000149, "Percentage")).toBe("10%");
    expect(formatValue(2, "Normal", true)).toBe("+2");
    expect(formatValue(-2, "Normal", true)).toBe("-2");
    expect(formatValue(120, "Duration", false, { seconds: "s" })).toBe("120 s");
    expect(formatValue(2.1, "Normal", false, { decimalSeparator: "," })).toBe("2,1");
    expect(() => formatValue(120, "Duration")).toThrow();
    expect(() => formatValue(NaN, "Normal")).toThrow();
    expect(() => formatValue(1, "Numberless")).toThrow();
  });
  it("takes separators, time units and action labels from the game per locale", () => {
    const inputs = { 19: "specialAbility", 72: "guard" };
    expect(localeFormat({ raw: { uiText } }, "En_Us", inputs)).toEqual({ decimalSeparator: ".", seconds: "s", inputLabels: { 19: "[Special Ability]" } });
    expect(localeFormat({ raw: { uiText } }, "Fr_Fr", inputs)).toEqual({ decimalSeparator: ",", seconds: "sec", inputLabels: { 19: "[Capacité spéciale]" } });
    expect(() => localeFormat({ raw: { uiText } }, "De_De", inputs)).toThrow();
  });
  it("evaluates level scaling without treating character stats as levels", () => {
    expect(resolveArgument({ type: "Config", id: 1 }, node, interpreted, data, 3)).toBe("30%");
    const changed = structuredClone(interpreted);
    changed.effects[0].sourceAttribute.name = "Intelligence";
    expect(() => resolveArgument({ type: "Config", id: 1 }, node, changed, data, 3)).toThrow();
    const unsupported = structuredClone(node);
    unsupported.configValues.scaled[0].variantType = "keen::impact::ScaledDistanceImpactConfig";
    expect(() => resolveArgument({ type: "Config", id: 1 }, unsupported, interpreted, data, 3)).toThrow(/Unsupported numeric config/);
  });
  it("evaluates Frost's scaled time as seconds, as read in game (3/5/7 s)", () => {
    // Game node 712870937, config 3202798761, from build 1076226.
    const frost = { configValues: { simple: [], scaled: [{ variantType: "keen::impact::ScaledTimeImpactConfig",
      value: { configId: { value: 3202798761 }, value: { value: 1000000000 }, scaleFactor: 2, valueFormat: "Duration", isSigned: false,
        function: "Linear", source: { sourceEntity: "Self", attributeRef: "bbf879a8-9af2-4516-830d-e201d7370f02" } } }] } };
    const format = localeFormat({ raw: { uiText } }, "En_Us");
    const argument = { type: "Config", id: 3202798761 };
    const description = { status: "resolved-template", arguments: [argument],
      template: "When receiving Melee damage, the attacker will be slowed down for <b>%k</b>. " };
    const perLevel = { status: "resolved-template", arguments: [argument], template: "<b>%k</b> per level" };
    expect(buildTextTemplate(description, frost, interpreted, data, 3, format).values).toEqual({ gameValue1: ["3 s", "5 s", "7 s"] });
    // The game's per-level line shows the level-1 value, not the 2 s increment.
    expect(buildTextTemplate(perLevel, frost, interpreted, data, 1, format, "gamePerLevelValue").values)
      .toEqual({ gamePerLevelValue1: ["3 s"] });
    expect(resolveArgument(argument, frost, interpreted, data, 2, localeFormat({ raw: { uiText } }, "Fr_Fr"))).toBe("5 sec");
    const changed = structuredClone(interpreted);
    changed.effects[0].sourceAttribute.name = "Intelligence";
    expect(() => resolveArgument(argument, frost, changed, data, 1, format)).toThrow(/scaling source/);
    const notDuration = structuredClone(frost);
    notDuration.configValues.scaled[0].value.valueFormat = "Normal";
    expect(() => resolveArgument(argument, notDuration, interpreted, data, 1, format)).toThrow(/Unsupported time config/);
  });
  it("uses checked balancing values and action labels", () => {
    expect(resolveArgument({ type: "Balancing", id: 0 }, node, interpreted, data, 1)).toBe("50");
    expect(resolveArgument({ type: "Balancing", id: 1 }, node, interpreted, data, 1)).toBe("20");
    expect(resolveArgument({ type: "Balancing", id: 2 }, node, interpreted, data, 1)).toBe("10");
    const format = localeFormat({ raw: { uiText } }, "Fr_Fr", inputs);
    expect(inputs[19]).toBe("specialAbility");
    expect(resolveArgument({ type: "Input", id: 19 }, node, interpreted, data, 1, format)).toBe("[Capacité spéciale]");
    expect(() => resolveArgument({ type: "Input", id: 999 }, node, interpreted, data, 1, format)).toThrow();
  });
  it("preserves paragraphs, handles escaped percents, and rejects argument drift", () => {
    const text = { status: "resolved-template", template: "Gain %k.\nNext line.\n\n100%%", arguments: [{ type: "Config", id: 1 }] };
    expect(renderText(text, node, interpreted, data, 2)).toEqual(["Gain 20%.<br/>Next line.", "100%"]);
    expect(() => renderText({ ...text, arguments: [] }, node, interpreted, data, 1)).toThrow();
    expect(() => renderText({ ...text, template: "No placeholder" }, node, interpreted, data, 1)).toThrow();
    expect(buildTextTemplate(text, node, interpreted, data, 3)).toEqual({
      template: ["Gain {{gameValue1}}.<br/>Next line.", "100%"],
      values: { gameValue1: ["10%", "20%", "30%"] },
    });
  });
});

describe("translated templates", () => {
  const a = { type: "Config", id: 1 }, b = { type: "Config", id: 2 };
  const primary = { status: "resolved-template", tagId: 7, template: "%k then %k", arguments: [a, b] };
  const french = (template, args) => ({ status: "resolved-template", tagId: 7, template, arguments: args });
  const twoConfigs = { configValues: { simple: [], scaled: [config, { ...config, value: { ...config.value, configId: { value: 2 }, scaleFactor: 0.5 } }] } };
  const twoEffects = { effects: [...interpreted.effects, { sourcePath: "configValues.scaled[2]", sourceAttribute: { name: "Level" } }] };

  it("keeps the default locale's placeholder numbers for same-order and reordered arguments", () => {
    expect(alignText(primary, french("%k puis %k", [a, b]), "Fr_Fr").placeholders).toBeUndefined();
    const reordered = alignText(primary, french("%k avant %k", [b, a]), "Fr_Fr");
    expect(buildTextTemplate(reordered, twoConfigs, twoEffects, data, 1)).toEqual({
      template: ["{{gameValue2}} avant {{gameValue1}}"], values: { gameValue1: ["10%"], gameValue2: ["50%"] },
    });
  });

  it("rejects other argument differences unless they are a checked exception", () => {
    expect(() => alignText(primary, french("%k et %k", [b, b]), "Fr_Fr")).toThrow(/arguments differ/);
    expect(() => alignText(primary, { ...french("%k", [a]), tagId: 8 }, "Fr_Fr")).toThrow(/reference differs/);
    expect(() => alignText(primary, undefined, "Fr_Fr")).toThrow(/No Fr_Fr text/);
    const fatal = { status: "resolved-template", tagId: 302340431, template: "%k / %k",
      arguments: [{ type: "Config", id: 2678326661 }, { type: "Config", id: 3431225444 }] };
    const exceptions = [];
    const used = alignText(fatal, { ...fatal, arguments: [fatal.arguments[1], fatal.arguments[1]] }, "Fr_Fr", exceptions);
    expect(used.arguments).toEqual(fatal.arguments);
    expect(exceptions).toHaveLength(1);
    expect(() => alignText(fatal, { ...fatal, arguments: [fatal.arguments[0], fatal.arguments[0]] }, "Fr_Fr")).toThrow();
  });
});

describe("skill effects", () => {
  const attribute = (name, guid = `${name}-guid`) => ({ guid, hash: 1, name, status: "resolved" });
  const lasting = (name, levels, extra = {}) => ({ attribute: attribute(name), operation: "Add", change: "lasting", condition: { status: "always" },
    entity: { node: "impact_nodes.GetParent", field: "entityId" }, node: "impact_nodes.ApplyChange", valueFormat: "Percentage",
    inputs: [{ configId: 168593383, provided: true }], levels, valueStatus: "levels", ...extra });
  const node = (attributeChanges, extra = {}) => ({ gameNodeId: "1", effectStatus: "typed", attributeChanges, untyped: [], effects: [], ...extra });

  it("rounds float32 values to the designers' numbers", () => {
    expect(roundEffectValue(0.019999999552965164)).toBe(0.02);
    expect(roundEffectValue(0.3499999940395355)).toBe(0.35);
    expect(roundEffectValue(-3)).toBe(-3);
    expect(() => roundEffectValue(NaN)).toThrow();
    // Veteran, game node 3653629718 (build 1321983).
    expect(buildEffects(node([lasting("CritChance_Adder_Melee", [0.019999999552965164, 0.03999999910593033, 0.05999999865889549])]), 3)).toEqual({
      effectStatus: "typed",
      effects: [{ attribute: { name: "CritChance_Adder_Melee", guid: "CritChance_Adder_Melee-guid" }, operation: "Add", change: "lasting",
        target: "character", format: "Percentage", levels: [0.02, 0.04, 0.06] }],
    });
  });

  it("keeps conditions and one-time changes, compacting the program path", () => {
    // Blessed Arrows, game node 543522262: Mana on a bow hit.
    const change = lasting("Mana", [8, 16, 24], { change: "instant", node: "impact_nodes.ChangeAttribute", valueFormat: "Normal",
      condition: { status: "conditional", gates: [
        { node: "impact_nodes.ForEachHitEvent", fields: ["tick"], settings: { index: 0, tick: 0 }, inputs: [] },
        { node: "impact_nodes.HasWeaponCategoryType", fields: [], settings: { allowedCategories: ["RangedBow"] },
          inputs: [{ runtime: { field: "weaponCategory", node: "impact_nodes.ForEachHitEvent" } }] },
        { node: "impact_nodes.RandomBranchNode", fields: [], settings: {}, inputs: [{ configId: 3726022082, default: 1, provided: false }] },
        { node: "impact_nodes.IsLess", fields: [], settings: {}, inputs: [{ configId: 7, provided: true }, { constant: "x::value", value: 0.30000001192092896 }] },
      ] } });
    const { effects } = buildEffects(node([change], { effects: [{ configId: 7, levels: [0.10000000149011612, 0.2, 0.3] }] }), 3);
    expect(effects[0]).toMatchObject({ change: "instant", levels: [8, 16, 24] });
    expect(effects[0].conditions).toEqual([
      { node: "ForEachHitEvent", settings: { index: 0, tick: 0 } },
      { node: "HasWeaponCategoryType", settings: { allowedCategories: ["RangedBow"] }, inputs: [{ runtime: "ForEachHitEvent.weaponCategory" }] },
      { node: "RandomBranchNode", inputs: [{ config: 3726022082, default: 1 }] },
      { node: "IsLess", inputs: [{ config: 7, levels: [0.1, 0.2, 0.3] }, { constant: 0.3 }] },
    ]);
  });

  it("returns a value scaled by a character attribute as a per-level factor", () => {
    // Life Essences, game node 1980671994: (3 per level) x (0 + 1 x Intelligence).
    const change = lasting("Health_Max_Adder", undefined, { valueStatus: "derived", valueFormat: undefined, inputs: [
      { configId: 168593383, derived: true, provided: true, via: ["impact_nodes.MulValues"] },
      { configId: 3954229200, derived: true, provided: true, via: ["impact_nodes.MulValues"] },
    ] });
    const configs = [
      { configId: 3954229200, levelsStatus: "scales-with-attribute", value: 0,
        scaling: { factor: 1, function: "Linear", sourceEntity: "Root", input: attribute("Intelligence", "461946f8") } },
      { configId: 168593383, levelsStatus: "per-level", levels: [3, 6, 9] },
    ];
    const { effects } = buildEffects(node([change], { effects: configs }), 3);
    expect(effects[0]).toEqual({ attribute: { name: "Health_Max_Adder", guid: "Health_Max_Adder-guid" }, operation: "Add", change: "lasting",
      target: "character", scaling: { attribute: { name: "Intelligence", guid: "461946f8" }, levels: [3, 6, 9] } });
    // A non-zero base adds a constant part.
    configs[0].value = 2;
    expect(buildEffects(node([change], { effects: configs }), 3).effects[0]).toMatchObject({ levels: [6, 12, 18], scaling: { levels: [3, 6, 9] } });
  });

  it("keeps runtime-only values as their inputs, and lists what is not typed", () => {
    // Absorb, game node 3576056527: Mana minus the damage taken.
    const change = lasting("Mana", undefined, { operation: "Sub", valueStatus: "runtime", valueFormat: undefined,
      inputs: [{ runtime: { field: "healthChange", node: "impact_nodes.ForEachHitEvent" } }] });
    const result = buildEffects(node([change], { effectStatus: "partial", untyped: [
      { kind: "action", node: "impact_nodes.SpawnEntity", reason: "r" }, { kind: "action", node: "impact_nodes.SpawnEntity", reason: "r" },
      { kind: "unread-config", configIds: [5], inText: true, reason: "r" }] }), 3);
    expect(result.effects[0]).toMatchObject({ operation: "Sub", inputs: [{ runtime: "ForEachHitEvent.healthChange" }] });
    expect(result.effects[0].levels).toBeUndefined();
    expect(result.untyped).toEqual([{ kind: "action", action: "SpawnEntity" }, { kind: "unread-config", configIds: [5] }]);
    expect(buildEffects(node([], { effectStatus: "untyped", untyped: [{ kind: "no-program", configIds: [], reason: "r" }] }), 1))
      .toEqual({ effectStatus: "untyped", untyped: [{ kind: "no-program" }] });
  });

  it("derives basic stats from always-on base attribute effects", () => {
    const ranger = buildEffects(node([
      lasting("Endurance_Base", [1, 2, 3], { attribute: attribute("Endurance_Base", "6bd1a147-1ea7-441e-8c6e-6f8b68dbcbfe") }),
      lasting("Dexterity_Base", [1, 2, 3], { attribute: attribute("Dexterity_Base", "4be83310-d59c-4f6d-89dd-1e61e033db86") }),
      lasting("Stamina_Recharge", [5, 10, 15]),
    ]), 3);
    expect(statsFromEffects(ranger.effects)).toEqual({ DEX: 1, ENDURANCE: 1 });
    expect(statsFromEffects([])).toBeUndefined();
    const uneven = structuredClone(ranger.effects);
    uneven[0].levels = [1, 3, 4];
    expect(() => statsFromEffects(uneven)).toThrow(/does not grow by level/);
  });

  it("refuses shapes it does not understand", () => {
    expect(() => buildEffects(node([lasting("X", [1], { attribute: { name: "X", status: "unresolved" } })]), 1)).toThrow(/Unresolved effect attribute/);
    expect(() => buildEffects(node([lasting("X", [1], { change: "sometimes" })]), 1)).toThrow(/Unknown effect change/);
    expect(() => buildEffects(node([lasting("X", [1, 2])]), 3)).toThrow(/do not match the max level/);
    expect(() => buildEffects({ gameNodeId: "1", attributeChanges: [] }, 1)).toThrow(/Missing effect data/);
  });
});

describe("committed import compatibility", () => {
  const presentation = loadAuthoredPresentation();
  it("uses a stable content revision independent of object key order", () => {
    expect(treeContentHash({ nodes: { b: 2, a: 1 }, types: [] })).toBe(
      treeContentHash({ types: [], nodes: { a: 1, b: 2 } }));
    expect(treeContentHash({ nodes: { a: 1 } })).not.toBe(treeContentHash({ nodes: { a: 2 } }));
    expect(runtime.treeVersion.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(SKILL_TREE_CONTENT_HASH).toBe(runtime.treeVersion.contentHash);
    expect(SKILL_TREE_GAME_BUILD).toBe("1321983");
    // release_1.0 has no update number; the app shows the game build instead.
    expect(SKILL_TREE_UPDATE).toBeUndefined();
    expect(isDifferentTreeVersion({})).toBe(false); // pre-versioned builds remain supported
    expect(isDifferentTreeVersion({ treeContentHash: SKILL_TREE_CONTENT_HASH })).toBe(false);
    expect(isDifferentTreeVersion({ treeContentHash: "older-tree" })).toBe(true);
  });
  it("keeps a one-to-one checked mapping that never reuses retired IDs", () => {
    const active = Object.entries(mapping.nodes);
    expect(active).toHaveLength(Object.keys(runtime.nodes).length);
    expect(new Set(active.map(([, entry]) => entry.appId)).size).toBe(active.length);
    for (const [gameId, entry] of active) {
      expect(runtime.nodes[entry.appId].gameNodeId).toBe(gameId);
      expect(runtime.nodes[entry.appId].type).toBe(entry.type);
      expect(presentation.types[entry.type]).toBeDefined();
      expect(presentation.nodes[entry.appId]?.tier).toBeDefined();
    }
    for (const [appId, entry] of Object.entries(mapping.retired)) {
      expect(runtime.nodes[appId]).toBeUndefined();
      expect(runtime.retired[appId]).toEqual({ type: entry.type, name: entry.name });
    }
    expect(Object.keys(runtime.retired)).toEqual(Object.keys(mapping.retired));
  });
  it("keeps the committed hash when the same tree is imported again", () => {
    const applied = appliedCandidate(runtime, locale);
    expect(nextContentHash(applied, runtime, locale)).toBe(runtime.treeVersion.contentHash);
  });
  it("hashes what a build depends on, not its translations", () => {
    const applied = appliedCandidate(runtime, locale);
    const hash = candidateContentHash(applied);
    const [type] = Object.keys(applied.types);
    // Another language, its game text and its number formats: same hash.
    const translated = structuredClone(applied);
    translated.text.xx = { [type]: { name: "X", description: ["X"] } };
    translated.types[type].gameTextLocales = [...(translated.types[type].gameTextLocales ?? []), "xx"];
    translated.types[type].gameLocaleValues = { xx: { gameValues: { gameValue1: "1,5" } } };
    expect(candidateContentHash(translated)).toBe(hash);
    // English text or a cost: a new hash.
    const renamed = structuredClone(applied);
    renamed.text.en[type] = { ...renamed.text.en[type], name: "Renamed" };
    expect(candidateContentHash(renamed)).not.toBe(hash);
    const costlier = structuredClone(applied);
    costlier.types[type].cost += 1;
    expect(candidateContentHash(costlier)).not.toBe(hash);
    expect(nextContentHash(costlier, runtime, locale)).toBe(candidateContentHash(costlier));
  });
  it("generates finite Cartesian centers and an anchor for every base node", () => {
    expect(Object.values(runtime.nodes).some((entry) => entry.base)).toBe(true);
    for (const entry of Object.values(runtime.nodes)) {
      expect(entry.position.kind).toBe("cartesian");
      expect(Number.isFinite(entry.position.x) && Number.isFinite(entry.position.y)).toBe(true);
      expect(Boolean(entry.baseAnchor)).toBe(Boolean(entry.base));
    }
  });
  it("keeps metadata and generated game text levels in sync", () => {
    for (const [type, metadata] of Object.entries(runtime.types)) {
      if (!metadata.gameTextLocales) continue;
      expect(metadata.gameTextLocales).toEqual(Object.keys(GAME_LOCALES));
      expect(locale[type].game.description).toEqual(metadata.description);
      for (const nodes of [locale, frLocale]) expect(JSON.stringify(nodes[type].game)).not.toMatch(/%k|descriptionsByLevel/);
      for (const values of Object.values(metadata.gameLevelValues ?? {})) expect(values).toHaveLength(metadata.maxLevel);
    }
    expect(locale.LIFE_ESSENCES.game.description[0]).toContain("<b>{{gameValue1}}</b>");
    expect(runtime.types.LIFE_ESSENCES.gameLevelValues.gameValue1).toEqual(["3", "6", "9"]);
    expect(locale.MASON.game.description[0]).toContain("<b>{{gameValue1}}</b>");
    expect(runtime.types.MASON.gameLevelValues.gameValue1).toEqual(["10%", "20%", "30%"]);
    // Build 1267041 (1.0): value 0, 3 s per level; build 1076226 was 3/5/7 s.
    expect(runtime.types.FROST.gameLevelValues.gameValue1).toEqual(["3 s", "6 s", "9 s"]);
    expect(runtime.types.FROST.gamePerLevelValues.gamePerLevelValue1).toBe("3 s");
    expect(frLocale.FROST.game.perLevelLabel).toContain("{{gamePerLevelValue1}}");
  });
  it.runIf(Boolean(process.env.SKILL_DATA_EXPORT))("reproduces all English and French levels with i18next and rejects graph drift", async () => {
    const source = JSON.parse(fs.readFileSync(process.env.SKILL_DATA_EXPORT, "utf8"));
    const locales = Object.fromEntries(Object.keys(GAME_LOCALES).map((lang) => [lang,
      JSON.parse(fs.readFileSync(new URL(`../packages/core/src/locales/${lang}/nodes.json`, import.meta.url), "utf8"))]));
    const run = (data) => runImport({ data, mapping, previous: runtime, presentation, locales, inputs });
    const { report, candidate, nextMapping, blockers } = run(source);
    expect(blockers).toEqual([]);
    expect(candidate.treeVersion).toEqual(runtime.treeVersion);
    expect(nextMapping).toEqual(mapping);
    expect(report.unresolvedText).toEqual([]);
    expect(report.retainedStats).toEqual([]);
    // Build 1321983 fixed French Fatal Precision; Shroud Filter still repeats an argument.
    expect(report.argumentExceptions.map((entry) => `${entry.type} ${entry.locale}`).sort()).toEqual(["SHROUD_FILTER Fr_Fr"]);
    for (const [type, metadata] of Object.entries(runtime.types)) expect(candidate.types[type].effects).toEqual(metadata.effects);
    const t = i18next.createInstance();
    await t.init({ lng: "en", ns: ["nodes"], defaultNS: "nodes", resources: Object.fromEntries(Object.entries(locales).map(([lang, nodes]) => [lang, { nodes }])),
      interpolation: { escapeValue: false }, initImmediate: false });
    const interpreted = new Map(source.interpreted.nodes.map((entry) => [entry.gameNodeId, entry]));
    for (const [lang, gameLocale] of Object.entries(GAME_LOCALES)) {
      const tl = t.getFixedT(lang);
      const format = localeFormat(source, gameLocale, inputs);
      const textOf = (entry, field) => gameLocale === source.locale ? entry.texts[field]
        : alignText(entry.texts[field], entry.translations[gameLocale][field], gameLocale);
      for (const raw of source.raw.trees[0].data.nodes.filter((entry) => entry.type !== "Root")) {
        const id = String(raw.id.value), type = mapping.nodes[id].type, metadata = runtime.types[type];
        if (!metadata.gameTextLocales) continue;
        const entry = interpreted.get(id);
        expect(tl(`${type}.game.name`)).toBe(textOf(entry, "name").template);
        for (let level = 1; level <= metadata.maxLevel; level++) {
          expect(tl(`${type}.game.description`, { returnObjects: true,
            ...getGameInterpolationValues(metadata, level, lang) })).toEqual(
            renderText(textOf(entry, "description"), raw, entry, source, level, format));
        }
        const rawLabel = renderText(textOf(entry, "perLevelEffectDescription"), raw, entry, source, 1, format)?.join("<br/>");
        if (rawLabel) expect(tl(`${type}.game.perLevelLabel`, { ...getGamePerLevelValues(metadata, lang) })).toBe(rawLabel);
      }
    }
    source.raw.trees[0].data.links.pop();
    const drifted = run(source);
    expect(Object.values(drifted.report.graph).flat().length).toBeGreaterThan(0);
    expect(drifted.blockers.length).toBeGreaterThan(0);
  });
});
