# Architecture

Touch Grass is split into a deterministic generation core, a browser renderer,
export adapters, and a thin application shell. New code should be added to the
smallest layer that owns the behavior instead of extending the entry point or a
general-purpose module.

## Dependency direction

```text
domain
  ↑
generation    rendering
  ↑              ↑
  └──── exports ─┘
          ↑
       UI / main
```

- `domain/` defines map data and rules. It must not depend on browser APIs.
- `generation/` transforms options and seeded randomness into domain data. It
  must remain deterministic and usable without a DOM.
- `rendering/` turns domain data into pixels. It may use Canvas APIs, but must
  not make generation decisions.
- `export/` adapts maps and rendered images to external formats and services.
- `ui/` owns markup and browser controls.
- `main.ts` wires these layers together. Domain, editing, rendering, or export
  algorithms should not be implemented there.

The Worker is a separate deployment boundary. It serves the client and owns
uploaded-map persistence; it must not import browser code.

Biome-specific asset choices belong in `rendering/biome-assets.ts`. Canvas,
previews, and exporters must consume that registry instead of branching on
biome names or constructing tileset paths independently. Asset loading and
browser image materialization remain in `rendering/tileset-assets.ts`.

## Generation modules

- `generate.ts`: biome orchestration and generation retries.
- `region-map.ts`: Voronoi region graph construction, selection, traversal,
  and rasterized paths.
- `terrain-shaping.ts`: local morphology and optional biome landmarks.
- `badlands.ts`: adaptation of an erosion-simulated heightmap to playable
  badlands and drainage-biased rough ground.
- `pipeline.ts`: shared generation passes, validation, and repairs.
- `obstacles.ts`: placement of buildings, vegetation, rocks, and related
  distance fields.
- `special-biomes.ts`, `city.ts`, `interior.ts`, `ship-deck.ts`: specialized
  generators whose rules do not belong in the shared pipeline.

Most height fields combine three seeded Simplex noise scales. Badlands instead
use the canyon erosion core adapted from
[`realistic-terrain-js`](https://github.com/KingPaic/realistic-terrain-js)
(revision `87eee2b0100b6c8bb86955b2750a839e9c067029`, MIT); its license is
distributed at `licenses/realistic-terrain-js.txt`. The synchronous 64×64
simulation is sampled in a seeded, rotated window, normalized to tile heights,
and converted into a bounded cliff footprint (at most 18%). Tiny fragments
are removed, and simulated drainage favors traversable rough ground rather
than forced map-spanning ravines. The engine is locally adapted as an ES
module without its original global export.
Voronoi regions
still use `d3-delaunay`; Simplex is a terrain noise source, not a topology or
erosion simulator. Countryside water combines a seeded multi-scale field with
height, favoring low ground while allowing pools to be absent, form in several
places, or extend beyond the map. Its coverage is capped at 25% to leave room
for other features. Coastlines can face any map edge; their outlines are eroded
and shore widths vary coherently along the water instead of per-cell scatter.
River, coastal and wetland water, larger island, lake, mesa, and mountain
boundaries are additionally reshaped at tile scale using a seeded coherent
field and local height. Each
edit preserves the local connectivity of both sides, the map edge, and other
terrain, so the region graph supplies the large-scale layout without imposing
its polygonal outline. Rivers and forest streams retain their edge crossings
and connected channels while their banks are reshaped. Island shaping only
adds land so that small islands do not lose their usable interiors.
Roads in countryside, coast, and highlands and streams in ancient forests are
optional. Other biome recipes may still impose characteristic features.
The optional `roadDensity` setting scales road and trail probability in natural
biomes and defaults to 1 for older callers. Zero disables those routes, but
connectivity repair may still add bridges across ravines. City, farmland, and
ruins retain their structural networks. Archipelagos vary their island count,
locations, and relative sizes, including on compact maps. Difficult terrain
uses a multi-scale field for its remaining patches instead of isolated scatter.
Volcanic basins use warped Simplex noise biased toward low elevations, with
short terrain-aware lava flows, ash around lava, and relief on high ground.
The lava setting controls a bounded coverage budget shared by the basins and
flows; zero disables lava. Connectivity repairs can reduce the final coverage.
Desert oases are optional and do not overwrite existing ravines.
Highland cliffs follow smoothed high ground, with small isolated fragments
removed and scree favored near the cliff base. Mountain passes can run on
either axis, with their optional road following the passage; their opposing
cliff masses leave most of the default-size map available for play.
Changes to generation algorithms can change maps produced by existing seeds,
although generation remains deterministic for a given version and options.

## Change rules

1. All random choices receive a `Random` function or derive one from a named
   seed suffix. Do not call `Math.random()` in generation code.
2. A change to an existing random-call sequence can change every later choice.
   Treat deterministic output as a compatibility surface.
3. Add reusable grid or graph algorithms to a focused module, not to
   `generate.ts`.
4. Keep rendering decisions out of `Tile` unless they describe durable map
   semantics needed by exports.
5. Run `npm run typecheck`, `npm run test:generation`, and `npm run build`
   after structural changes.

## Next extraction targets

The remaining large files should be reduced incrementally, with tests kept
green after every move:

1. Move terrain and prop editing commands out of `main.ts` into an editor
   model with explicit undo state.
2. Split `rendering/canvas.ts` by render pass: terrain masks, architecture,
   props, materials, and overlays.
3. Split Owlbear scene construction from serialization and browser download
   concerns.
4. Replace biome condition chains with a typed registry only after each biome
   has a narrow generation context and regression coverage.
