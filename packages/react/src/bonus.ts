// Extra skill levels the host grants from outside the build, such as gear.
// They are display only: selection, points, unlock and refund rules and
// build codes ignore them.

export type SkillBonusSource = { name: string; levels: number };

export type SkillBonus = {
  // Total extra levels shown on the node, "+N".
  levels: number;
  // Where they come from, listed in the tooltip as plain text.
  sources?: readonly SkillBonusSource[];
};

// Node ID -> its bonus.
export type SkillBonuses = Readonly<Record<string, SkillBonus>>;

// A whole number of levels, 0 for anything else (missing, negative, NaN).
export const bonusLevelsOf = (levels: number | undefined): number =>
  typeof levels === "number" && Number.isFinite(levels) && levels > 0 ? Math.floor(levels) : 0;

// The bonus "+N" on nodes: green, like the game's stat boosts, readable at
// the default zoom over the dark backdrop.
export const BONUS_COLOR = "#8fdc5a";
// A lighter green for the tooltip, whose background may be green or gold.
export const BONUS_TOOLTIP_COLOR = "#c8f5a5";
