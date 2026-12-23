# TFC Knowledge MCP

A local Model Context Protocol (MCP) server for TerraFirmaCraft (TFC) and TerraFirmaGreg Modern (TFG). Search the guides, look up recipes and ore deposits, identify screenshots, calculate anvil steps, plan a farm and compare base sites with or without a world seed. The server returns source passages, citations, images and calculation results. Your MCP client writes the final answer.

## Quick start

You need Bash, Git, Docker with Compose, and an OpenAI-compatible API that supports multimodal embeddings and vision. Run the following commands from the project root.

### 1. Download the sources

```sh
./init.sh
mkdir -p storage Screenshots
```

Run [`init.sh`](init.sh) **before building**. The build uses code and data from `Data/outcropmap`. The script clones missing [source repositories](#sources) into `Data/`, checks out the [supplementary Git sources](src/importers/mods/repos.txt) under `Data/mods/`, and fetches the Field-Guide `origin/gh-pages` branch if needed for Minecraft 1.21.1. The importer reads this branch directly through Git without switching branches.

You can rerun the script after an interruption. It preserves existing checkouts and local changes. If a directory has a different Git remote or lacks required files, check its `origin` and current branch, then rerun the script. The script leaves `.env` and Docker alone.

### 2. Configure the AI API

If you already have a `.env` file, keep it. Otherwise, copy [`.env.example`](.env.example) to `.env`. Set `AI_URL` and `AI_KEY` before indexing.

| Variable | Purpose and default |
| --- | --- |
| `AI_URL` | API base URL reachable from inside the container, with or without a trailing `/v1` |
| `AI_KEY` | API access key |
| `AI_EMBED_MODEL` | `Qwen3-VL-Embedding-8B`. The server expects 4,096-dimensional embeddings for text and images. |
| `AI_VISION_MODEL` | `AI-Local` for image descriptions and screenshot recognition |
| `MCP_OUTPUT_IMAGES` | Defaults to `true`. Set to `false` to omit image attachments from all MCP responses. |
| `INDEX_CONCURRENCY` | Concurrent indexing requests. Defaults to 4, with a maximum of 12. |
| `SCREENSHOTS_DIR` | Host directory for input images. Defaults to `./Screenshots`. |
| `TFC_UID`, `TFC_GID` | Container user and group IDs. Both default to 1000. If the project files have a different owner, use the values from `id -u` and `id -g` for that user. |

### 3. Build and index

```sh
docker compose build mcp
docker compose run --rm indexer sync
```

The first `sync` downloads the TFG guide, selected web documentation, and in-game manuals. It builds one local index from five primary sources and the supplementary `mod-wiki` collection. Choose one connection method below. Both use the same index.

## Connect an MCP client

### Streamable HTTP

```sh
docker compose up -d --wait mcp
curl --fail http://127.0.0.1:8765/health
```

A ready server returns `{"ok":true,"indexReady":true}`. If `indexReady` is false, check the output of the indexing command. Use **`http://127.0.0.1:8765/mcp`** as the client endpoint.

For Codex, add this entry to your MCP configuration.

```toml
[mcp_servers.tfc]
url = "http://127.0.0.1:8765/mcp"
tool_timeout_sec = 90
```

### stdio

The client launches a separate container without publishing a port. This works even when the HTTP service is stopped. Make sure the client can run Docker and replace `/path/to/TFC/compose.yaml` with the absolute path on your machine.

```json
{
  "mcpServers": {
    "tfc": {
      "command": "docker",
      "args": [
        "compose", "-f", "/path/to/TFC/compose.yaml",
        "run", "--rm", "--no-deps", "-T", "mcp", "stdio"
      ]
    }
  }
}
```

With either transport, call `knowledge_status` with `{"check_ai": true}` to check index coverage and test the embedding API.

### Text and JSON only

Set `MCP_OUTPUT_IMAGES=false` in `.env` to disable image output for every client of this service. Maps and charts keep their numeric JSON, including map grids, legends and markers. `get_image` returns the image ID, dimensions and citations. Screenshot input, image search and indexing still work.

To restore image attachments, set `MCP_OUTPUT_IMAGES=true`. After changing the setting, recreate the HTTP container with `docker compose up -d --wait mcp` or reconnect your stdio client. Check `knowledge_status.imageOutputEnabled` to verify the active setting. No reindexing is required.

## MCP tools

| Tool | Inputs and results |
| --- | --- |
| `search_knowledge` | Pass a `query` to find passages with version labels, sections, and source links. |
| `read_document` | Pass a result's `id` and optionally its `passage` to read the surrounding text. Use `nextOffset` as the next `offset` to continue. Set `raw: true` to page through a structured record as JSON. |
| `lookup_data` | Search OutCrop tables by exact ID or English name. A shared ID such as `tfc:anvil/steel_saw_blade` can return separate TFC and TFG records. |
| `search_images` | Search by text, image, or both. Results include `imageId` and source references. |
| `get_image` | Fetch MCP image content by `imageId`. GIFs and large files return a preview. |
| `search_screenshot` | Supply `filename` or `base64` and an optional `query`. Returns recognized content, relevant passages, and related illustrations. |
| `solve_anvil` | Pass `recipe` with a `target` or `seed`. For a custom recipe, supply `rules` and `target`. Returns the action sequence and work value after each step. |
| `probe_world` | Supply `seed`, `x`, and `z`, with optional `profile` and `dimension`, to inspect a block column. |
| `find_nearby` | Use the same coordinates and at least one filter to find deposits, structures, or suitable terrain ordered by distance. |
| `render_map` | Supply a center, seed, and optional filters. Returns a PNG and machine-readable readings for the center, numbered markers, and a grid across the map. |
| `get_plant_requirements` | Look up cultivated temperature and hydration ranges, nutrients, supports and fruit seasons. Includes TFG Beneath and Mars. |
| `read_climate` | Read a Climate screenshot using `filename` or `base64`. Returns recognized measurements and missing fields. |
| `plan_farm` | Use a seed, measurements or screenshot readings to compare the current field with managed plots and estimate sowing and harvest months. |
| `find_base_sites` | Rank locations by farming, bronze, iron, anvil rock and flux stone. Adjust priorities and resources or compare observations without a seed. |
| `knowledge_status` | List indexed sources, versions, record types, models, and OutCrop profiles. Set `check_ai: true` to test the embedding endpoint. |

### Search and citations

The MCP server instructs the model to write text queries in English regardless of the question’s language, preserve literal IDs and code, and answer in the user’s language. The server still accepts Czech queries.

To find a recipe in a specific Minecraft version, call `search_knowledge` with these arguments.

```json
{"query": "How do I make slaked lime?", "game": "tfc", "mc_version": "1.20.1"}
```

To inspect an ore vein, call `lookup_data` with its ID.

```json
{"query": "normal_galena", "game": "tfg", "kind": "vein", "dimension": "overworld"}
```

Use `game` to select `tfc` or `tfg`. Versions have equal priority by default. The `mc_version` filter selects a Minecraft version. The `mod_version` filter selects a mod, add-on, or modpack version, depending on the source. You can also filter by `kind` and `dimension` and set `limit` from 1 to 20 (default 6). A dimension filter only matches records with that dimension. Document and image searches also support the `source` IDs below.

Search combines SQLite FTS5 with BM25 ranking, exact ID matches, and cosine similarity between normalized embeddings. Reciprocal Rank Fusion merges the rankings, with additional weight for matching titles, sections, and query intent. Passages retain the original English text. AI-generated image captions carry an `[AI]` label.

Use `url`, `section`, `revision`, `mcVersion`, and `modVersion` to cite a result. When sources disagree, use the rules for the requested pack and version. The TFG guide and wiki take precedence over a mod’s default mechanics.

### Farming and base sites

Ask your client to plan an outdoor farm. For example, “My annual average is 15.5 °C with 325 mm of rainfall at Z −7500 and Y 64. When can I plant garlic and rice?” The client can call `plan_farm` with these arguments.

```json
{
  "average_temperature_c": 15.5, "rainfall_mm": 325, "z": -7500, "y": 64,
  "crops": ["garlic", "rice"], "view": "calendar"
}
```

The calculator returns numeric JSON as text and `structuredContent`. When image output is enabled, it also returns a PNG unless you set `view` to `none`. For a seasonal estimate, supply the annual average and Z, a seed with X and Z, or twelve monthly temperatures. If the season is unknown, the tool returns plant requirements and asks for missing readings.

See the [farming guide](docs/farming.md) for screenshots, irrigation and nutrient estimates, and [choosing a base](docs/base-sites.md) for ranking, map coverage and manual comparisons. The TFG calculator uses 0.13.21 plant rules. Seed predictions use the older OutCrop 0.13.8 terrain model.

### Maps and forging

Always pass the seed as a string to preserve 64-bit integer precision. This `render_map` example uses a public test seed from OutCrop.

```json
{
  "profile": "tfg", "seed": "-6696614430994881185",
  "dimension": "overworld", "x": 8073, "z": 7548,
  "radius": 512, "layer": "biome", "ore": "kaolin"
}
```

![Three predicted kaolin deposits in TFG with a center marker and coordinates](docs/kaolin.png)

The first marker is at X 8079, Z 7554, with a predicted Y range of 86–98. Alongside the PNG, MCP returns the same JSON in a text block and in `structuredContent`. Clients can read the following fields even without image support.

- `center` gives the `probe_world` readings at the crosshair, including `surfaceY`, `climate.temperature_c` (°C), `climate.rainfall_mm` (annual precipitation), biome and rocks. Unavailable measurements are `null`.
- `markers` contains the results from `find_nearby`. Match each marker to `markerReadings` by `number` for local conditions at its X and Z coordinates.
- `grid.field` identifies the selected layer's values. Read `grid.values[row][column]` at `grid.x[column]`, `grid.z[row]`. The grid samples up to 9 × 9 points across the square, from northwest to southeast, including the center and boundaries. Temperature, rainfall and surface Y are numbers. Biomes and surface rocks use their IDs.
- `legend` contains numeric color thresholds with units or category IDs with sample counts from the 384 × 384 raster. Terrain colors use interpolated heights. The grid uses direct generator readings. Use `probe_world` for any coordinate between grid points.

For the same world, this `solve_anvil` call gives a target of 100 and a nine-step sequence.

```json
{"profile": "tfg", "recipe": "tfc:anvil/steel_saw_blade", "seed": "-6696614430994881185"}
```

**Version coverage.** OutCrop calculations use Minecraft 1.20.1 with either `tfc-1.20` or the default `tfg` profile for TFG Modern 0.13.8, Core 0.9.21. The indexed TFG guide covers the newer 0.13.21 release. The anvil calculator uses OutCrop's recipe catalog.

| Profile | Dimensions and supported features |
| --- | --- |
| `tfc-1.20` | `overworld` only. Supports deposits and all map layers. |
| `tfg` | `overworld`, `nether` (Beneath), `moon`, `mars`, `venus`, and `glacio`. Glacio has no deposit data. Structure searches cover the overworld, Beneath, and the Moon. |

- Set `ore` to an English material name or vein ID, or use `structure` for structures. Choose one per call. Combine it with `biome`, `rock`, `min_temperature`, `max_temperature` (°C), `min_rainfall`, or `max_rainfall` (mm per year). To find suitable terrain, use just the environmental filters.
- The search `radius` spans 1–4,096 blocks (default 512). The marker `limit` ranges from 1 to 12 (default 5).
- The overworld supports `biome`, `rock`, `terrain`, `temperature`, and `rainfall` layers. Beneath supports biomes and rocks. Planetary maps show biomes only.
- Heights, deposits, and structures are estimates for the default world generator. Terrain searches sample a grid with the step size shown in `coverage`. If `partial` is true, the search stopped before covering the required area. Reduce the radius or narrow the filters.

## Sources

| Source ID | Repository and indexed content |
| --- | --- |
| `wiki` | [TerraFirmaGreg Wiki](https://github.com/TerraFirmaGreg-Team/Wiki) covers gameplay, upgrades, development, and diagrams. |
| `notenoughmail` | [NotEnoughMail](https://github.com/Notenoughmail/notenoughmail.github.io) documents KubeJS TFC, Precision Prospecting, TFCGenViewer, WorldJS, and ConfigJS. |
| `tfc-guide` | [Field-Guide](https://github.com/TerraFirmaCraft/Field-Guide) covers Minecraft 1.18.2, 1.20.1, and 1.21.1. |
| `tfg-guide` | [Field-Guide-Modern](https://github.com/TerraFirmaGreg-Team/Field-Guide-Modern) contains the guide generator. The indexer's `sync` command downloads the Patchouli pages and English translations from [Modpack-Modern 0.13.21](https://github.com/TerraFirmaGreg-Team/Modpack-Modern/tree/151dec3267870115da2d5fd0356741b88f9e2dac/kubejs/assets/tfg), plus available illustrations. |
| `outcrop` | [OutCrop](https://github.com/PauAixala/outcropmap) provides seven guides, data tables, world generation, and anvil calculations. See the [license](Data/outcropmap/LICENSE) and [data credits](Data/outcropmap/NOTICE.md). |
| `mod-wiki` | [Player documentation catalogue](src/importers/mods/catalog.ts) covers the eight categories below for [TFG Modern 0.13.21](https://github.com/TerraFirmaGreg-Team/Modpack-Modern/blob/0.13.21/pakku-lock.json) on Minecraft 1.20.1. |

### Supplementary player guides

Start with `game: "tfg"` when asking about a pack mechanic. Leave the other source filters unset so the search can compare the pack's instructions with the mod guides. To look up only a mod’s documentation, pass `source: "mod-wiki"`, `category`, or `mod` to `search_knowledge`, `search_images` or `search_screenshot`. Filters combine with AND. The three TFC add-ons are also available under `game: "tfc"`.

```json
{"query": "How do I build a crafting CPU?", "game": "tfg", "category": "ae2"}
```

```json
{"query": "turtle.forward()", "mod": "cc-tweaked"}
```

| Category | Mod IDs |
| --- | --- |
| `gregtech` | `gregtechceu-modern`, `gtceu-terminals`, `greate` |
| `create` | `create`, `create-connected`, `copycats`, `create-steam-n-rails`, `vintage-improvenents-ssw-edition`, `createaddition` |
| `ae2` | `ae2-uelm`, `ae2-import-export-card`, `ae2-network-analyser`, `expanded-ae`, `ex-pattern-provider`, `betterp2p` |
| `computercraft` | `cc-tweaked`, `advanced-peripherals`. Peripheral guides for Create and Crafts & Additions are under `create`. |
| `tfc` | `water-flasks`, `tfc-casting-with-channels`, `sacks-n-such` |
| `transport` | `ad-astra`, `alekiships`, `immersive-aircraft`, `minecraft-transport-simulator`, `timeless-and-classics-zero`, `tacz-tweaks` |
| `nature` | `fowlplay`, `species`, `tumbleweed`, `ambientsounds` |
| `items` | `advanced-loot-info`, `building-gadgets`, `carry-on`, `comforts`, `crafting-tweaks`, `exposure`, `inventory-profiles-next`, `lootr`, `sophisticated-backpacks` |

The catalogue follows CurseForge project slugs, including the spelling of Vintage Improvements. It selects gameplay sections, examples of in-game Lua, and useful illustrations. The indexer reads English entries from Patchouli, AE2 guidebooks, Ponder narration and vehicle handbooks. It checks each downloaded mod archive against the pinned pack manifest and reads static assets without running mod code. Archive citations link to the release and identify the internal resource after `#`. Ponder entries contain the narration. The indexer does not render animations.

Search scores use the following `sourcePriority` values after relevance scoring.

| Value | Multiplier | Meaning |
| --- | ---: | --- |
| `primary` | 1.00 | Original TFG, TFC, NotEnoughMail and OutCrop sources |
| `supplementary` | 0.70 | Mod guidance for a verified release or release series |
| `unverified` | 0.40 | Useful upstream guidance without a confirmed matching release |

The best matching pack passage takes precedence over a mod passage with the same matching heading or queried ID. New topics can still rank first. A verified mod release does not guarantee that TFG uses its default recipes, controls or world generation. Results from supplementary guides include `mod`, `category`, and `versionVerified`. Explicit version filters exclude missing values. Mod guides never replace structured OutCrop records or change calculations.

Inspect `knowledge_status` → `index.modFeeds` for each feed's mod, category, version, document and image counts, and skipped downloads. A mod may have separate feeds for its manual and wiki. A `cached` feed retained its last good snapshot after a failed refresh. A `missing` feed has no usable local copy. Run `./init.sh` and repeat `sync` to retry.

## Updates and storage

- Update existing Git checkouts separately. For changes to the five primary sources, run `docker compose run --rm indexer index`. The indexer reuses embeddings for unchanged passages and images. Rerun the same command to resume interrupted indexing.
- Run `docker compose run --rm indexer sync` to refresh the supplementary checkouts and web pages, restore the pinned TFG guide, and rebuild the index. The indexer reads local Git files without pulling changes. It reuses pinned downloads and caches web responses for one hour. Plain `index` reuses the saved mod guides without contacting their hosts.
- For calculator changes, rebuild the image and recreate the service. Plant data and calculation code ship in the image. When indexed sources, OutCrop tables or models change, also rebuild the index.
- `storage/knowledge.sqlite` holds the published index and images. `storage/cache.sqlite` stores completed embeddings and descriptions. `storage/modern/` holds the downloaded TFG guide. `storage/mods/0.13.21/` contains cached downloads, validated illustrations and per-feed snapshots. The indexer checks integrity before replacing the active index. Clients see the new data on their next call.
- Use `docker compose ps` and `docker compose logs mcp` to inspect the HTTP service. Stop it with `docker compose down`. Local data stays on disk.

## Privacy and offline use

The HTTP port binds to `127.0.0.1` without an access token. The MCP container mounts the index and screenshot directory read-only. Only the indexer mounts the `Data` directory at runtime.

The API at `AI_URL` processes indexed text and images, semantic search queries, and submitted screenshots. Remove sensitive details before submitting a screenshot. The MCP service does not archive input screenshots.

For image input, use a single filename directly under the screenshot directory, for example `{"filename": "anvil.png"}`, or pass the image as `base64`. PNG, JPEG, GIF, and WebP files up to 6 MiB and 32 megapixels are supported. The service rejects symlinks, arbitrary paths, and remote URLs.

Full-text search, exact lookups, document reading, maps, forging, farming calculations and base site searches remain available if the AI API goes offline. Climate screenshot recognition needs the vision model. Seeds passed to calculation tools stay in local memory. The service does not write them to logs or disk.

## Development and tests

After running `./init.sh`, install Node.js 24 or later and run the local checks.

```sh
npm ci
npm run typecheck
npm test
```

With a completed `sync` and the HTTP service running, `npm run smoke` tests both transports, farm and site results, and the live models using sample anvil and Climate screenshots. To run the stdio server directly from the project root, use the following commands.

```sh
npm run build
node --env-file=.env dist/main.cjs stdio
```
