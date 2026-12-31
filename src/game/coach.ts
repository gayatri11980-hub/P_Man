import { COLS, ROWS, isWall } from "./maze";
import type { Strings } from "./i18n";

export interface BoardSnapshot {
  board: string;
  frightened: boolean;
  player: [number, number];
  ghosts: [number, number][];
  eatenKeys: Set<string>;
}

interface SearchResult {
  firstStep: [number, number];
  distance: number;
  target: [number, number];
}

const STEP_DIRS: [number, number][] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

function dirLabel(dir: [number, number], s: Strings): string {
  if (dir[0] === 1) return s.dirRight;
  if (dir[0] === -1) return s.dirLeft;
  if (dir[1] === -1) return s.dirUp;
  return s.dirDown;
}

function bfsFind(
  start: [number, number],
  predicate: (x: number, y: number) => boolean,
): SearchResult | null {
  const visited = new Set<string>([`${start[0]},${start[1]}`]);
  const queue: { x: number; y: number; dist: number; first: [number, number] | null }[] = [
    { x: start[0], y: start[1], dist: 0, first: null },
  ];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.dist > 0 && predicate(cur.x, cur.y)) {
      return {
        firstStep: cur.first ?? [0, 0],
        distance: cur.dist,
        target: [cur.x, cur.y],
      };
    }
    for (const d of STEP_DIRS) {
      const ny = cur.y + d[1];
      if (ny < 0 || ny >= ROWS) continue;
      const nx = (cur.x + d[0] + COLS) % COLS;
      if (isWall(nx, ny)) continue;
      const key = `${nx},${ny}`;
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push({
        x: nx,
        y: ny,
        dist: cur.dist + 1,
        first: cur.first ?? d,
      });
    }
  }
  return null;
}

/**
 * 100% client-side, instant BFS maze coach.
 * Requires zero external network calls (works offline & under Playables CSP).
 */
export function computeMazeTip(
  snapshot: BoardSnapshot,
  question: string,
  strings: Strings,
): string {
  const grid = snapshot.board.split("\n");
  const { player, ghosts, frightened, eatenKeys } = snapshot;
  const qLower = question.toLowerCase();
  const wantsOrb = /orb|power|ball|glow|能量|ऑर्ब|オーブ|오브|orbe|kugel/.test(qLower);

  const ghostSet = new Set(ghosts.map(([gx, gy]) => `${gx},${gy}`));

  const nearestGhost = bfsFind(player, (x, y) => ghostSet.has(`${x},${y}`));
  const nearestOrb = bfsFind(
    player,
    (x, y) => grid[y]?.[x] === "o" && !eatenKeys.has(`${x},${y}`),
  );
  const nearestPellet = bfsFind(
    player,
    (x, y) => grid[y]?.[x] === "." && !eatenKeys.has(`${x},${y}`),
  );

  const parts: string[] = [];

  if (frightened && nearestGhost) {
    parts.push(
      `${strings.coachChaseGhost.replace("{dir}", dirLabel(nearestGhost.firstStep, strings))} (${nearestGhost.distance} ${strings.stepsAway}).`,
    );
  } else {
    if (nearestGhost && nearestGhost.distance <= 6) {
      parts.push(
        `${strings.coachDanger.replace("{avoid}", dirLabel(nearestGhost.firstStep, strings))} (${nearestGhost.distance} ${strings.stepsAway}).`,
      );
    }

    if ((wantsOrb || (nearestGhost && nearestGhost.distance <= 6)) && nearestOrb) {
      parts.push(
        `${strings.coachGrabOrb.replace("{dir}", dirLabel(nearestOrb.firstStep, strings))} (${nearestOrb.distance} ${strings.stepsAway}).`,
      );
    } else if (nearestPellet) {
      parts.push(
        `${strings.coachNearestPellet.replace("{dir}", dirLabel(nearestPellet.firstStep, strings))} (${nearestPellet.distance} ${strings.stepsAway}).`,
      );
    } else if (nearestOrb) {
      parts.push(
        `${strings.coachGrabOrb.replace("{dir}", dirLabel(nearestOrb.firstStep, strings))} (${nearestOrb.distance} ${strings.stepsAway}).`,
      );
    }
  }

  if (parts.length === 0) {
    return `${strings.coachClear}.`;
  }
  return parts.join(" ");
}
