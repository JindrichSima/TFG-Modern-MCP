# Choosing a base with `find_base_sites`

`find_base_sites` ranks overworld sites by farming and resource access. Choose `tfg` (default) or `tfc-1.20` as the `profile`. Set `crops` to English plant names or IDs, or omit it for all plants. The calendar defaults to 8 `days_per_month`.

## Search a seed

```json
{
  "seed": "-6696614430994881185",
  "x": 8073,
  "z": 7548,
  "radius": 320,
  "resource_radius": 256,
  "crops": ["garlic", "wheat", "canola"],
  "priority": "balanced",
  "limit": 5,
  "view": "map"
}
```

Pass the seed as a string. `radius` controls how far candidates can be from the center (0–4096 blocks, default 1024). Zero checks the exact column, even under water. `resource_radius` applies around **each candidate** (1–4096 blocks, default 512).

The default `summary` view includes a comparison chart. Use `map` for numbered seed results or `none` for data alone. All views return up to `limit` sites (1–12, default 5). With [`MCP_OUTPUT_IMAGES=false`](../README.md#text-and-json-only), the `map` view still returns the grid, legend and numbered markers in JSON.

![Five ranked sites with scores, block coordinates and biome colors](base-map.png)

Match `map.markers[].number` to `sites[].rank`. To inspect one candidate, pass its X and Z with the same seed, crops and calendar settings to [`plan_farm`](farming.md).

## Compare observed sites

Supply 1–16 uniquely named `locations`. Omit the seed and top-level coordinates. You can copy the `observed` object from `read_climate` into any location. Direct fields override the screenshot readings.

```json
{
  "crops": ["garlic", "wheat"],
  "resources": ["tin_bronze", "flux_rock"],
  "locations": [
    {
      "name": "Valley",
      "observed": {"z": 7548, "average_temperature_c": 13, "rainfall_mm": 265},
      "y": 72,
      "rock": "limestone",
      "ores": [{"ore": "malachite", "distance": 80}, {"ore": "cassiterite", "distance": 240}]
    },
    {
      "name": "Ridge",
      "z": 7980,
      "y": 103,
      "average_temperature_c": 11,
      "rainfall_mm": 220,
      "nearby_rocks": [{"rock": "chalk", "distance": 90}],
      "ores": []
    }
  ]
}
```

Supply annual average temperature, rainfall, Z and crop elevation `y` for a seasonal estimate. Current temperature alone cannot establish a growing season. To replace the estimate, supply 12 local `monthly_temperatures_c` values from January to December. Check `measurements` for input sources and missing readings.

Report horizontal distances in blocks. An empty `ores` or `nearby_rocks` list means you surveyed and found none. Omitted lists and unreported resources in nonempty lists leave coverage unknown. In this example the ridge scores zero for tin bronze. Omitting its `ores` would exclude that goal from its score.

## Read the ranking

| `priority` | Farming | Resources |
| --- | ---: | ---: |
| `balanced` (default) | 50% | 50% |
| `farming` | 75% | 25% |
| `resources` | 25% | 75% |

- **Farming** averages natural and managed conditions. Each crop counts equally by the percentage of sowing days that allow maturity. Managed plots assume suitable watering, support and full starting nutrients. Fruit scores affect the ranking only for a fruit-only selection.
- **Resource access** averages known goals. Accessibility starts at 100 and falls linearly to 10 at the radius. Known depth reduces it by up to 20% at 60 blocks. Out-of-range observations score zero. Check each site's `resources`, `metals` and `bronzeRoutes` for evidence.
- **Overall score** uses the available score alone if the other is unknown. Check `known_goals` before comparing sites. Ties favor more known goals, then shorter distance from the search center.

The default goals are `bronze`, `iron`, `anvil_rock` and `flux_rock`. A `resources` list replaces them. Each bronze route scores as well as its least accessible ingredient. The `bronze` goal takes the best available route.

| Route | Required metals |
| --- | --- |
| [`tin_bronze`](https://github.com/TerraFirmaGreg-Team/Modpack-Modern/blob/0.13.21/kubejs/server_scripts/tfc/recipes.metals.js#L8-L13) | Copper and tin |
| [`bismuth_bronze`](https://github.com/TerraFirmaGreg-Team/Core-Modern/blob/0.9.38/src/main/resources/data/tfc/recipes/alloy/bismuth_bronze.json) | Copper, zinc and bismuth |
| [`black_bronze`](https://github.com/TerraFirmaGreg-Team/Core-Modern/blob/0.9.38/src/main/resources/data/tfc/recipes/alloy/black_bronze.json) | Copper, gold and silver |

The response lists accepted rocks and veins under `resources` and profile references under `resource_sources`. See [TFG ore outputs](https://github.com/TerraFirmaGreg-Team/Modpack-Modern/blob/0.13.21/kubejs/startup_scripts/tfg/materials/material_modification.tfc.js) and [TFC ores](https://terrafirmacraft.github.io/Field-Guide/20/en_us/the_world/ores_and_minerals.html).

## Check coverage

Seed searches sample a grid, skip likely water and space out ranked sites. Check `coverage` for grid spacing, sampled points, rock samples and scanned deposit tiles. If `partial` is true, the search ran out of time and favors fully surveyed sites when available. Try a smaller radius.

OutCrop models TFG 0.13.8 terrain while the farming rules use 0.13.21. Verify rock exposures and ore grades in game. Narrow bands can be missed, and predicted vein centers cannot establish ore quantity or travel time.
