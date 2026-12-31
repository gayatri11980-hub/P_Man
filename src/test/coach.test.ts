import { describe, expect, it } from "vitest";
import { computeMazeTip } from "../game/coach";
import { getStrings } from "../game/i18n";
import { MAZE } from "../game/maze";

describe("Client-side Maze Coach", () => {
  it("recommends moving toward an orb or pellet when ghosts are far", () => {
    const tip = computeMazeTip(
      {
        board: MAZE.join("\n"),
        frightened: false,
        player: [9, 15],
        ghosts: [[9, 7]],
        eatenKeys: new Set(),
      },
      "",
      getStrings("en"),
    );
    expect(tip.length).toBeGreaterThan(10);
    expect(tip).toMatch(/steps away/i);
  });

  it("encourages chasing a frightened ghost during Power Surge", () => {
    const tip = computeMazeTip(
      {
        board: MAZE.join("\n"),
        frightened: true,
        player: [9, 15],
        ghosts: [[11, 15]],
        eatenKeys: new Set(),
      },
      "",
      getStrings("en"),
    );
    expect(tip).toMatch(/Power Surge/i);
    expect(tip).toMatch(/right/i);
  });
});
