import { createNoise2D } from "simplex-noise";
import {
  Terrain,
  tileSurface,
  type Grid,
  type TerrainKind,
  type TerrainOptions,
  type Tile,
} from "../domain/map";
import { interpolatedNoise } from "./pipeline";
import { seededRandom } from "./random";
import type { Point, Random } from "./types";

export function paintNaturalWater(
  grid: Grid,
  scale: number,
  waterWeight: number,
  seed: string,
  random: Random,
) {
  if (waterWeight <= 0) return;
  const waterLevel = .29 + waterWeight * .09 + (random() - .5) * .16;
  const waterField = grid.map((row, y) => row.map((tile, x) => {
    const broad = interpolatedNoise(x, y, scale * 1.6, `${seed}:water-broad`);
    const detail = interpolatedNoise(x, y, scale * .55, `${seed}:water-detail`);
    return broad * .55 + detail * .2 + (tile.height ?? .5) * .25;
  }));
  const sorted = waterField.flat().sort((first, second) => first - second);
  const limitedWaterLevel = Math.min(waterLevel, sorted[Math.floor(sorted.length * .25)]);
  for (let y = 0; y < grid.length; y += 1) {
    for (let x = 0; x < grid[y].length; x += 1) {
      if (waterField[y][x] < limitedWaterLevel) grid[y][x].terrain = Terrain.Water;
    }
  }
}

export function paintLavaBasins(
  grid: Grid,
  scale: number,
  lavaWeight: number,
  seed: string,
  random: Random,
) {
  if (lavaWeight <= 0) return;
  const coverage = Math.min(.22, lavaWeight * (.1 + random() * .01));
  const makeField = (name: string, fieldScale: number) => {
    const fieldRandom = seededRandom(`${seed}:${name}`);
    const noise = createNoise2D(fieldRandom);
    const originX = fieldRandom() * 256;
    const originY = fieldRandom() * 256;
    return (x: number, y: number) =>
      (noise((x + originX) / fieldScale, (y + originY) / fieldScale) + 1) / 2;
  };
  const warpXField = makeField("lava-warp-x", scale * 1.4);
  const warpYField = makeField("lava-warp-y", scale * 1.4);
  const basinField = makeField("lava-basin", scale * 1.65);
  const detailField = makeField("lava-detail", scale * .6);
  const field = grid.map((row, y) => row.map((tile, x) => {
    const warpX = (warpXField(x, y) - .5) * scale;
    const warpY = (warpYField(x, y) - .5) * scale;
    const broad = basinField(x + warpX, y + warpY);
    const detail = detailField(x + warpX, y + warpY);
    return broad * .65 + detail * .15 + (tile.height ?? .5) * .2;
  }));
  const cells = field.flatMap((row, y) => row.map((score, x) => ({ x, y, score })))
    .sort((first, second) => first.score - second.score);
  const target = Math.max(1, Math.min(cells.length, Math.round(cells.length * coverage)));
  for (const { x, y } of cells.slice(0, target)) grid[y][x].terrain = Terrain.Lava;
}

export function paintLavaFlow(
  grid: Grid,
  lavaWeight: number,
  random: Random,
  maxLavaCells = Infinity,
) {
  if (lavaWeight <= 0) return;
  const directions = [
    { x: 1, y: 0 }, { x: 0, y: 1 },
    { x: -1, y: 0 }, { x: 0, y: -1 },
  ];
  const width = grid[0].length;
  const height = grid.length;
  const sources = grid.flatMap((row, y) => row.flatMap((tile, x) =>
    tile.terrain === Terrain.Lava ? [{ x, y }] : []));
  let lavaCells = sources.length;
  const paintLava = (tile: Tile) => {
    if (tile.terrain === Terrain.Lava) return true;
    if (lavaCells >= maxLavaCells) return false;
    tile.terrain = Terrain.Lava;
    lavaCells += 1;
    return true;
  };
  let point = sources.length && random() < .75
    ? sources[Math.floor(random() * sources.length)]
    : { x: Math.floor(random() * width), y: Math.floor(random() * height) };
  let direction = Math.floor(random() * directions.length);
  const visited = new Set<string>();
  const length = Math.max(4, Math.round(Math.max(width, height) * (.25 + random() * .65)));
  for (let step = 0; step < length; step += 1) {
    const key = `${point.x},${point.y}`;
    if (visited.has(key) || !grid[point.y]?.[point.x]) break;
    visited.add(key);
    if (!paintLava(grid[point.y][point.x])) break;
    if (lavaWeight >= 1 && random() < Math.min(.55, lavaWeight * .25)) {
      const side = directions[(direction + (random() < .5 ? 1 : 3)) % 4];
      const neighbor = grid[point.y + side.y]?.[point.x + side.x];
      if (neighbor) paintLava(neighbor);
    }
    const choices = [direction, (direction + 1) % 4, (direction + 3) % 4]
      .map((nextDirection) => {
        const offset = directions[nextDirection];
        const next = { x: point.x + offset.x, y: point.y + offset.y };
        const tile = grid[next.y]?.[next.x];
        if (!tile || visited.has(`${next.x},${next.y}`)) return undefined;
        return {
          next,
          direction: nextDirection,
          score: (tile.height ?? .5) * 1.5 +
            (nextDirection === direction ? 0 : .16) + random() * .45,
        };
      })
      .filter((choice) => choice !== undefined)
      .sort((first, second) => first.score - second.score);
    if (!choices.length) break;
    point = choices[0].next;
    direction = choices[0].direction;
  }
}

export function paintHeightFieldRelief(
  grid: Grid,
  scale: number,
  reliefWeight: number,
  seed: string,
  random: Random,
  coverageMultiplier = 1,
  coherentMasses = false,
) {
  if (reliefWeight <= 0) return;
  const coverage = Math.min(.28, reliefWeight * coverageMultiplier * (.075 + random() * .055));
  const field = grid.map((row, y) => row.map((tile, x) => {
    if (!coherentMasses) {
      return (tile.height ?? .5) * .7 +
        interpolatedNoise(x, y, scale, `${seed}:volcanic-relief`) * .23 +
        interpolatedNoise(x, y, scale * .4, `${seed}:volcanic-rock`) * .07;
    }
    let heightSum = 0;
    let totalWeight = 0;
    for (let offsetY = -2; offsetY <= 2; offsetY += 1) {
      for (let offsetX = -2; offsetX <= 2; offsetX += 1) {
        const neighbor = grid[y + offsetY]?.[x + offsetX];
        if (!neighbor) continue;
        const weight = (3 - Math.abs(offsetX)) * (3 - Math.abs(offsetY));
        heightSum += (neighbor.height ?? .5) * weight;
        totalWeight += weight;
      }
    }
    return heightSum / totalWeight * .8 +
      interpolatedNoise(x, y, scale * 1.2, `${seed}:volcanic-relief`) * .2;
  }));
  const sorted = field.flat().sort((first, second) => first - second);
  const threshold = sorted[Math.floor((sorted.length - 1) * (1 - coverage))];
  const candidates = grid.map((row, y) => row.map((tile, x) =>
    field[y][x] > threshold &&
    (tile.terrain === Terrain.Ground || tile.terrain === Terrain.Difficult)));
  const visited = new Set<string>();
  for (let y = 0; y < grid.length; y += 1) {
    for (let x = 0; x < grid[y].length; x += 1) {
      if (!candidates[y][x] || visited.has(`${x},${y}`)) continue;
      const component = [{ x, y }];
      visited.add(`${x},${y}`);
      for (let index = 0; index < component.length; index += 1) {
        const point = component[index];
        for (const [offsetX, offsetY] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const next = { x: point.x + offsetX, y: point.y + offsetY };
          const key = `${next.x},${next.y}`;
          if (!candidates[next.y]?.[next.x] || visited.has(key)) continue;
          visited.add(key);
          component.push(next);
        }
      }
      if (coherentMasses && component.length < 4) continue;
      for (const point of component) grid[point.y][point.x].terrain = Terrain.Cliff;
    }
  }
}

export interface TerrainMorphologyOptions {
  passes?: number;
  replacement?: TerrainKind;
  preserveMapEdge?: boolean;
  preferHighGround?: boolean;
  boundaryErosion?: number;
}

/**
 * Rounds region boundaries and adds coherent coves and shoulders without
 * joining or splitting either side of the boundary.
 */
export function naturalizeTerrainBoundary(
  grid: Grid,
  terrain: TerrainKind,
  replacement: TerrainKind,
  seed: string,
  options: { preferHighGround?: boolean; expandOnly?: boolean } = {},
) {
  const width = grid[0].length;
  const height = grid.length;
  const offsets = [-2, -1, 0, 1, 2];
  const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const boundarySeed = `${seed}:boundary`;

  // Conservatively require cardinal connectivity on both sides after a flip.
  const isSimplePoint = (x: number, y: number, target: boolean) => {
    if (!directions.some(([dx, dy]) =>
      (grid[y + dy]?.[x + dx]?.terrain === terrain) === target)) return false;
    const remaining = new Set<number>();
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        if (!dx && !dy) continue;
        const tile = grid[y + dy]?.[x + dx];
        if (tile && (tile.terrain === terrain) === target) {
          remaining.add((dy + 1) * 3 + dx + 1);
        }
      }
    }
    if (!remaining.size) return false;
    const first = remaining.values().next().value;
    if (first === undefined) return false;
    const queue = [first];
    remaining.delete(first);
    for (let index = 0; index < queue.length; index += 1) {
      const current = queue[index];
      const cx = current % 3;
      const cy = Math.floor(current / 3);
      for (const [dx, dy] of directions) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || nx > 2 || ny < 0 || ny > 2) continue;
        const next = ny * 3 + nx;
        if (remaining.delete(next)) queue.push(next);
      }
    }
    return remaining.size === 0;
  };

  for (let pass = 0; pass < 2; pass += 1) {
    const candidates: Array<{ x: number; y: number; score: number }> = [];
    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const tile = grid[y][x];
        if (tile.terrain !== terrain && tile.terrain !== replacement) continue;
        const current = tile.terrain === terrain;
        if (options.expandOnly && current) continue;
        if (!directions.some(([dx, dy]) =>
          (grid[y + dy][x + dx].terrain === terrain) !== current)) continue;
        let mass = 0;
        let total = 0;
        let heightSum = 0;
        for (const dy of offsets) {
          for (const dx of offsets) {
            const neighbor = grid[y + dy]?.[x + dx];
            if (!neighbor) continue;
            const weight = (3 - Math.abs(dx)) * (3 - Math.abs(dy));
            mass += Number(neighbor.terrain === terrain) * weight;
            heightSum += (neighbor.height ?? .5) * weight;
            total += weight;
          }
        }
        const heightBias = ((tile.height ?? .5) - heightSum / total) *
          (options.preferHighGround ? 1 : -1);
        const score = mass / total - .5 +
          (interpolatedNoise(x, y, 4.5, boundarySeed) - .5) * .8 +
          heightBias * .3;
        if ((tile.terrain === terrain) !== (score > 0)) candidates.push({ x, y, score });
      }
    }
    candidates.sort((a, b) => Math.abs(b.score) - Math.abs(a.score));
    for (const { x, y, score } of candidates) {
      const tile = grid[y][x];
      const current = tile.terrain === terrain;
      if (current === (score > 0)) continue;
      if (!directions.some(([dx, dy]) =>
        (grid[y + dy][x + dx].terrain === terrain) !== current)) continue;
      if (!isSimplePoint(x, y, true) || !isSimplePoint(x, y, false)) continue;
      tile.terrain = current ? replacement : terrain;
    }
  }
}

/**
 * Breaks the shared Voronoi silhouette after region selection. Large features
 * keep their topology, while their boundary follows the multi-scale height
 * field and acquires irregular shoulders and small promontories.
 */
export function morphTerrainMass(
  grid: Grid,
  terrain: TerrainKind,
  random: Random,
  options: TerrainMorphologyOptions = {},
) {
  const replacement = options.replacement ?? Terrain.Ground;
  const passes = options.passes ?? 2;
  const erosionSeed = options.boundaryErosion
    ? `terrain-erosion:${Math.floor(random() * 4294967296)}`
    : undefined;
  for (let pass = 0; pass < passes; pass += 1) {
    const snapshot = grid.map((row) => row.map((tile) => tile.terrain));
    const next = snapshot.map((row) => [...row]);
    for (let y = 0; y < grid.length; y += 1) {
      for (let x = 0; x < grid[y].length; x += 1) {
        const atMapEdge = x === 0 || y === 0 ||
          x === grid[y].length - 1 || y === grid.length - 1;
        if (atMapEdge && options.preserveMapEdge) continue;
        const current = snapshot[y][x];
        if (current !== terrain && current !== replacement) continue;
        let cardinal = 0;
        let nearby = 0;
        for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
          for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
            if (!offsetX && !offsetY) continue;
            if (snapshot[y + offsetY]?.[x + offsetX] === terrain) {
              nearby += 1;
              if (!offsetX || !offsetY) cardinal += 1;
            }
          }
        }
        const elevation = grid[y][x].height ?? .5;
        const preference = options.preferHighGround ? elevation : 1 - elevation;
        if (current === terrain && cardinal < 4 && erosionSeed &&
          interpolatedNoise(x, y, 2.4, erosionSeed) > 1 - (options.boundaryErosion ?? 0)) {
          next[y][x] = replacement;
        } else if (current !== terrain) {
          const supportedExpansion = cardinal >= 2 && nearby >= 4;
          const shoulderExpansion = cardinal === 1 && nearby >= 3;
          const expansionChance = supportedExpansion
            ? .32 + preference * .38
            : .1 + preference * .16;
          if (
            (supportedExpansion || shoulderExpansion) &&
            random() < expansionChance
          ) {
            next[y][x] = terrain;
          }
        }
      }
    }
    for (let y = 0; y < grid.length; y += 1) {
      for (let x = 0; x < grid[y].length; x += 1) {
        grid[y][x].terrain = next[y][x];
      }
    }
  }
}

function paintTerrainDisk(
  grid: Grid,
  center: Point,
  radius: number,
  terrain: TerrainKind,
  allowed: ReadonlySet<TerrainKind>,
  opening?: { x: number; y: number },
) {
  for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
    for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
      if (offsetX * offsetX + offsetY * offsetY > (radius + .25) ** 2) continue;
      if (
        opening &&
        Math.sign(offsetX) === opening.x &&
        Math.sign(offsetY) === opening.y &&
        Math.abs(offsetX) + Math.abs(offsetY) >= radius
      ) {
        continue;
      }
      const tile = grid[center.y + offsetY]?.[center.x + offsetX];
      if (tile && allowed.has(tile.terrain) && !tileSurface(tile)) {
        tile.terrain = terrain;
      }
    }
  }
}

function landmarkCenter(
  grid: Grid,
  random: Random,
  allowed: ReadonlySet<TerrainKind>,
  margin = 4,
  matches: (tile: Tile, x: number, y: number) => boolean = () => true,
) {
  const candidates = grid.flatMap((row, y) =>
    row.map((tile, x) => ({ tile, x, y }))
      .filter(({ tile, x, y }) =>
        x >= margin && y >= margin &&
        x < grid[0].length - margin && y < grid.length - margin &&
        allowed.has(tile.terrain) && !tileSurface(tile) && matches(tile, x, y)
      )
  );
  return candidates.length
    ? candidates[Math.floor(random() * candidates.length)]
    : undefined;
}

export function addBiomeLandmark(
  grid: Grid,
  options: TerrainOptions,
  random: Random,
) {
  const { mode } = options;
  if (mode === "wetlands" && random() < .66) {
    const center = landmarkCenter(grid, random, new Set([Terrain.Water]), 4);
    if (center) {
      paintTerrainDisk(grid, center, 1, Terrain.Ground, new Set([Terrain.Water]));
    }
    return;
  }
  if (mode === "frozen-lake" && random() < .58) {
    const center = landmarkCenter(grid, random, new Set([Terrain.Ice]), 4);
    if (center) {
      paintTerrainDisk(grid, center, 1, Terrain.Water, new Set([Terrain.Ice]));
    }
    return;
  }
}
