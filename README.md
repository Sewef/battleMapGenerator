# Touch Grass

Deterministic outdoor battlemap generator built with TypeScript, Canvas and Vite.
Maps are generated entirely in the browser from a biome, a seed and tactical
terrain parameters.

## Features

- 25 biome presets with reproducible terrain generation;
- connected indoor layouts for houses, taverns, castles, cathedrals, crypts,
  sailing ships and spaceships;
- procedural and pixel-art tileset renderers;
- optional grid and stylized lighting;
- adjustable road and trail frequency in natural outdoor biomes;
- WebP exports with or without tree and rock props;
- Owlbear Rodeo JSON exports with an uploaded WebP background and editable props.

## Local development

Install dependencies and run the browser-only Vite application:

```bash
npm install
npm run dev
```

To test the complete application, including the Owlbear image upload endpoint,
build the static assets and start the Worker locally:

```bash
npm run build
npx wrangler dev
```

## Owlbear extension

The app also ships an Owlbear Rodeo extension manifest at `/manifest.json`.
For direct scene imports in local development, use the Worker dev URL, usually
`http://localhost:8787/manifest.json`. Once deployed, use
`https://<your-domain>/manifest.json`.

When opened from Owlbear, the export panel shows an **Add to scene** action that
uploads the rendered background and inserts the generated Owlbear items directly
into the current scene.

## Validation

```bash
npm run typecheck
npm run test:generation
npm run deploy:check
```

The generation test checks map invariants and deterministic output for every
biome preset.

Road frequency controls the probability of generated roads and trails. At
zero, natural biomes have no generated roads, although a bridge can still be
added to keep blocked terrain traversable. City streets, farm lanes, and
roads built into ruins are part of those layouts and use their own rules.
Generator updates can change the map associated with an existing seed.

The module boundaries and rules for extending the generator are documented in
[`docs/architecture.md`](docs/architecture.md).

## Cloudflare architecture

The Worker serves `dist/` and exposes `/api/map-images` for Owlbear exports.
The browser renders the exact map background as WebP and uploads it to R2. A
SQLite-backed Durable Object serializes writes, deduplicates identical images
and evicts the oldest objects before the shared map storage exceeds 5 GiB.

Uploaded backgrounds expire after 30 days. The daily cron removes expired
objects and reapplies the storage limit. Run the deployment with:

```bash
npm run deploy
```
