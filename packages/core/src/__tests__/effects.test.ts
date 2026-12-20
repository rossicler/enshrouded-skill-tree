import { describe, expect, it } from "vitest";
import SkillNodes from "../constants/Nodes";
import {
  getAlwaysOnEffectTotals,
  getSkillEffectInfo,
  getSkillEffects,
  getUntypedSkillEffects,
} from "../effects";
import { getStatsFromSkills } from "../utils/stats";

const nodeOfType = (type: string) =>
  Object.keys(SkillNodes.nodes).find((id) => SkillNodes.nodes[id].type === type)!;
const nodesOfType = (type: string) =>
  Object.keys(SkillNodes.nodes).filter((id) => SkillNodes.nodes[id].type === type);

describe("getSkillEffects", () => {
  it("returns nothing for an empty selection", () => {
    expect(getSkillEffects({})).toEqual([]);
    expect(getSkillEffects({}, 11)).toEqual([]);
    expect(getAlwaysOnEffectTotals([])).toEqual({ totals: {}, unresolved: [] });
    expect(getUntypedSkillEffects({})).toEqual([]);
  });

  it("gives Veteran's melee crit chance by purchased level", () => {
    const veteran = nodeOfType("VETERAN");
    const at = (level: number) => getSkillEffects({ [veteran]: level });
    expect(at(1)).toEqual([
      {
        nodeId: veteran,
        type: "VETERAN",
        level: 1,
        attribute: { name: "CritChance_Adder_Melee", guid: "1b61182f-9392-4e20-be07-91ee1914158e" },
        operation: "Add",
        change: "lasting",
        condition: "always",
        conditions: [],
        target: "character",
        format: "Percentage",
        value: 0.02,
      },
    ]);
    expect(at(2)[0].value).toBe(0.04);
    expect(at(3)[0].value).toBe(0.06);
    // Levels above the max are clamped; level 0 means not selected.
    expect(at(9)[0]).toMatchObject({ level: 3, value: 0.06 });
    expect(at(0)).toEqual([]);
  });

  it("types Ranger's attributes and stamina recharge", () => {
    const ranger = nodeOfType("RANGER");
    for (const level of [1, 2, 3]) {
      const { totals, unresolved } = getAlwaysOnEffectTotals(getSkillEffects({ [ranger]: level }));
      expect(totals).toEqual({ Dexterity_Base: level, Endurance_Base: level, Stamina_Recharge: 5 * level });
      expect(unresolved).toEqual([]);
    }
  });

  it("agrees with the basic stats the site shows for Ranger and attribute nodes", () => {
    const ranger = nodeOfType("RANGER");
    expect(SkillNodes.types.RANGER.stats).toEqual({ DEX: 1, ENDURANCE: 1 });
    expect(getStatsFromSkills({ [ranger]: 2 })).toEqual({ DEX: 2, ENDURANCE: 2 });
    const [cons, str] = [nodeOfType("ATTR_CONS"), nodeOfType("ATTR_STR")];
    expect(getAlwaysOnEffectTotals(getSkillEffects({ [cons]: 1, [str]: 1, [ranger]: 1 })).totals).toMatchObject({
      Constitution_Base: 1,
      Strength_Base: 1,
      Dexterity_Base: 1,
    });
  });

  it("marks one-time effects behind conditions (Blessed Arrows) and leaves them out of the totals", () => {
    const blessed = nodeOfType("BLESSED_ARROWS");
    const [effect] = getSkillEffects({ [blessed]: 2 });
    expect(effect).toMatchObject({
      attribute: { name: "Mana" },
      operation: "Add",
      change: "instant",
      condition: "conditional",
      value: 16,
    });
    expect(effect.conditions.map((gate) => gate.node)).toEqual([
      "ForEachHitEvent",
      "HasWeaponCategoryType",
      "IsSameEntity",
      "RandomBranchNode",
    ]);
    expect(effect.conditions[1].settings).toEqual({ allowedCategories: ["RangedBow"] });
    expect(getAlwaysOnEffectTotals([effect])).toEqual({ totals: {}, unresolved: [] });
  });

  it("returns attribute-scaled effects (Life Essences) for the host to resolve", () => {
    const life = nodeOfType("LIFE_ESSENCES");
    const effects = getSkillEffects({ [life]: 2 });
    expect(effects).toEqual([
      expect.objectContaining({
        attribute: { name: "Health_Max_Adder", guid: expect.any(String) },
        change: "lasting",
        condition: "always",
        value: 0,
        scaling: { attribute: { name: "Intelligence", guid: expect.any(String) }, factor: 6 },
      }),
    ]);
    // Without the attribute the effect stays unresolved; with it, value + factor × attribute.
    expect(getAlwaysOnEffectTotals(effects)).toEqual({ totals: {}, unresolved: effects });
    expect(getAlwaysOnEffectTotals(effects, { Intelligence: 10 })).toEqual({
      totals: { Health_Max_Adder: 60 },
      unresolved: [],
    });
    for (const [type, attribute] of [["ATHLETE", "Strength"], ["VEILED_VIGOR", "Dexterity"]]) {
      expect(getSkillEffects({ [nodeOfType(type)]: 3 })[0].scaling).toMatchObject({ attribute: { name: attribute }, factor: 9 });
    }
  });

  it("returns runtime-only values as null with their inputs", () => {
    const absorb = nodeOfType("ABSORB");
    const [effect] = getSkillEffects({ [absorb]: 1 });
    expect(effect).toMatchObject({ operation: "Sub", value: null, inputs: [{ runtime: "ForEachHitEvent.healthChange" }] });
    expect(effect.scaling).toBeUndefined();
  });

  it("subtracts Sub effects in the totals", () => {
    const effects = Object.keys(SkillNodes.types)
      .filter((type) => SkillNodes.types[type].effects?.some((effect) => effect.operation === "Sub" && !effect.conditions && effect.levels))
      .map((type) => getSkillEffects({ [nodeOfType(type)]: 1 })).flat()
      .filter((effect) => effect.operation === "Sub" && effect.condition === "always");
    expect(effects.length).toBeGreaterThan(0);
    const { totals } = getAlwaysOnEffectTotals(effects);
    for (const effect of effects) expect(totals[effect.attribute.name]).toBeLessThan(0);
  });

  it("sums the same attribute over several nodes, in node ID order", () => {
    const strength = nodesOfType("ATTR_STR").slice(0, 3);
    const effects = getSkillEffects(Object.fromEntries([...strength].reverse().map((id) => [id, 1])));
    expect(effects.map((effect) => effect.nodeId)).toEqual(
      [...strength].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    );
    expect(getAlwaysOnEffectTotals(effects).totals).toEqual({ Strength_Base: 3 });
  });

  it("does not read the Flame level and skips unknown or retired IDs", () => {
    const veteran = nodeOfType("VETERAN");
    expect(getSkillEffects({ [veteran]: 1 }, 1)).toEqual(getSkillEffects({ [veteran]: 1 }, 11));
    expect(getSkillEffects({ "99999": 1, [veteran]: 1 })).toHaveLength(1);
  });
});

describe("untyped effects", () => {
  it("lists skills whose effects are game code", () => {
    const miner = nodeOfType("MINER");
    expect(getSkillEffectInfo("MINER")).toEqual({ status: "untyped", effects: [], untyped: [{ kind: "no-program" }] });
    expect(getSkillEffects({ [miner]: 1 })).toEqual([]);
    expect(getUntypedSkillEffects({ [miner]: 1 })).toEqual([
      { nodeId: miner, type: "MINER", status: "untyped", untyped: [{ kind: "no-program" }] },
    ]);
  });

  it("lists partly typed skills and leaves fully typed ones out", () => {
    const battleHeal = nodeOfType("BATTLE_HEAL");
    const veteran = nodeOfType("VETERAN");
    expect(getUntypedSkillEffects({ [battleHeal]: 1, [veteran]: 1 })).toEqual([
      { nodeId: battleHeal, type: "BATTLE_HEAL", status: "partial", untyped: [{ kind: "action", action: "SpawnEntity" }] },
    ]);
    expect(getSkillEffectInfo("VETERAN").status).toBe("typed");
  });

  it("has effect data for every type in the tree", () => {
    for (const metadata of Object.values(SkillNodes.types)) {
      expect(["typed", "partial", "untyped"]).toContain(metadata.effectStatus);
      if (metadata.effectStatus !== "untyped") expect(metadata.effects?.length).toBeGreaterThan(0);
      for (const effect of metadata.effects ?? []) {
        for (const levels of [effect.levels, effect.scaling?.levels]) {
          if (levels) expect(levels).toHaveLength(metadata.maxLevel ?? 1);
        }
        // Rounded from float32: no 0.019999999552965164.
        for (const value of [...(effect.levels ?? []), ...(effect.scaling?.levels ?? [])]) {
          expect(String(value).length).toBeLessThan(10);
        }
      }
    }
  });
});
