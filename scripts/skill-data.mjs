import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// The tree data, its presentation and skill text live in the core package.
export const CORE_PATHS = {
  presentation: "packages/core/src/constants/LegacyNodes.ts",
  runtime: "packages/core/src/constants/gameSkillData.json",
  locales: "packages/core/src/locales",
};

// Evaluate only this repository's authored TypeScript presentation, never game data.
export function loadAuthoredPresentation() {
  const filename = path.join(root, CORE_PATHS.presentation);
  const source = fs.readFileSync(filename, "utf8");
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const exports = {};
  new Function("exports", "require", "process", code)(exports, createRequire(filename), process);
  return exports.default;
}

const normalize = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
export const compareIds = (a, b) => a.localeCompare(b, undefined, { numeric: true });
const sortedObject = (object, compare = compareIds) =>
  Object.fromEntries(Object.keys(object).sort(compare).map((key) => [key, object[key]]));

// Undirected, deduplicated and ordered: [low, high] pairs sorted by endpoint.
export function canonicalEdges(pairs) {
  const keys = new Set(pairs.map(([a, b]) => [a, b].sort(compareIds).join("|")));
  return [...keys].map((key) => key.split("|")).sort((x, y) => compareIds(x[0], y[0]) || compareIds(x[1], y[1]));
}

// Hash the imported tree content, not the export time, parser revision or game
// build. Key ordering in a source export must not create a new tree revision.
export function treeContentHash(content) {
  const canonical = (value) => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort()
      .map((key) => [key, canonical(value[key])])) : value;
  return createHash("sha256").update(JSON.stringify(canonical(content))).digest("hex");
}

// Per-locale fields of a type: which locales have game text, and the values
// that a locale formats differently.
const TRANSLATION_FIELDS = ["gameTextLocales", "gameLocaleValues"];

// What a saved build depends on: nodes, links, costs, levels and values, and
// the default locale's text. Translations are left out, so adding or updating
// a language never marks saved builds as made for another tree version.
export const candidateContentHash = ({ nodes, edges, types, text }) =>
  treeContentHash({
    nodes,
    edges,
    types: Object.fromEntries(Object.entries(types).map(([type, metadata]) => [type,
      Object.fromEntries(Object.entries(metadata).filter(([key]) => !TRANSLATION_FIELDS.includes(key)))])),
    text: { [DEFAULT_LOCALE]: text[DEFAULT_LOCALE] },
  });

// The applied tree in candidate form (runtime types carry the default text as
// name/description; the default locale's game text is in its nodes.json).
export const appliedCandidate = (runtime, defaultNodes) => ({
  nodes: runtime.nodes,
  edges: runtime.edges,
  types: Object.fromEntries(Object.entries(runtime.types).map(([type, { name, description, ...metadata }]) => [type, metadata])),
  text: { [DEFAULT_LOCALE]: Object.fromEntries(Object.keys(runtime.types)
    .filter((type) => defaultNodes[type]?.game).map((type) => [type, defaultNodes[type].game])) },
});

// The candidate keeps the applied tree's hash when only translations changed
// (also when the applied hash was computed by an older definition of it).
export const nextContentHash = (candidate, runtime, defaultNodes) => {
  const hash = candidateContentHash(candidate);
  const applied = runtime?.treeVersion?.contentHash;
  return applied && candidateContentHash(appliedCandidate(runtime, defaultNodes)) === hash ? applied : hash;
};

// The app's languages (packages/core/src/locales/locales.json): app locale ->
// game locale whose text the import writes to that locale's nodes.json `game`
// section. The default locale's text is also the metadata fallback.
export const APP_LOCALES = JSON.parse(fs.readFileSync(path.join(root, CORE_PATHS.locales, "locales.json"), "utf8"));
export const GAME_LOCALES = Object.fromEntries(APP_LOCALES.map(({ code, gameLocale }) => [code, gameLocale]));
export const DEFAULT_LOCALE = "en";

// The checked identity file. Version 1 was a bare { gameId: { appId, type } } map.
export function normalizeMapping(mapping) {
  if (!mapping) return { nodes: {}, retired: {} };
  if (!mapping.nodes) return { nodes: mapping, retired: {} };
  return { nodes: mapping.nodes, retired: mapping.retired ?? {} };
}

// Export schemas the importer reads. 1.2.0 adds each node's typed attribute
// effects; a 1.1.0 export has none, so it cannot replace an import that has them.
export const SCHEMA_VERSIONS = ["1.1.0", "1.2.0"];
export const EFFECTS_SCHEMA = "1.2.0";

// Validate the export's shape and index its graph. Links are directed in the
// game data; adjacency here is undirected, matching how unlocking works.
export function parseExport(data) {
  if (!SCHEMA_VERSIONS.includes(data.schemaVersion) || !Array.isArray(data.issues) || data.issues.length || data.raw.trees.length !== 1 || !data.provenance?.gameBuild) {
    throw new Error(`Expected one validated skill tree (schema ${SCHEMA_VERSIONS.join(" or ")})`);
  }
  const raw = data.raw.trees[0].data;
  const allIds = new Set(raw.nodes.map((node) => String(node.id.value)));
  if (allIds.size !== raw.nodes.length) throw new Error("Duplicate source node IDs");
  const texts = new Map(data.interpreted.nodes.map((node) => [node.gameNodeId, node]));
  if (texts.size !== raw.nodes.length || raw.nodes.some((node) => !texts.has(String(node.id.value)))) throw new Error("Missing/duplicate interpreted identities");
  const nodes = raw.nodes.filter((node) => node.type !== "Root");
  const roots = raw.nodes.filter((node) => node.type === "Root");
  const ids = new Set(nodes.map((node) => String(node.id.value)));
  const neighbors = Object.fromEntries(nodes.map((node) => [String(node.id.value), new Set()]));
  const rootOf = {};
  for (const link of raw.links) {
    const a = String(link.sourceNode.value), b = String(link.targetNode.value);
    if (!allIds.has(a) || !allIds.has(b)) throw new Error("Dangling source graph endpoint");
    if (ids.has(a) && ids.has(b)) { neighbors[a].add(b); neighbors[b].add(a); }
    else if (ids.has(a) || ids.has(b)) {
      const skill = ids.has(a) ? a : b;
      if (rootOf[skill]) throw new Error(`Multiple root anchors for ${skill}`);
      rootOf[skill] = ids.has(a) ? b : a;
    }
  }
  const name = (gameId) => texts.get(gameId).texts.name.template;
  return { gameBuild: data.provenance.gameBuild, raw, nodes, roots, texts, neighbors, base: new Set(Object.keys(rootOf)), rootOf, name };
}

// The previous import as an app-shaped tree, for identity suggestions.
export function previousAppTree(previous, presentation) {
  const nodes = Object.fromEntries(Object.entries(previous.nodes).map(([id, node]) => [id, { id, type: node.type, base: Boolean(node.base) }]));
  const edges = Object.fromEntries(Object.keys(nodes).map((id) => [id, []]));
  for (const [a, b] of previous.edges) { edges[a]?.push(b); edges[b]?.push(a); }
  return { nodes, edges, types: presentation.types };
}

// Name + neighbor matching. Only used to initialize a mapping or to suggest a
// type for an unseen game ID; checked identities always come from the mapping.
export function matchNodes(data, app, locale) {
  const parsed = parseExport(data);
  const { nodes, texts, neighbors, base } = parsed;
  const candidates = Object.fromEntries(nodes.map((node) => {
    const id = String(node.id.value);
    const name = normalize(texts.get(id).texts.name.template);
    return [id, Object.values(app.nodes).filter((other) => {
      const names = [other.type, locale[other.type]?.name, app.types[other.type]?.name].filter(Boolean);
      return names.some((value) => normalize(value) === name)
        || (id === "2877196577" && other.type === "HEALER_REVIVE");
    }).map((other) => other.id)];
  }));
  // Propagate already unique neighbor matches to disambiguate repeated names.
  // No nearest-position fallback: ambiguous placements must remain explicit.
  let changed = true;
  while (changed) {
    changed = false;
    const unique = new Set(Object.values(candidates).filter((list) => list.length === 1).flat());
    for (const node of nodes) {
      const id = String(node.id.value), before = candidates[id];
      if (before.length <= 1) continue;
      const after = before.filter((candidate) => {
        if (before.length > 1 && unique.has(candidate)) return false;
        if (Boolean(app.nodes[candidate].base) !== base.has(id)) return false;
        return [...neighbors[id]].filter((neighbor) => candidates[neighbor].length === 1)
          .every((neighbor) => app.edges[candidate].includes(candidates[neighbor][0]));
      });
      if (after.length && after.length !== before.length) { candidates[id] = after; changed = true; }
    }
  }
  return { candidates, ...parsed };
}

export function initialMapping(data, app, locale) {
  const match = matchNodes(data, app, locale);
  const nodes = Object.fromEntries(Object.entries(match.candidates).filter(([, ids]) => ids.length === 1)
    .map(([gameId, [appId]]) => [gameId, { appId, type: app.nodes[appId].type }]));
  const unresolved = Object.entries(match.candidates).filter(([, ids]) => ids.length !== 1)
    .map(([gameId, candidates]) => ({ gameId, name: match.name(gameId), candidates }));
  return { mapping: { nodes, retired: {} }, unresolved };
}

// Game-provided formatting for one locale: its decimal separator, its seconds
// abbreviation and its gameplay-action labels for Input arguments. `inputs`
// (scripts/skill-data-inputs.json) maps Input argument IDs to label keys.
export function localeFormat(data, gameLocale, inputs = {}) {
  const ui = data.raw.uiText;
  const text = (entry, what) => {
    const value = entry?.status === "resolved" ? entry.texts[gameLocale] : undefined;
    if (!value) throw new Error(`The export has no ${gameLocale} ${what}`);
    return value;
  };
  // "d,h,min,s": days, hours, minutes, seconds.
  const units = text(ui?.timeUnitsAbbreviations, "time units").split(",").map((unit) => unit.trim());
  if (units.length !== 4 || units.some((unit) => !unit)) throw new Error(`Unexpected ${gameLocale} time units`);
  const inputLabels = {};
  for (const [id, key] of Object.entries(inputs)) {
    const label = ui.gameplayActionLabels[key];
    if (label?.status === "resolved" && label.texts[gameLocale]) inputLabels[id] = `[${label.texts[gameLocale]}]`;
  }
  return { decimalSeparator: text(ui.punctuation?.decimalSeparator, "decimal separator"), seconds: units[3], inputLabels };
}

export function formatValue(value, format, signed = false, { decimalSeparator = ".", seconds } = {}) {
  if (!Number.isFinite(value)) throw new Error("Non-finite numeric argument");
  const clean = (n) => String(Number(n.toPrecision(7))).replace(".", decimalSeparator);
  const sign = signed && value > 0 ? "+" : "";
  if (format === "Normal") return sign + clean(value);
  if (format === "Percentage") return sign + clean(value * 100) + "%";
  if (format === "Duration") {
    if (!seconds) throw new Error("Duration needs the game's seconds abbreviation");
    return `${sign}${clean(value)} ${seconds}`;
  }
  throw new Error(`Unsupported value format: ${format}`);
}

// `format` comes from localeFormat: decimal separator, seconds unit, input labels.
export function resolveArgument(argument, node, interpreted, data, level, format = {}) {
  if (argument.type === "Input") {
    if (!format.inputLabels?.[argument.id]) throw new Error(`Input action ${argument.id} needs a game label in scripts/skill-data-inputs.json`);
    return format.inputLabels[argument.id];
  }
  if (argument.type === "Balancing") {
    const field = { 0: "playerHealthPerAP", 1: "playerManaPerAP", 2: "playerStaminaPerAP" }[argument.id];
    if (!field || data.raw.balancing.length !== 1) throw new Error(`Unknown balancing argument ${argument.id}`);
    return formatValue(data.raw.balancing[0].data[field], "Normal", false, format);
  }
  if (argument.type !== "Config") throw new Error(`Unknown argument type ${argument.type}`);
  const entries = ["simple", "scaled"].flatMap((group) => node.configValues[group].map((config, i) =>
    ({ ...config, sourcePath: `configValues.${group}[${i + 1}]` })));
  const matches = entries.filter((config) => config.value.configId.value === argument.id);
  if (matches.length !== 1) throw new Error(`Expected one config for ${argument.id}`);
  const config = matches[0], value = config.value;
  const numeric = /^keen::impact::(?:Scaled)?(?:Float|Sint32|Uint32)ImpactConfig$/;
  const time = /^keen::impact::(?:Scaled)?TimeImpactConfig$/;
  let result;
  if (numeric.test(config.variantType)) result = value.value;
  else if (time.test(config.variantType)) {
    // A time is { value: nanoseconds }; its scale factor is in seconds
    // (Frost: 1e9 ns + 2 * level = 3/5/7 s, confirmed in game).
    if (value.valueFormat !== "Duration" || !Number.isFinite(value.value?.value)) {
      throw new Error(`Unsupported time config ${argument.id}`);
    }
    result = value.value.value / 1e9;
  } else throw new Error(`Unsupported numeric config ${config.variantType}`);
  if (config.sourcePath.includes(".scaled")) {
    const effect = interpreted.effects.find((effect) => effect.sourcePath === config.sourcePath);
    if (value.function !== "Linear" || effect?.sourceAttribute?.name !== "Level" || value.source.sourceEntity !== "Self") {
      throw new Error(`Unsupported scaling source/function for ${argument.id}`);
    }
    result += value.scaleFactor * level;
  }
  return formatValue(result, value.valueFormat, value.isSigned, format);
}

export function renderText(text, node, interpreted, data, level, format) {
  if (text.status === "absent") return undefined;
  if (text.status !== "resolved-template") throw new Error("Unresolved localization template");
  let index = 0;
  const rendered = text.template.replace(/%%|%k/g, (token) => {
    if (token === "%%") return "%";
    const argument = text.arguments[index++];
    if (!argument) throw new Error("Missing placeholder argument");
    return resolveArgument(argument, node, interpreted, data, level, format);
  });
  if (index !== text.arguments.length) throw new Error("Unused placeholder arguments");
  if (/%[a-z]/i.test(rendered)) throw new Error("Unknown text placeholder");
  return rendered.trim().split(/\n\s*\n/).map((paragraph) => paragraph.trim().replace(/\n/g, "<br/>"));
}

// `text.placeholders` (from alignText) numbers a translation's %k in the
// default locale's order, so every locale shares the {{gameValueN}} keys.
export function buildTextTemplate(text, node, interpreted, data, maxLevel, format, keyPrefix = "gameValue") {
  if (text.status === "absent") return undefined;
  if (text.status !== "resolved-template") throw new Error("Unresolved localization template");
  const values = {};
  let index = 0;
  const rendered = text.template.replace(/%%|%k/g, (token) => {
    if (token === "%%") return "%";
    const argument = text.arguments[index];
    const key = `${keyPrefix}${text.placeholders?.[index] ?? index + 1}`;
    index++;
    if (!argument) throw new Error("Missing placeholder argument");
    values[key] = Array.from({ length: maxLevel }, (_, level) =>
      resolveArgument(argument, node, interpreted, data, level + 1, format));
    return `{{${key}}}`;
  });
  if (index !== text.arguments.length) throw new Error("Unused placeholder arguments");
  if (/%[a-z]/i.test(rendered)) throw new Error("Unknown text placeholder");
  return {
    template: rendered.trim().split(/\n\s*\n/).map((paragraph) => paragraph.trim().replace(/\n/g, "<br/>")),
    values,
  };
}

const argumentList = (args = []) => args.map((argument) => `${argument.type}:${argument.id}`).join(",");

// Game tags whose translation reuses one argument in place of another
// (reviewed against build 1076226). The translated wording is used with the
// default locale's arguments in its order, so each number matches its sentence;
// the game itself shows the repeated value. Applies only while both argument
// lists are exactly these; any other mismatch leaves the text unresolved.
export const ARGUMENT_EXCEPTIONS = {
  // Fatal Precision: crit chance, crit damage (Fr_Fr repeats crit damage).
  "Fr_Fr:302340431": { primary: "Config:2678326661,Config:3431225444", translated: "Config:3431225444,Config:3431225444" },
  // Shroud Filter: chance, seconds, meters (Fr_Fr shows meters for the seconds).
  "Fr_Fr:3252117447": { primary: "Config:3726022082,Config:4187939369,Config:1815063917", translated: "Config:3726022082,Config:1815063917,Config:1815063917" },
};

// A translated text whose %k placeholders are numbered by the default locale's
// arguments. `exceptions` collects any ARGUMENT_EXCEPTIONS entry that was used.
export function alignText(primary, translated, gameLocale, exceptions = []) {
  if (!translated) throw new Error(`No ${gameLocale} text in the export`);
  if (translated.status !== primary.status || (primary.status !== "absent" && translated.tagId !== primary.tagId)) {
    throw new Error(`${gameLocale} text reference differs from the default locale`);
  }
  if (translated.status !== "resolved-template") return translated;
  const want = argumentList(primary.arguments), have = argumentList(translated.arguments);
  if (want === have) return translated;
  const exception = ARGUMENT_EXCEPTIONS[`${gameLocale}:${primary.tagId}`];
  if (exception && exception.primary === want && exception.translated === have) {
    exceptions.push({ locale: gameLocale, tagId: primary.tagId, primary: want, translated: have });
    return { ...translated, arguments: primary.arguments };
  }
  // The same arguments in another order: number each by its default-locale position.
  const keys = primary.arguments.map((argument) => `${argument.type}:${argument.id}`);
  const placeholders = translated.arguments.map((argument) => keys.indexOf(`${argument.type}:${argument.id}`) + 1);
  const sorted = [...placeholders].sort((a, b) => a - b);
  if (new Set(keys).size !== keys.length || sorted.some((value, i) => value !== i + 1)) {
    throw new Error(`${gameLocale} arguments differ from the default locale (${have} vs ${want})`);
  }
  return { ...translated, placeholders };
}

const TYPE_KEY = /^[A-Z][A-Z0-9_]*$/;
const APP_ID = /^[1-9]\d*$/;
// Game attribute GUIDs for the basic stats an Attribute node can raise.
const STAT_KEYS = {
  "0b1ceec5-402d-43ff-9a12-43392d53cf26": "CONS",
  "4be83310-d59c-4f6d-89dd-1e61e033db86": "DEX",
  "6bd1a147-1ea7-441e-8c6e-6f8b68dbcbfe": "ENDURANCE",
  "2609852d-a281-4176-804e-b2dc4b8eb8e8": "INT",
  "0e31beac-22c5-4572-a98a-e39dca2bd1f7": "SPIRIT",
  "64810163-59a0-4b55-82b9-5bb6290b22d7": "STR",
};

// Effect values are float32 widened to float64 (0.019999999552965164); six
// significant digits restore the designers' numbers (0.02).
export const roundEffectValue = (value) => {
  if (!Number.isFinite(value)) throw new Error("Non-finite effect value");
  return Number(value.toPrecision(6));
};
const roundIfNumber = (value) => typeof value === "number" ? roundEffectValue(value) : value;
const shortNode = (node) => String(node).replace(/^impact_nodes\./, "");
const CHARACTER_ENTITIES = ["impact_nodes.GetRoot", "impact_nodes.GetParent"];
const OPERATIONS = ["Add", "Sub", "Mul", "Div"];

// One program input in compact form: a config (with its per-level values when
// the node provides them), a constant, a character attribute read at runtime,
// or a runtime field of an event node. `via` names the nodes combining it.
function compactInput(input, configLevels) {
  let compact;
  if ("configId" in input) {
    compact = { config: input.configId };
    if (input.provided) {
      const levels = configLevels(input.configId);
      if (levels) compact.levels = levels;
    } else if ("default" in input) compact.default = roundIfNumber(input.default);
  } else if ("constant" in input) compact = { constant: roundIfNumber(input.value) };
  else if (input.runtime?.attribute?.name) compact = { attribute: input.runtime.attribute.name };
  else if (input.runtime?.field && input.runtime.node) compact = { runtime: `${shortNode(input.runtime.node)}.${input.runtime.field}` };
  else throw new Error(`Unsupported effect input ${JSON.stringify(input)}`);
  if (input.via?.length) compact.via = input.via.map(shortNode);
  return compact;
}

// A value computed from several inputs multiplied together (MulValues): per-level
// configs and constants, and at most one character attribute (a config scaled by
// an attribute of the character, or the attribute read at runtime). Returns
// per-level `levels` and/or `scaling` (attribute and per-level factor), or
// undefined when the value only exists at runtime.
function productValue(inputs, configEffect, maxLevel) {
  if (!inputs.length || inputs.some((input) => inputs.length > 1 && JSON.stringify(input.via) !== JSON.stringify(["impact_nodes.MulValues"]))) return undefined;
  // product: the per-level factors; term: the one attribute input, base + scale * attribute.
  let product = Array(maxLevel).fill(1), term;
  const times = (values) => { product = product.map((value, i) => value * values[values.length === 1 ? 0 : i]); };
  for (const input of inputs) {
    const effect = "configId" in input && input.provided ? configEffect(input.configId) : undefined;
    if (Array.isArray(effect?.levels) && effect.levels.every(Number.isFinite) && [1, maxLevel].includes(effect.levels.length)) times(effect.levels);
    else if (effect?.levelsStatus === "scales-with-attribute" && effect.scaling?.function === "Linear" && effect.scaling.sourceEntity === "Root"
      && Number.isFinite(effect.scaling.factor) && Number.isFinite(effect.value) && effect.scaling.input?.status === "resolved" && !term) {
      term = { attribute: effect.scaling.input, base: effect.value, scale: effect.scaling.factor };
    } else if (!("configId" in input) && "constant" in input && Number.isFinite(input.value)) times([input.value]);
    else if (input.runtime?.node === "impact_nodes.FetchAttribute" && input.runtime.attribute?.status === "resolved" && !term) {
      term = { attribute: input.runtime.attribute, base: 0, scale: 1 };
    } else return undefined;
  }
  if (!term) return { levels: product.map(roundEffectValue) };
  // product * (base + scale * attribute) = product * base + (product * scale) * attribute
  return {
    ...(term.base ? { levels: product.map((value) => roundEffectValue(value * term.base)) } : {}),
    scaling: { attribute: { name: term.attribute.name, guid: term.attribute.guid }, levels: product.map((value) => roundEffectValue(value * term.scale)) },
  };
}

const UNTYPED_DETAIL = { action: (entry) => ({ action: shortNode(entry.node) }),
  "no-program": (entry) => entry.configIds?.length ? { configIds: entry.configIds } : {},
  "unread-config": (entry) => entry.configIds?.length ? { configIds: entry.configIds } : {} };

// A node's typed attribute effects (export schema 1.2.0 `attributeChanges`),
// compact and rounded, plus its effect status and what is not typed. Throws on
// shapes the app does not understand, so they are reviewed before applying.
export function buildEffects(interpreted, maxLevel) {
  if (typeof interpreted.effectStatus !== "string" || !Array.isArray(interpreted.attributeChanges) || !Array.isArray(interpreted.untyped)) {
    throw new Error(`Missing effect data for ${interpreted.gameNodeId}`);
  }
  const configEffect = (configId) => (interpreted.effects ?? []).find((effect) => effect.configId === configId);
  const configLevels = (configId) => {
    const levels = configEffect(configId)?.levels;
    return Array.isArray(levels) && levels.every(Number.isFinite) ? levels.map(roundEffectValue) : undefined;
  };
  const effects = interpreted.attributeChanges.map((change) => {
    const where = `${interpreted.gameNodeId} ${change.attribute?.name}`;
    if (change.attribute?.status !== "resolved" || !change.attribute.name || !change.attribute.guid) throw new Error(`Unresolved effect attribute: ${where}`);
    const operation = change.operation ?? (change.node === "impact_nodes.SetAttribute" ? "Set" : undefined);
    if (!OPERATIONS.includes(operation) && operation !== "Set") throw new Error(`Unknown effect operation ${change.operation}: ${where}`);
    if (!["lasting", "instant"].includes(change.change)) throw new Error(`Unknown effect change ${change.change}: ${where}`);
    if (!["always", "conditional"].includes(change.condition?.status)) throw new Error(`Unknown effect condition: ${where}`);
    if (!change.entity?.node) throw new Error(`Effect without a target: ${where}`);
    const effect = {
      attribute: { name: change.attribute.name, guid: change.attribute.guid },
      operation,
      change: change.change,
      target: CHARACTER_ENTITIES.includes(change.entity.node) ? "character" : `${shortNode(change.entity.node)}.${change.entity.field}`,
      ...(change.valueFormat ? { format: change.valueFormat } : {}),
    };
    if (["levels", "program-constant"].includes(change.valueStatus)) {
      if (!Array.isArray(change.levels) || ![1, maxLevel].includes(change.levels.length)) throw new Error(`Effect levels do not match the max level: ${where}`);
      effect.levels = Array.from({ length: maxLevel }, (_, i) => roundEffectValue(change.levels[change.levels.length === 1 ? 0 : i]));
    } else {
      const value = productValue(change.inputs ?? [], configEffect, maxLevel);
      if (value) Object.assign(effect, value);
      else effect.inputs = (change.inputs ?? []).map((input) => compactInput(input, configLevels));
    }
    if (change.condition.status === "conditional") {
      effect.conditions = (change.condition.gates ?? []).map((gate) => ({
        node: shortNode(gate.node),
        ...(gate.settings && Object.keys(gate.settings).length ? { settings: gate.settings } : {}),
        ...(gate.inputs?.length ? { inputs: gate.inputs.map((input) => compactInput(input, configLevels)) } : {}),
      }));
    }
    return effect;
  });
  // What the export could not type, once per kind and detail.
  const untyped = [...new Set(interpreted.untyped.map((entry) => JSON.stringify({ kind: entry.kind, ...(UNTYPED_DETAIL[entry.kind]?.(entry) ?? {}) })))]
    .map((entry) => JSON.parse(entry));
  return {
    effectStatus: interpreted.effectStatus,
    ...(effects.length ? { effects } : {}),
    ...(untyped.length ? { untyped } : {}),
  };
}

// Basic stats (CONS, DEX, ...) a skill raises while learned: always-on additions
// to a basic attribute's base value, per purchased level. Undefined when none.
export function statsFromEffects(effects = []) {
  const stats = {};
  for (const effect of effects) {
    const stat = STAT_KEYS[effect.attribute.guid];
    if (!stat || effect.change !== "lasting" || effect.conditions || effect.target !== "character") continue;
    if (effect.operation !== "Add" || !effect.levels || effect.scaling) throw new Error(`Unsupported basic stat effect on ${effect.attribute.name}`);
    if (effect.levels.some((value, i) => value !== roundEffectValue(effect.levels[0] * (i + 1)))) throw new Error(`Basic stat ${effect.attribute.name} does not grow by level`);
    stats[stat] = (stats[stat] ?? 0) + effect.levels[0];
  }
  return Object.keys(stats).length ? sortedObject(stats, (a, b) => a.localeCompare(b)) : undefined;
}
const sameStats = (a, b) => JSON.stringify(a ? sortedObject(a, (x, y) => x.localeCompare(y)) : null)
  === JSON.stringify(b ? sortedObject(b, (x, y) => x.localeCompare(y)) : null);

// Compare an export with the checked mapping and the previous import, by
// stable game ID. Never throws for structural differences: they are reported,
// proposed as decisions, and gated on explicit approval.
export function planImport({ data, mapping: rawMapping, previous, presentation, locales, changes }) {
  const locale = locales[DEFAULT_LOCALE];
  const parsed = parseExport(data);
  const mapping = normalizeMapping(rawMapping);
  const blockers = [], warnings = [];
  const exportIds = parsed.nodes.map((node) => String(node.id.value)).sort(compareIds);
  const exportSet = new Set(exportIds);
  const previousName = (type) => locale[type]?.game?.name ?? locale[type]?.name ?? presentation.types[type]?.name ?? type;

  const kept = exportIds.filter((gameId) => mapping.nodes[gameId]);
  const added = exportIds.filter((gameId) => !mapping.nodes[gameId]);
  const removed = Object.keys(mapping.nodes).filter((gameId) => !exportSet.has(gameId)).sort(compareIds);
  const retiredByGameId = Object.fromEntries(Object.entries(mapping.retired).map(([appId, entry]) => [entry.gameId, appId]));

  const renamed = kept.filter((gameId) => normalize(parsed.name(gameId)) !== normalize(previousName(mapping.nodes[gameId].type)))
    .map((gameId) => ({ gameId, ...mapping.nodes[gameId], before: previousName(mapping.nodes[gameId].type), after: parsed.name(gameId) }));
  const removedInfo = removed.map((gameId) => ({ gameId, ...mapping.nodes[gameId], name: previousName(mapping.nodes[gameId].type) }));
  const possibleReIds = added.flatMap((gameId) => removedInfo.filter((entry) => normalize(entry.name) === normalize(parsed.name(gameId)))
    .map((entry) => ({ gameId, name: parsed.name(gameId), previousGameId: entry.gameId, appId: entry.appId })));

  // Proposed decisions: restore retired IDs for returning game IDs, reuse an app
  // ID only for an unambiguous same-name re-ID, otherwise allocate a new ID.
  const usedIds = [...Object.values(mapping.nodes).map((entry) => entry.appId), ...Object.keys(mapping.retired), ...Object.keys(previous.nodes)];
  let nextId = Math.max(0, ...usedIds.filter((id) => APP_ID.test(id)).map(Number)) + 1;
  const knownTypes = new Set([...Object.keys(presentation.types), ...Object.values(mapping.nodes).map((entry) => entry.type)]);
  const suggestType = (name) => {
    const existing = [...knownTypes].find((type) => normalize(previousName(type)) === normalize(name));
    if (existing) return existing;
    let key = name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "NEW_SKILL";
    if (!/^[A-Z]/.test(key)) key = `SKILL_${key}`;
    for (let n = 2; knownTypes.has(key); n++) key = `${key.replace(/_\d+$/, "")}_${n}`;
    knownTypes.add(key);
    return key;
  };
  const proposal = { gameBuild: parsed.gameBuild, add: {}, reassign: {}, remove: [], retype: {} };
  const reIdCount = (list, key, value) => list.filter((entry) => entry[key] === value).length;
  for (const gameId of added) {
    const reId = possibleReIds.find((entry) => entry.gameId === gameId);
    if (retiredByGameId[gameId]) {
      const appId = retiredByGameId[gameId];
      proposal.add[gameId] = { appId, type: mapping.retired[appId].type };
    } else if (reId && reIdCount(possibleReIds, "gameId", gameId) === 1 && reIdCount(possibleReIds, "previousGameId", reId.previousGameId) === 1) {
      proposal.reassign[gameId] = reId.previousGameId;
    } else {
      proposal.add[gameId] = { appId: String(nextId++), type: suggestType(parsed.name(gameId)) };
    }
  }
  proposal.remove = removed.filter((gameId) => !Object.values(proposal.reassign).includes(gameId));

  // Effective decisions: the reviewed changes file when given, else the proposal
  // (previewed as-is, but any structural or graph change still needs approval).
  const source = changes ?? proposal;
  const decisions = {
    add: source.add ?? {}, reassign: source.reassign ?? {}, remove: source.remove ?? [], retype: source.retype ?? {},
  };
  if (changes && changes.gameBuild !== parsed.gameBuild) blockers.push(`Changes were approved for build ${changes.gameBuild}, not ${parsed.gameBuild}; review the new preview`);
  const structural = added.length || removed.length;
  if (structural && !changes) blockers.push("Structural changes need a reviewed changes file (start from changes.proposed.json)");

  const nextNodes = {};
  for (const gameId of kept) nextNodes[gameId] = { ...mapping.nodes[gameId] };
  const reassignTargets = Object.values(decisions.reassign);
  for (const [gameId, previousGameId] of Object.entries(decisions.reassign)) {
    if (!added.includes(gameId)) { blockers.push(`reassign: ${gameId} is not a new game ID`); continue; }
    if (!removed.includes(previousGameId)) { blockers.push(`reassign: ${previousGameId} is not a removed game ID`); continue; }
    if (reassignTargets.filter((id) => id === previousGameId).length > 1) { blockers.push(`reassign: ${previousGameId} is claimed more than once`); continue; }
    nextNodes[gameId] = { ...mapping.nodes[previousGameId] };
  }
  const nextRetired = { ...mapping.retired };
  for (const [gameId, entry] of Object.entries(decisions.add)) {
    if (!added.includes(gameId)) { blockers.push(`add: ${gameId} is not a new game ID`); continue; }
    if (decisions.reassign[gameId]) { blockers.push(`add: ${gameId} is also reassigned`); continue; }
    if (!APP_ID.test(entry?.appId ?? "")) { blockers.push(`add: ${gameId} needs a positive integer appId`); continue; }
    if (!TYPE_KEY.test(entry.type ?? "")) { blockers.push(`add: ${gameId} needs an UPPER_SNAKE type key`); continue; }
    if (mapping.retired[entry.appId]) {
      if (mapping.retired[entry.appId].gameId !== gameId) { blockers.push(`add: app ID ${entry.appId} is retired; never reuse it for another skill`); continue; }
      delete nextRetired[entry.appId];
    }
    nextNodes[gameId] = { appId: entry.appId, type: entry.type };
  }
  for (const gameId of added) if (!nextNodes[gameId]) blockers.push(`Undecided new game node ${gameId} (${parsed.name(gameId)})`);
  for (const gameId of removed) {
    if (reassignTargets.includes(gameId)) continue;
    if (!decisions.remove.includes(gameId)) { blockers.push(`Undecided removed game node ${gameId} (app ${mapping.nodes[gameId].appId})`); continue; }
    const { appId, type } = mapping.nodes[gameId];
    nextRetired[appId] = { gameId, type, name: previousName(type), build: parsed.gameBuild };
  }
  for (const gameId of decisions.remove) if (!removed.includes(gameId)) blockers.push(`remove: ${gameId} is not a removed game ID`);
  for (const [gameId, type] of Object.entries(decisions.retype)) {
    if (!nextNodes[gameId]) { blockers.push(`retype: ${gameId} is not a mapped game node`); continue; }
    if (!TYPE_KEY.test(type)) { blockers.push(`retype: ${type} is not an UPPER_SNAKE type key`); continue; }
    nextNodes[gameId].type = type;
  }
  const appIds = Object.values(nextNodes).map((entry) => entry.appId);
  for (const appId of new Set(appIds.filter((id, index) => appIds.indexOf(id) !== index))) blockers.push(`App ID ${appId} is assigned to more than one game node`);
  for (const appId of appIds) if (nextRetired[appId]) blockers.push(`App ID ${appId} is both active and retired`);

  // Graph differences in app-ID space. Unmapped game IDs appear as game:<id>.
  const appId = (gameId) => nextNodes[gameId]?.appId ?? `game:${gameId}`;
  const nextEdges = canonicalEdges(Object.entries(parsed.neighbors).flatMap(([a, list]) => [...list].map((b) => [appId(a), appId(b)])));
  const edgeKey = ([a, b]) => `${a}|${b}`;
  const previousEdges = canonicalEdges(previous.edges);
  const previousKeys = new Set(previousEdges.map(edgeKey)), nextKeys = new Set(nextEdges.map(edgeKey));
  const nextBase = [...parsed.base].map(appId).sort(compareIds);
  const previousBase = Object.keys(previous.nodes).filter((id) => previous.nodes[id].base).sort(compareIds);
  const graph = {
    added: nextEdges.filter((edge) => !previousKeys.has(edgeKey(edge))),
    removed: previousEdges.filter((edge) => !nextKeys.has(edgeKey(edge))),
    baseAdded: nextBase.filter((id) => !previousBase.includes(id)),
    baseRemoved: previousBase.filter((id) => !nextBase.includes(id)),
  };
  proposal.graph = graph;
  const graphChanged = Object.values(graph).some((list) => list.length);
  if (graphChanged && (!changes || JSON.stringify(changes.graph) !== JSON.stringify(graph))) {
    blockers.push("Graph or base-link changes are not approved exactly; copy the reviewed graph section from changes.proposed.json");
  }

  // Presentation is app-owned: new types need authored colors/icons first.
  const usedTypes = [...new Set(Object.values(nextNodes).map((entry) => entry.type))].sort();
  const missingPresentation = usedTypes.filter((type) => !presentation.types[type]);
  for (const type of missingPresentation) blockers.push(`Type ${type} needs authored presentation in ${CORE_PATHS.presentation} (color, icon/assets)`);
  // Locales with a game locale get the game's text (unresolved text blocks
  // apply in runImport); others need their own translation. This is the
  // minimum for apply; scripts/validate-translations.js checks the rest
  // (names, placeholders, per-level lines) at build time.
  for (const type of usedTypes) {
    for (const [lang, nodes] of Object.entries(locales)) {
      if (!GAME_LOCALES[lang] && !nodes[type]?.description?.length) blockers.push(`Type ${type} needs a translation (description) in ${CORE_PATHS.locales}/${lang}/nodes.json`);
    }
  }
  for (const gameId of added) {
    const id = nextNodes[gameId]?.appId;
    if (id && !presentation.nodes[id]) warnings.push(`Node ${id} (${parsed.name(gameId)}) has no authored tier; it renders as "small"`);
  }
  for (const type of usedTypes) {
    if (presentation.types[type]?.hasIcon && !fs.existsSync(path.join(root, "packages/react/assets/skills", `${type}.png`))) {
      warnings.push(`Type ${type} has hasIcon but packages/react/assets/skills/${type}.png is missing`);
    }
  }

  const report = {
    gameBuild: parsed.gameBuild,
    previousGameBuild: previous.provenance?.gameBuild,
    counts: { exportNodes: exportIds.length, kept: kept.length, added: added.length, removed: removed.length },
    added: added.map((gameId) => ({ gameId, name: parsed.name(gameId), base: parsed.base.has(gameId),
      neighbors: [...parsed.neighbors[gameId]].map(appId).sort(compareIds) })),
    removed: removedInfo,
    possibleReIds,
    returning: added.filter((gameId) => retiredByGameId[gameId]).map((gameId) => ({ gameId, appId: retiredByGameId[gameId] })),
    renamed,
    graph,
  };
  const nextMapping = { nodes: sortedObject(nextNodes), retired: sortedObject(nextRetired) };
  return { parsed, report, proposal, nextMapping, blockers, warnings };
}

// Game text and values per app locale. `formats` maps each app locale with a
// game locale to its localeFormat; the default locale must be first.
export function buildCandidate(data, parsed, nextMapping, previous, presentation, formats) {
  const { raw, roots } = parsed;
  const center = {
    x: roots.reduce((sum, node) => sum + node.uiPosition.x, 0) / roots.length,
    y: roots.reduce((sum, node) => sum + node.uiPosition.y, 0) / roots.length,
  };
  const scale = 198 / (roots.reduce((sum, node) => sum + Math.hypot(node.uiPosition.x - center.x, node.uiPosition.y - center.y), 0) / roots.length);
  if (!Number.isFinite(scale) || scale <= 0) throw new Error("Invalid game root geometry");
  const xy = (position) => {
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) throw new Error("Invalid game coordinates");
    return { x: (position.x - center.x) * scale, y: (position.y - center.y) * scale };
  };
  const rootById = new Map(roots.map((node) => [String(node.id.value), node]));
  const languages = Object.keys(formats);
  if (languages[0] !== DEFAULT_LOCALE) throw new Error(`The ${DEFAULT_LOCALE} format must come first`);
  // Runtime schema 1.1.0 adds each type's typed effects (effectStatus, effects, untyped).
  const candidate = { schemaVersion: "1.1.0", provenance: data.provenance, transform: { center, scale }, nodes: {}, edges: [], retired: {}, types: {},
    text: Object.fromEntries(languages.map((lang) => [lang, {}])) };
  const textReport = { unresolvedText: [], retainedStats: [], changes: [], typeConflicts: [], nodeErrors: [], argumentExceptions: [] };
  const conflicted = new Set();
  for (const node of raw.nodes.filter((node) => node.type !== "Root")) {
    const gameId = String(node.id.value);
    if (!nextMapping.nodes[gameId]) continue; // undecided additions are reported by planImport
    const { appId, type } = nextMapping.nodes[gameId];
    const interpreted = parsed.texts.get(gameId);
    const original = { ...presentation.types[type], ...previous.types[type] };
    const isNewType = !previous.types[type];
    const metadata = { cost: node.costs, maxLevel: interpreted.maxPurchasableLevel };
    try {
      // Typed effects come with schema 1.2.0; older exports have none.
      const effectData = data.schemaVersion === EFFECTS_SCHEMA ? buildEffects(interpreted, metadata.maxLevel) : undefined;
      const effectStats = statsFromEffects(effectData?.effects);
      const attribute = node.configValues.simple.find((config) => config.variantType === "keen::impact::AttributeReferenceConfig" && STAT_KEYS[config.value.value]);
      if (node.type === "Attribute" && attribute) {
        const increment = node.configValues.simple.find((config) => config.variantType === "keen::impact::Sint32ImpactConfig" && config.value.configId.value === 168593383);
        if (!Number.isFinite(increment?.value.value) || node.configValues.scaled.length) throw new Error(`Unsupported attribute increment ${gameId}`);
        metadata.stats = { [STAT_KEYS[attribute.value.value]]: increment.value.value };
        if (!isNewType && JSON.stringify(original.stats) !== JSON.stringify(metadata.stats)) throw new Error(`Basic stat change needs review: ${gameId}`);
        if (effectData && !sameStats(effectStats, metadata.stats)) throw new Error(`Attribute effect differs from its stat config: ${gameId}`);
      } else if (effectStats) {
        // A skill whose program raises basic attributes (Ranger: DEX and ENDURANCE per level).
        metadata.stats = effectStats;
        if (!isNewType && !sameStats(original.stats, effectStats)) throw new Error(`Basic stat change needs review: ${gameId}`);
      } else if (original.stats) {
        if (node.type === "Attribute") throw new Error(`Missing basic stat configuration: ${gameId}`);
        textReport.retainedStats.push({ appId, gameId, type, stats: original.stats, reason: "Effect-program stat contribution remains app-owned" });
      }
      if (!Number.isInteger(metadata.cost) || metadata.cost < 0 || !Number.isInteger(metadata.maxLevel) || metadata.maxLevel < 1) throw new Error(`Invalid cost/levels for ${gameId}`);
      Object.assign(metadata, effectData);
    } catch (error) {
      textReport.nodeErrors.push({ appId, gameId, type, reason: error.message });
      continue;
    }
    const anchor = parsed.rootOf[gameId] ? xy(rootById.get(parsed.rootOf[gameId]).uiPosition) : undefined;
    candidate.nodes[appId] = { gameNodeId: gameId, type, ...(anchor ? { base: true } : {}), position: { kind: "cartesian", ...xy(node.uiPosition) }, ...(anchor ? { baseAnchor: anchor } : {}) };
    if (!isNewType && (original.cost !== metadata.cost || (original.maxLevel ?? 1) !== metadata.maxLevel)) {
      textReport.changes.push({ appId, type, before: { cost: original.cost, maxLevel: original.maxLevel ?? 1 }, after: metadata });
    }
    // Each locale's text, numbered by the default locale's arguments. Values are
    // split into constants and per-level arrays by the default locale; other
    // locales store only the values that format differently.
    const gameText = {}, localeValues = {};
    for (const lang of languages) {
      const gameLocale = GAME_LOCALES[lang];
      const exceptions = [];
      try {
        const field = (name) => gameLocale === data.locale ? interpreted.texts[name]
          : alignText(interpreted.texts[name], interpreted.translations?.[gameLocale]?.[name], gameLocale, exceptions);
        const name = field("name");
        if (name.status !== "resolved-template" || name.arguments?.length) throw new Error(`Unresolved ${gameLocale} name`);
        const description = buildTextTemplate(field("description"), node, interpreted, data, metadata.maxLevel, formats[lang]);
        const perLevelLabel = buildTextTemplate(field("perLevelEffectDescription"), node, interpreted, data, 1, formats[lang], "gamePerLevelValue");
        gameText[lang] = {
          name: name.template,
          description: description.template,
          ...(perLevelLabel ? { perLevelLabel: perLevelLabel.template.join("<br/>") } : {}),
        };
        const values = { gameValues: {}, gameLevelValues: {}, gamePerLevelValues: {} };
        for (const [key, levelValues] of Object.entries(description.values)) {
          const constant = lang === DEFAULT_LOCALE ? levelValues.every((value) => value === levelValues[0]) : key in metadata.gameValues;
          if (constant) values.gameValues[key] = levelValues[0];
          else values.gameLevelValues[key] = levelValues;
        }
        for (const [key, levelValues] of Object.entries(perLevelLabel?.values ?? {})) values.gamePerLevelValues[key] = levelValues[0];
        if (lang === DEFAULT_LOCALE) Object.assign(metadata, values);
        else {
          const differing = Object.fromEntries(Object.entries(values).map(([group, entries]) => [group,
            Object.fromEntries(Object.entries(entries).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(metadata[group][key])))])
            .filter(([, entries]) => Object.keys(entries).length));
          if (Object.keys(differing).length) localeValues[lang] = differing;
        }
        for (const exception of exceptions) textReport.argumentExceptions.push({ appId, gameId, type, ...exception });
      } catch (error) {
        textReport.unresolvedText.push({ appId, gameId, type, locale: lang, reason: error.message });
        // Without default-locale game text a type shows authored text everywhere.
        if (lang === DEFAULT_LOCALE) break;
      }
    }
    for (const group of ["gameValues", "gameLevelValues", "gamePerLevelValues"]) {
      if (metadata[group] && !Object.keys(metadata[group]).length) delete metadata[group];
    }
    if (Object.keys(gameText).length) metadata.gameTextLocales = Object.keys(gameText);
    if (Object.keys(localeValues).length) metadata.gameLocaleValues = localeValues;
    for (const [lang, text] of Object.entries(gameText)) {
      if (candidate.text[lang][type] && JSON.stringify(candidate.text[lang][type]) !== JSON.stringify(text)) {
        if (!conflicted.has(type)) textReport.typeConflicts.push({ appId, gameId, type, reason: "Nodes sharing this type now have different text; retype one of them" });
        conflicted.add(type);
      } else candidate.text[lang][type] = text;
    }
    if (candidate.types[type] && JSON.stringify(candidate.types[type]) !== JSON.stringify(metadata)) {
      if (!conflicted.has(type)) textReport.typeConflicts.push({ appId, gameId, type, reason: "Nodes sharing this type now have different costs/levels/stats; retype one of them" });
      conflicted.add(type);
    }
    candidate.types[type] ??= metadata;
  }
  const appId = (gameId) => nextMapping.nodes[gameId]?.appId;
  candidate.nodes = sortedObject(candidate.nodes);
  candidate.edges = canonicalEdges(Object.entries(parsed.neighbors).flatMap(([a, list]) => [...list]
    .filter((b) => candidate.nodes[appId(a)] && candidate.nodes[appId(b)]).map((b) => [appId(a), appId(b)])));
  candidate.retired = sortedObject(Object.fromEntries(Object.entries(nextMapping.retired).map(([id, entry]) => [id, { type: entry.type, name: entry.name }])));
  candidate.types = sortedObject(candidate.types, (a, b) => a.localeCompare(b));
  for (const lang of languages) candidate.text[lang] = sortedObject(candidate.text[lang], (a, b) => a.localeCompare(b));
  candidate.treeVersion = { contentHash: candidateContentHash(candidate) };
  return { candidate, textReport };
}

// Full preview: plan, build, and list everything that prevents --apply.
// `inputs` maps Input argument IDs to game action-label keys (skill-data-inputs.json).
export function runImport({ data, mapping, previous, presentation, locales, inputs = {}, changes }) {
  const plan = planImport({ data, mapping, previous, presentation, locales, changes });
  if (data.locale !== GAME_LOCALES[DEFAULT_LOCALE]) throw new Error(`Expected ${GAME_LOCALES[DEFAULT_LOCALE]} as the export's primary locale`);
  const languages = [DEFAULT_LOCALE, ...Object.keys(locales).filter((lang) => lang !== DEFAULT_LOCALE && GAME_LOCALES[lang])];
  const formats = Object.fromEntries(languages.map((lang) => [lang, localeFormat(data, GAME_LOCALES[lang], inputs)]));
  const { candidate, textReport } = buildCandidate(data, plan.parsed, plan.nextMapping, previous, presentation, formats);
  candidate.treeVersion = { contentHash: nextContentHash(candidate, previous, locales[DEFAULT_LOCALE] ?? {}) };
  // Which game action each Input label shows, for review.
  const actionNames = Object.fromEntries((data.raw.inputActions ?? []).map((action) => [action.id, action.name]));
  plan.report.inputLabels = Object.entries(inputs).map(([id, key]) => ({ id, action: actionNames[id] ?? null, labelKey: key,
    labels: Object.fromEntries(languages.map((lang) => [lang, formats[lang].inputLabels[id] ?? null])) }));
  const blockers = [...plan.blockers];
  if (data.schemaVersion !== EFFECTS_SCHEMA && Object.values(previous.types).some((type) => type.effectStatus)) {
    blockers.push(`Schema ${data.schemaVersion} exports carry no skill effects; export with schema ${EFFECTS_SCHEMA} to keep them`);
  }
  if (textReport.unresolvedText.length) blockers.push("Unresolved text prevents applying this import; see report.json");
  if (textReport.typeConflicts.length) blockers.push("Shared types diverged; add retype decisions (see typeConflicts)");
  for (const error of textReport.nodeErrors) blockers.push(`${error.reason} (app ${error.appId})`);
  const report = { ...plan.report, decisions: changes ?? null, ...textReport, warnings: plan.warnings, blockers };
  return { report, proposal: plan.proposal, candidate, nextMapping: plan.nextMapping, blockers };
}

// Runtime JSON and the locale files written by --apply. `locales` maps app
// locales to their nodes.json; each gets a `game` section where the candidate
// has its text. Authored translations outside `game` stay intact as fallbacks.
export function applyImport(candidate, locales) {
  const { text, ...runtime } = structuredClone(candidate);
  const nextLocales = structuredClone(locales);
  for (const [type, metadata] of Object.entries(runtime.types)) {
    const fallback = text[DEFAULT_LOCALE]?.[type];
    if (fallback) {
      metadata.name = fallback.name;
      metadata.description = fallback.description;
    }
    for (const [lang, nodes] of Object.entries(nextLocales)) {
      nodes[type] ??= {};
      delete nodes[type].game;
      if (text[lang]?.[type]) nodes[type].game = text[lang][type];
    }
  }
  const { schemaVersion, provenance, transform, nodes, edges, retired, types, treeVersion } = runtime;
  return { runtime: { schemaVersion, provenance, transform, nodes, edges, retired, types, treeVersion }, locales: nextLocales };
}

export function summarize(report) {
  const lines = [`# Skill data import preview`, ``, `- Game build: ${report.gameBuild} (previous: ${report.previousGameBuild ?? "none"})`,
    `- Nodes: ${report.counts.exportNodes} in export, ${report.counts.kept} kept, ${report.counts.added} added, ${report.counts.removed} removed`, ``];
  const section = (title, items, format) => { if (items?.length) lines.push(`## ${title}`, ``, ...items.map((item) => `- ${format(item)}`), ``); };
  section("Blockers (apply refused)", report.blockers, (item) => item);
  section("Added game nodes", report.added, (item) => `${item.gameId} ${item.name}${item.base ? " (base)" : ""}, neighbors ${item.neighbors.join(", ") || "none"}`);
  section("Removed game nodes", report.removed, (item) => `${item.gameId} app ${item.appId} ${item.type} (${item.name})`);
  section("Possible re-IDs (same name)", report.possibleReIds, (item) => `${item.gameId} ${item.name} may be ${item.previousGameId} (app ${item.appId})`);
  section("Returning retired nodes", report.returning, (item) => `${item.gameId} restores app ${item.appId}`);
  section("Renamed (same game ID)", report.renamed, (item) => `${item.gameId} app ${item.appId} ${item.type}: "${item.before}" -> "${item.after}"`);
  section("Edges added", report.graph.added, (edge) => edge.join(" - "));
  section("Edges removed", report.graph.removed, (edge) => edge.join(" - "));
  section("Base links added", report.graph.baseAdded, (id) => id);
  section("Base links removed", report.graph.baseRemoved, (id) => id);
  section("Cost / max level changes", report.changes, (item) => `${item.appId} ${item.type}: ${JSON.stringify(item.before)} -> ${JSON.stringify({ cost: item.after.cost, maxLevel: item.after.maxLevel })}`);
  section("Shared type conflicts", report.typeConflicts, (item) => `${item.appId} ${item.type}: ${item.reason}`);
  section("Unresolved text", report.unresolvedText, (item) => `${item.appId} ${item.type} (${item.locale}): ${item.reason}`);
  section("Checked argument exceptions (translation uses default-locale arguments)", report.argumentExceptions,
    (item) => `${item.appId} ${item.type} ${item.locale} tag ${item.tagId}: game ${item.translated}, used ${item.primary}`);
  section("Input action labels", report.inputLabels,
    (item) => `${item.id} ${item.action ?? "unknown action"} -> ${item.labelKey}: ${Object.entries(item.labels).map(([lang, label]) => `${lang} ${label ?? "MISSING"}`).join(", ")}`);
  section("Warnings", report.warnings, (item) => item);
  return lines.join("\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const input = process.argv[2];
  if (!input) throw new Error("Usage: node scripts/skill-data.mjs <skill-data.json> [--changes=path] [--apply]");
  const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
  const options = process.argv.slice(3);
  const option = (name) => options.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const output = path.join(root, ".local/skill-data");
  const paths = {
    locale: (lang) => path.join(root, CORE_PATHS.locales, lang, "nodes.json"),
    mapping: path.join(root, "scripts/skill-data-mapping.json"),
    runtime: path.join(root, CORE_PATHS.runtime),
    changes: option("changes") ?? path.join(output, "changes.json"),
  };
  const data = readJson(input);
  // Every app locale; a new one starts without a nodes.json and gets the game's text.
  const locales = Object.fromEntries(APP_LOCALES.map(({ code }) => [code,
    fs.existsSync(paths.locale(code)) ? readJson(paths.locale(code)) : {}]));
  const locale = locales[DEFAULT_LOCALE];
  const presentation = loadAuthoredPresentation();
  const previous = readJson(paths.runtime);
  const inputs = readJson(option("inputs") ?? path.join(root, "scripts/skill-data-inputs.json"));
  fs.mkdirSync(output, { recursive: true });

  if (options.includes("--initialize-mapping")) {
    if (fs.existsSync(paths.mapping)) throw new Error("Mapping already exists; refusing to replace checked identities");
    const { mapping, unresolved } = initialMapping(data, previousAppTree(previous, presentation), locale);
    if (unresolved.length) throw new Error(`Unresolved identities: ${JSON.stringify(unresolved)}`);
    fs.writeFileSync(paths.mapping, JSON.stringify(mapping, null, 2) + "\n");
  }
  if (!fs.existsSync(paths.mapping)) throw new Error("Initialize and review the identity mapping first");
  const changes = fs.existsSync(paths.changes) ? readJson(paths.changes) : undefined;
  const result = runImport({ data, mapping: readJson(paths.mapping), previous, presentation, locales, inputs, changes });
  fs.writeFileSync(path.join(output, "report.json"), JSON.stringify(result.report, null, 2) + "\n");
  fs.writeFileSync(path.join(output, "candidate.json"), JSON.stringify(result.candidate, null, 2) + "\n");
  fs.writeFileSync(path.join(output, "changes.proposed.json"), JSON.stringify(result.proposal, null, 2) + "\n");
  fs.writeFileSync(path.join(output, "summary.md"), summarize(result.report) + "\n");
  console.log(summarize(result.report));
  console.log(`\nWrote ${output}${changes ? ` (decisions from ${paths.changes})` : ""}`);

  if (options.includes("--apply")) {
    if (result.blockers.length) {
      console.error("\nApply refused; resolve the blockers above.");
      process.exit(1);
    }
    const applied = applyImport(result.candidate, locales);
    fs.writeFileSync(paths.runtime, JSON.stringify(applied.runtime, null, 2) + "\n");
    for (const [lang, nodes] of Object.entries(applied.locales)) {
      fs.mkdirSync(path.dirname(paths.locale(lang)), { recursive: true });
      fs.writeFileSync(paths.locale(lang), JSON.stringify(nodes, null, 2) + "\n");
    }
    fs.writeFileSync(paths.mapping, JSON.stringify(result.nextMapping, null, 2) + "\n");
    // Approvals are single-use: keep a record, but never re-apply them.
    if (changes) fs.renameSync(paths.changes, path.join(path.dirname(paths.changes), "changes.applied.json"));
    console.log(`Applied: gameSkillData.json, ${Object.keys(applied.locales).map((lang) => `${lang}/nodes.json`).join(", ")} and skill-data-mapping.json updated.`);
  }
}
