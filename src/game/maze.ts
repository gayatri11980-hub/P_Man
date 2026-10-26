// # wall, . pellet, o power pellet, space empty, P player, G ghost spawn
export const MAZE = [
  "###################",
  "#o.......#.......o#",
  "#.##.###.#.###.##.#",
  "#.................#",
  "#.##.#.#####.#.##.#",
  "#....#...#...#....#",
  "####.### # ###.####",
  "   #.#   G   #.#   ",
  "####.# ## ## #.####",
  "    .  #GGG#  .    ",
  "####.# ##### #.####",
  "   #.#       #.#   ",
  "####.# ##### #.####",
  "#........#........#",
  "#.##.###.#.###.##.#",
  "#o.#.....P.....#.o#",
  "##.#.#.#####.#.#.##",
  "#....#...#...#....#",
  "#.######.#.######.#",
  "#.................#",
  "###################",
];
export const ROWS = MAZE.length;
export const COLS = MAZE[0]!.length;
export const isWall = (x: number, y: number) => {
  if (y < 0 || y >= ROWS) return true;
  const cx = ((x % COLS) + COLS) % COLS;
  return MAZE[y]![cx] === "#";
};
export const toWorld = (x: number, y: number): [number, number] => [x - (COLS - 1) / 2, y - (ROWS - 1) / 2];
