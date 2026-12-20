import SkillNodes, { SkillNodesType } from "./constants/Nodes";
import type { SkillSelection } from "./selection";

// Typed skill effects, imported from the game's skill programs
// (gameSkillData.json, per node type; see docs/game-metadata-migration.md).

// A game attribute, as the game export names it (the same keys as its item
// data). `name` is readable (CritChance_Adder_Melee); `guid` is the stable ID.
export type SkillAttribute = { name: string; guid: string };

// Set replaces the value (only weapon Durability, on a hit).
export type SkillEffectOperation = "Add" | "Sub" | "Mul" | "Div" | "Set";

// lasting: holds while the skill is learned. instant: a one-time change each
// time its conditions are met (Mana on a hit, Health on a kill).
export type SkillEffectChange = "lasting" | "instant";

// A program input, compact: a config (with per-level `levels` when the skill
// provides them, else its `default`), a `constant`, a character `attribute`
// read at that moment, or a `runtime` field of an event ("ForEachHitEvent.healthChange").
// `via` names the program nodes that combine it with other inputs.
export type SkillEffectInput = {
  config?: number;
  levels?: number[];
  default?: unknown;
  constant?: unknown;
  attribute?: string;
  runtime?: string;
  via?: string[];
};

// One step of the program path an effect sits behind, in order: an event
// (ForEachHitEvent, ForEachParryEvent), a filter (HasWeaponCategoryType with
// its allowedCategories, HasFaction, IsLess) or a chance (RandomBranchNode, its
// config input holding the chance per level, or default 1 for always).
export type SkillEffectGate = {
  node: string;
  settings?: Record<string, unknown>;
  inputs?: SkillEffectInput[];
};

// How the data stores an effect, per node type. Values are per purchased level
// (index 0 is level 1). `scaling` multiplies a character attribute.
export type SkillEffectData = {
  attribute: SkillAttribute;
  operation: SkillEffectOperation;
  change: SkillEffectChange;
  // "character" (the player) or the event entity it changes ("ForEachHitEvent.weaponEntity").
  target: string;
  format?: "Normal" | "Percentage" | "Duration";
  levels?: number[];
  scaling?: { attribute: SkillAttribute; levels: number[] };
  // Present for a value computed from runtime inputs (no `levels` or `scaling`).
  inputs?: SkillEffectInput[];
  // Present for a conditional effect.
  conditions?: SkillEffectGate[];
};

// typed: everything the skill does is an attribute effect. partial: some of it
// is (the rest is listed in `untyped`). untyped: none of it is.
export type SkillEffectStatus = "typed" | "partial" | "untyped";

// What the export could not type: no-program (game code; text only),
// active-skill (unlocks an ability), action (a buff, spawn or other program
// action, named in `action`), no-attribute-change (damage or buffs only),
// unread-config (a text value the program does not read; game code may).
export type UntypedSkillEffect = {
  kind: "no-program" | "active-skill" | "action" | "no-attribute-change" | "unread-config" | (string & {});
  action?: string;
  configIds?: number[];
};

// An effect of one selected skill at its purchased level.
export type SkillEffect = {
  nodeId: string;
  type: string;
  level: number;
  attribute: SkillAttribute;
  operation: SkillEffectOperation;
  change: SkillEffectChange;
  condition: "always" | "conditional";
  // The gates of a conditional effect; empty when always.
  conditions: SkillEffectGate[];
  target: string;
  format?: SkillEffectData["format"];
  // The value at this level: the full value of a fixed effect, the part that
  // does not scale (usually 0) of a scaled one, null when only known at runtime.
  value: number | null;
  // value + factor × the character's `attribute` (Life Essences: 3 × Intelligence
  // per level). The host resolves the attribute; core does not guess it.
  scaling?: { attribute: SkillAttribute; factor: number };
  // The program inputs of a value known only at runtime.
  inputs?: SkillEffectInput[];
};

const compareIds = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/**
 * The attribute effects of a selection ({ nodeId: purchased level }), in node ID
 * order. Levels are clamped to 1..maxLevel; unknown, retired and level-0 IDs
 * are skipped. `flameLevel` is accepted for a stable signature: no skill
 * program reads the Flame level today (the Flame-scaled skills, such as Thick
 * Skin, are game code; their points come from `getTotalStats`).
 */
export const getSkillEffects = (
  selection: SkillSelection,
  flameLevel = 1,
  tree: SkillNodesType = SkillNodes
): SkillEffect[] => {
  void flameLevel;
  const effects: SkillEffect[] = [];
  for (const nodeId of Object.keys(selection).sort(compareIds)) {
    const node = tree.nodes[nodeId];
    const metadata = node ? tree.types[node.type] : undefined;
    const purchased = Math.floor(Number(selection[nodeId]));
    if (!node || !metadata?.effects || !(purchased >= 1)) continue;
    const level = Math.min(purchased, metadata.maxLevel ?? 1);
    const at = (levels: number[]) => levels[Math.min(level, levels.length) - 1];
    for (const effect of metadata.effects) {
      effects.push({
        nodeId,
        type: node.type,
        level,
        attribute: effect.attribute,
        operation: effect.operation,
        change: effect.change,
        condition: effect.conditions ? "conditional" : "always",
        conditions: effect.conditions ?? [],
        target: effect.target,
        ...(effect.format ? { format: effect.format } : {}),
        value: effect.levels ? at(effect.levels) : effect.scaling ? 0 : null,
        ...(effect.scaling ? { scaling: { attribute: effect.scaling.attribute, factor: at(effect.scaling.levels) } } : {}),
        ...(effect.inputs ? { inputs: effect.inputs } : {}),
      });
    }
  }
  return effects;
};

export type SkillEffectTotals = {
  // Attribute name -> summed value.
  totals: Record<string, number>;
  // Always-on effects left out of `totals`: a scaled one whose attribute was
  // not given, or one that is not a plain addition.
  unresolved: SkillEffect[];
};

// Sums float noise away (0.02 + 0.04) without hiding real precision.
const clean = (value: number) => Number(value.toPrecision(12));

/**
 * Totals per attribute of the always-on effects: lasting, unconditional, on the
 * character, Add (+) or Sub (−). Pass `attributes` (attribute name -> the
 * character's value, e.g. { Intelligence: 40 }) to include the scaled ones.
 */
export const getAlwaysOnEffectTotals = (
  effects: SkillEffect[],
  attributes: Record<string, number> = {}
): SkillEffectTotals => {
  const totals: Record<string, number> = {};
  const unresolved: SkillEffect[] = [];
  for (const effect of effects) {
    if (effect.change !== "lasting" || effect.condition !== "always" || effect.target !== "character") continue;
    const scaled = effect.scaling ? attributes[effect.scaling.attribute.name] : 0;
    if (effect.value === null || (effect.operation !== "Add" && effect.operation !== "Sub") || !Number.isFinite(scaled)) {
      unresolved.push(effect);
      continue;
    }
    const value = effect.value + (effect.scaling ? effect.scaling.factor * scaled : 0);
    const name = effect.attribute.name;
    totals[name] = clean((totals[name] ?? 0) + (effect.operation === "Sub" ? -value : value));
  }
  return { totals, unresolved };
};

export type SkillEffectInfo = {
  // Undefined for a type the import has no effect data for.
  status?: SkillEffectStatus;
  effects: SkillEffectData[];
  untyped: UntypedSkillEffect[];
};

// A node type's effect data: what is typed and what is not.
export const getSkillEffectInfo = (typeId: string, tree: SkillNodesType = SkillNodes): SkillEffectInfo => {
  const metadata = tree.types[typeId];
  return { status: metadata?.effectStatus, effects: metadata?.effects ?? [], untyped: metadata?.untyped ?? [] };
};

/**
 * The selected skills that do something not typed as an attribute effect
 * (status "partial" or "untyped"), in node ID order, so a host can say which
 * skills its totals leave out.
 */
export const getUntypedSkillEffects = (
  selection: SkillSelection,
  tree: SkillNodesType = SkillNodes
): Array<{ nodeId: string; type: string; status: SkillEffectStatus; untyped: UntypedSkillEffect[] }> =>
  Object.keys(selection)
    .sort(compareIds)
    .flatMap((nodeId) => {
      const node = tree.nodes[nodeId];
      const metadata = node ? tree.types[node.type] : undefined;
      if (!node || !(Number(selection[nodeId]) >= 1) || !metadata?.effectStatus || metadata.effectStatus === "typed") return [];
      return [{ nodeId, type: node.type, status: metadata.effectStatus, untyped: metadata.untyped ?? [] }];
    });
