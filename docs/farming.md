# Planning a farm

Ask your MCP client to show planting windows, compare a rain-fed field with irrigated plots, or check a crop's requirements. Use English plant names or IDs in tool arguments. The calculations run locally. Only screenshot recognition uses the configured vision API.

## Start with a location

For a field you have visited, call `plan_farm` with the annual temperature and rainfall from the Climate tab, Z, and the elevation of the crop block. A seed is optional.

```json
{"average_temperature_c": 15.5, "rainfall_mm": 325, "z": -7500, "y": 64}
```

![Temperature across the year, field scores and monthly conditions for all TFG field crops](farm.png)

Here, rain supplies 39% soil hydration. Under the default assumptions, 18 of 29 crop varieties have at least one viable sowing date in the current field. The estimate rises to 29 with individually managed plots. This count includes both bell pepper colors. Their requirements match, so the chart displays them together.

Choose an input method that matches what you know.

| Available data | What to send |
| --- | --- |
| World seed | Pass `seed` as a string and both block coordinates, for example `{"seed":"-6696614430994881185","x":8073,"z":7548}`. The estimate uses surface Y plus one as crop height. |
| Annual climate | Supply `average_temperature_c` and `z` for seasonal estimates. Add `rainfall_mm` for irrigation advice. Without an elevation, the model uses Y 63. |
| Local temperatures | Supply `monthly_temperatures_c` with 12 Celsius readings, January through December. Each value applies throughout its month. Latitude and altitude corrections are skipped. Trees and palms still require an annual average. |
| Annual average only | Use `get_plant_requirements` or `plan_farm`. The latter returns requirements and `missing_inputs` until the season can be determined. |
| Multiple locations | Use [`find_base_sites`](base-sites.md) with named `locations`. |

### Read a screenshot

Call `read_climate` with `{"filename":"climate.png"}` for a file directly under `Screenshots/`, or send the image as `base64`. The configured vision model receives the image. See [privacy and image limits](../README.md#privacy-and-offline-use).

Check the returned numbers against the screen. Copy just the `observed` object into `plan_farm` or a named location. Here the screenshot lacks Z and the player corrected the rainfall.

```json
{
  "observed": {"average_temperature_c": 16, "rainfall_mm": 300, "current_temperature_c": 16},
  "z": -7500,
  "rainfall_mm": 305,
  "crops": ["wheat", "canola"]
}
```

Explicit readings take priority over screenshot readings, which take priority over seed estimates. The result records each field's origin in `input_sources`. A current temperature cannot substitute for an annual average. If a number is unreadable, enter it manually.

## Read the calendar

```json
{
  "average_temperature_c": 15.5, "rainfall_mm": 325, "z": -7500, "y": 64,
  "crops": ["garlic", "lentil", "rice", "melon", "peppers", "flax"],
  "view": "calendar"
}
```

![Sowing and harvest months in the current field and in managed plots](calendar.png)

Each month runs for `days_per_month` game days (1–96, default 8). **S** marks a month with at least one viable sowing date. **H** marks a possible harvest month. **SH** can refer to different plantings. A green month can allow growth without leaving enough time to finish a new crop. Mixed months span several conditions. A blocked plant needs a change such as flooding or support to mature.

The JSON is identical across views and available as both text and MCP `structuredContent`. Choose `summary`, `temperature`, `climate`, `calendar`, `hydration` or `comparison` for a PNG. Choose `none` for JSON alone. The server setting [`MCP_OUTPUT_IMAGES=false`](../README.md#text-and-json-only) disables attachments for every view.

- `climate.months` lists the monthly mean and estimated extremes in °C. `risk_months` flags temperatures that could exceed a crop's survival limits.
- Each plant's `natural` and `managed` results give monthly states, `planting`, `harvest` and, for viable crops, the estimated shortest and longest `growth_days`. Months use numbers 1–12. A growing period can cross the new year.
- `opportunities` counts plants with possible harvests and plants with insufficient evidence. `score` measures flexibility. A crop scores 50 when half the year's starting days allow maturity. Each crop has equal weight. The farming score averages the current and managed fields.
- Established fruit plants score by suitable days within their fruiting months. Fruit has a separate score unless only fruit is selected. Actual plant age, pollination and first harvest dates remain unknown.

## Water and nutrients

The current field defaults to rain alone, zero starting nutrients, no supports and no flooding. Managed plots assume a full starting supply of each crop's primary nutrient and appropriate water, drainage and support. This describes separate plots. All scenarios assume adequate light, space and usable soil.

```json
{
  "average_temperature_c": 15.5, "z": -7500, "rainfall_mm": 325,
  "water_distance": 3, "nutrients_pct": {"N": 35, "P": 65, "K": 20},
  "support": true, "crops": ["flax", "maize", "tomato"], "view": "hydration"
}
```

- Enter measured `hydration_pct` to override the soil estimate. Rain contributes up to 60 points. Same-level hydrating water at distances 1, 2, 3 or 4 adds 80, 60, 40 or 20 points, capped at 100. Diagonals count once. Water one block lower costs two extra blocks. Set `water_below` to true with distance 0 for water directly below farmland.
- `water_distances` lists suitable same-level distances for each soil crop. A value of 5 means rain alone suffices. An empty list means no tested distance works. Without rainfall, the model can use measured soil hydration but cannot recommend a distance.
- Use `flooded` for submerged cultivation such as rice and `support` for sticks or trellises. Trees, palms and bananas use rainfall divided by five. Irrigation cannot replace their rainfall requirement.
- `nutrient_pct_needed` gives the lowest whole percentage of the primary nutrient that allows at least one viable start with managed water and support. `nutrient_pct_to_add` gives the increase from the supplied level in percentage points. Zero means no increase is needed. A null result means insufficient data or no feasible window.

## Profiles and limits

Use `get_plant_requirements` with `group` set to `crops`, `fruit` or `all`. It defaults to all plants. The default overworld `plan_farm` shows field crops. Pass `group: "all"` for both groups or `crops` for a specific selection, including fruit. For example, `{"dimension":"nether","crops":["cassava","lavacado"],"view":"temperature"}` shows two Beneath plants.

| Profile | Dimension | Crops | Fruit | Available calculations |
| --- | --- | ---: | ---: | --- |
| `tfg` (default) | `overworld` | 29 | 28 | Requirements and seasonal estimates |
| `tfg` | `nether` (Beneath) | 5 | 4 | Requirements only |
| `tfg` | `mars` | 6 | 0 | Requirements only |
| `tfc-1.20` | `overworld` | 23 | 20 | Requirements and seasonal estimates |

The [bundled catalogue](../src/farming/data/plants.ts) uses cultivated ranges. The tool returns versioned source links, including [TFG 0.13.21 crop overrides](https://github.com/TerraFirmaGreg-Team/Modpack-Modern/blob/0.13.21/kubejs/startup_scripts/tfg/food/constants.food.js#L866-L960), [TFG Core 0.9.38](https://github.com/TerraFirmaGreg-Team/Core-Modern/tree/0.9.38/src/main/java/net/dries007/tfc/common/blocks/crop) and [TFC 1.20.x](https://github.com/TerraFirmaCraft/TerraFirmaCraft/tree/b158c9c968cad7afb99cea2c937b301ff275e2e6/src/main/resources/data/tfc/tfc/climate_ranges). Survival tolerance permits a pause outside a growth range. Long pauses can exhaust the crop's lifetime.

Estimates use default climate settings and one-day growth steps at expected temperatures. Weather and random ticks can change harvest dates. Seasonal variation depends on the profile, Z and elevation. See [crop growth](https://github.com/TerraFirmaGreg-Team/Core-Modern/blob/0.9.38/src/main/java/net/dries007/tfc/common/blocks/crop/CropHelpers.java) and [soil hydration](https://github.com/TerraFirmaGreg-Team/Core-Modern/blob/0.9.38/src/main/java/net/dries007/tfc/common/blocks/soil/FarmlandBlock.java).

The TFG profile assumes the [climate backport](https://github.com/TerraFirmaGreg-Team/Core-Modern/blob/0.9.38/src/main/java/su/terrafirmagreg/core/mixins/common/tfc/OverworldClimateModelMixin.java) used by [new worlds](https://github.com/TerraFirmaGreg-Team/Core-Modern/blob/0.9.38/src/main/java/su/terrafirmagreg/core/common/event/WorldgenVersionEvents.java). The TFG seed model uses OutCrop 0.13.8. Prefer measured climate values for a 0.13.21 world. For an older save or a custom climate scale, supply local monthly temperatures.
