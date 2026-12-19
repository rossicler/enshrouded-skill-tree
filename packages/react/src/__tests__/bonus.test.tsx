// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { bonusLevelsOf, type SkillBonus } from "../bonus";
import { SkillTooltipCard } from "../SkillTooltip";
import { SkillTreeProvider } from "../SkillTreeProvider";

// A base node with several levels (as in the browser tests).
const MULTI_BASE = "2";

afterEach(cleanup);

const card = (bonus: SkillBonus | undefined, locale = "en") =>
  render(
    <SkillTreeProvider locale={locale}>
      <SkillTooltipCard
        nodeId={MULTI_BASE}
        state="selected"
        level={1}
        bonus={bonus}
        flash={false}
        locale={locale}
        assetBaseUrl="/skill-tree"
        readOnly
        onAction={() => {}}
      />
    </SkillTreeProvider>
  );

describe("bonus levels", () => {
  it("reads whole positive levels and nothing else", () => {
    expect(bonusLevelsOf(2)).toBe(2);
    expect(bonusLevelsOf(2.7)).toBe(2);
    expect(bonusLevelsOf(0)).toBe(0);
    expect(bonusLevelsOf(-1)).toBe(0);
    expect(bonusLevelsOf(Number.NaN)).toBe(0);
    expect(bonusLevelsOf(Number.POSITIVE_INFINITY)).toBe(0);
    expect(bonusLevelsOf(undefined)).toBe(0);
  });

  it("the tooltip lists the bonus and its sources", () => {
    const { container } = card({
      levels: 3,
      sources: [
        { name: "Sky Specter Helmet", levels: 2 },
        { name: "Ring of Focus", levels: 1 },
        { name: "Empty slot", levels: 0 },
      ],
    });
    const bonus = container.querySelector("[data-skill-bonus]")!;
    expect(bonus.getAttribute("data-skill-bonus")).toBe("3");
    expect(bonus.firstChild!.textContent).toBe("Bonus levels: +3");
    const sources = Array.from(bonus.querySelectorAll("[data-skill-bonus-source]"), (el) => el.textContent);
    expect(sources).toEqual(["Sky Specter Helmet +2", "Ring of Focus +1"]);
  });

  it("the tooltip shows the bonus without sources, in the provider's language", () => {
    const { container } = card({ levels: 2 }, "de");
    const bonus = container.querySelector("[data-skill-bonus]")!;
    expect(bonus.textContent).toBe("Bonusstufen: +2");
    expect(bonus.querySelector("[data-skill-bonus-source]")).toBeNull();
  });

  it("source names are plain text, never HTML", () => {
    const name = '<img src="x" onerror="alert(1)"><b>Helmet</b>';
    const { container } = card({ levels: 1, sources: [{ name, levels: 1 }] });
    const source = container.querySelector("[data-skill-bonus-source]")!;
    expect(source.querySelector("img, b")).toBeNull();
    expect(source.textContent).toBe(`${name} +1`);
  });

  it("the tooltip has no bonus line without a bonus", () => {
    expect(card(undefined).container.querySelector("[data-skill-bonus]")).toBeNull();
    expect(card({ levels: 0, sources: [{ name: "Helmet", levels: 1 }] }).container.querySelector("[data-skill-bonus]")).toBeNull();
  });
});
