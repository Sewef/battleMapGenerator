import { Terrain, type Grid } from "../domain/map";
import { cellDistancesFrom } from "./obstacles";
import { seededRandom } from "./random";
import realisticTerrain from "./vendor/realistic-terrain-core.js";

const SIZE = 64;
const CELL_SIZE = 25;

function sample(field: Float32Array, x: number, y: number) {
  const left = Math.floor(x);
  const top = Math.floor(y);
  const u = x - left;
  const v = y - top;
  const i = top * SIZE + left;
  return (field[i] * (1 - u) + field[i + 1] * u) * (1 - v) +
    (field[i + SIZE] * (1 - u) + field[i + SIZE + 1] * u) * v;
}

export function shapeBadlands(grid: Grid, scale: number, reliefWeight: number, seed: string) {
  const random = seededRandom(`${seed}:eroded-badlands`);
  const terrainSeed = Math.floor(random() * 4294967296);
  realisticTerrain.scorda();
  const heights = realisticTerrain.prova.canyon(terrainSeed, SIZE, SIZE, CELL_SIZE);
  const metres = heights.map((height) =>
    height > .43 ? (height - .43) / .57 * 650 : Math.min(-.5, (height - .43) / .43 * 120));
  const flow = realisticTerrain.fiumi(metres, SIZE, SIZE, CELL_SIZE, .1).area;
  if (heights.some((height) => !Number.isFinite(height)) ||
    flow.some((value) => !Number.isFinite(value))) {
    throw new Error("Badlands erosion produced a non-finite terrain field");
  }

  const width = grid[0].length;
  const height = grid.length;
  const angle = random() * Math.PI * 2;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  const spanX = Math.abs(cosine) * (width - 1) + Math.abs(sine) * (height - 1);
  const spanY = Math.abs(sine) * (width - 1) + Math.abs(cosine) * (height - 1);
  const spacing = Math.min(1.3, Math.max(.55, 6 / scale), 50 / Math.max(spanX, spanY, 1));
  const centerX = 6 + spanX * spacing / 2 + random() * (51 - spanX * spacing);
  const centerY = 6 + spanY * spacing / 2 + random() * (51 - spanY * spacing);
  const sampled = grid.map((row, y) => row.map((_, x) => {
    const dx = (x - (width - 1) / 2) * spacing;
    const dy = (y - (height - 1) / 2) * spacing;
    const sourceX = centerX + dx * cosine - dy * sine;
    const sourceY = centerY + dx * sine + dy * cosine;
    return { height: sample(heights, sourceX, sourceY), flow: sample(flow, sourceX, sourceY), x, y };
  }));
  const cells = sampled.flat();
  let minimum = Infinity;
  let maximum = -Infinity;
  for (const cell of cells) {
    minimum = Math.min(minimum, cell.height);
    maximum = Math.max(maximum, cell.height);
  }
  for (const cell of cells) {
    grid[cell.y][cell.x].height = maximum > minimum
      ? .2 + .6 * (cell.height - minimum) / (maximum - minimum)
      : .5;
  }

  const cliffBudget = Math.floor(cells.length * Math.min(.18, .09 * reliefWeight));
  const cliffs = new Set(cells.slice().sort((a, b) => b.height - a.height)
    .slice(0, cliffBudget).map(({ x, y }) => y * width + x));
  const visited = new Set<number>();
  for (const start of cliffs) {
    if (visited.has(start)) continue;
    const queue = [start];
    visited.add(start);
    for (let index = 0; index < queue.length; index += 1) {
      const x = queue[index] % width;
      const y = Math.floor(queue[index] / width);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        const next = ny * width + nx;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height ||
          !cliffs.has(next) || visited.has(next)) continue;
        visited.add(next);
        queue.push(next);
      }
    }
    if (queue.length < 4) continue;
    for (const index of queue) grid[Math.floor(index / width)][index % width].terrain = Terrain.Cliff;
  }

  const orderedFlow = cells.map((cell) => cell.flow).sort((a, b) => a - b);
  const flowThreshold = orderedFlow[Math.floor((orderedFlow.length - 1) * .96)];
  return cellDistancesFrom(grid, (_tile, x, y) =>
    sampled[y][x].flow > flowThreshold);
}
