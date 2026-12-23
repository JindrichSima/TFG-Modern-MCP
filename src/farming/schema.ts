import { z } from 'zod/v4'

export const worldSeed = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .describe('World seed as a string, even for 64-bit numbers. Text seeds use Java conversion rules.')
export const coordinate = z.int().min(-29_999_984).max(29_999_984)
const temperature = z.number().min(-200).max(200)
const rainfall = z.number().min(0).max(500)
const percent = z.number().min(0).max(100)
const label = z.string().trim().min(1).max(80)
const selection = {
  profile: z
    .enum(['tfg', 'tfc-1.20'])
    .default('tfg')
    .describe(
      'TFG Modern 0.13.21 or TFC 1.20.x. Seed predictions use the OutCrop TFG 0.13.8 or TFC 1.20.x profile.',
    ),
  crops: z
    .array(label)
    .min(1)
    .max(64)
    .optional()
    .describe('English plant names or IDs, including fruit. Omit for all plants in the group.'),
}
const group = z.enum(['all', 'crops', 'fruit'])
const days = z.int().min(1).max(96).default(8).describe('Game calendar days per month.')
const dimension = z
  .enum(['overworld', 'nether', 'mars'])
  .default('overworld')
  .describe('Use nether for Beneath. Only requirements are available outside the overworld.')

// Only literal screen readings can enter the model. The observed current
// temperature must never substitute for an annual average.
export const observations = z.strictObject({
  average_temperature_c: temperature.optional(),
  rainfall_mm: rainfall.optional(),
  current_temperature_c: temperature.optional(),
  x: coordinate.optional(),
  z: coordinate.optional(),
  y: z.int().min(-64).max(319).optional(),
})
const field = {
  average_temperature_c: temperature
    .optional()
    .describe('Average annual temperature from Climate in degrees Celsius.'),
  rainfall_mm: rainfall.optional().describe('Annual rainfall from Climate in mm.'),
  z: coordinate.optional().describe('North/south block coordinate. Determines season strength and timing.'),
  y: z.int().min(-64).max(319).optional().describe('Elevation of the crop block, one above farmland.'),
  monthly_temperatures_c: z
    .array(temperature)
    .length(12)
    .optional()
    .describe(
      'Local January to December temperatures in Celsius, already adjusted for elevation. Replaces seasonal estimates.',
    ),
  water_distance: z
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe(
      'Horizontal distance to hydrating water. Diagonals count once. Use 0 with water_below for directly underneath, 5 for no water nearby.',
    ),
  water_below: z.boolean().optional().describe('True if the water is one block below farmland.'),
  hydration_pct: percent
    .optional()
    .describe('Measured soil hydration, overriding the estimate for this field.'),
  nutrients_pct: z
    .strictObject({ N: percent.optional(), P: percent.optional(), K: percent.optional() })
    .optional()
    .describe('Available nitrogen, phosphorus and potassium in percent.'),
  flooded: z.boolean().optional().describe('Is the crop block submerged in hydrating water?'),
  support: z.boolean().optional().describe('Is the required stick or trellis in place?'),
}
const farmInput = z.strictObject({ profile: selection.profile, days_per_month: days, ...field })
export type FarmInput = z.output<typeof farmInput>
const point = {
  ...field,
  x: coordinate.optional(),
  observed: observations
    .optional()
    .describe('Copy the observed object from read_climate here. Explicit measurements override it.'),
}
const distance = z.number().min(0).max(60_000_000)
const location = z.strictObject({
  ...point,
  name: label,
  rock: label.optional().describe('Observed surface rock.'),
  nearby_rocks: z
    .array(z.strictObject({ rock: label, distance }))
    .max(64)
    .optional(),
  ores: z
    .array(
      z.strictObject({
        ore: label,
        distance,
        x: coordinate.optional(),
        z: coordinate.optional(),
        bottomY: z.int().optional(),
        topY: z.int().optional(),
      }),
    )
    .max(100)
    .optional()
    .describe(
      'Known deposits with distance in blocks. Omit for unknown coverage. An empty list means no deposits were found.',
    ),
})
export type ManualLocation = z.output<typeof location>
export const farmSchemas = {
  get_plant_requirements: z.strictObject({
    ...selection,
    dimension,
    group: group.default('all'),
    view: z.enum(['summary', 'temperature', 'hydration', 'none']).default('summary'),
  }),
  plan_farm: z.strictObject({
    ...selection,
    ...point,
    seed: worldSeed.optional(),
    dimension,
    group: group
      .optional()
      .describe('Defaults to field crops for an unfiltered overworld plan, otherwise all.'),
    days_per_month: days,
    view: z
      .enum(['summary', 'temperature', 'climate', 'calendar', 'hydration', 'comparison', 'none'])
      .default('summary')
      .describe('PNG view. Use none for JSON only.'),
  }),
  find_base_sites: z.strictObject({
    ...selection,
    seed: worldSeed.optional(),
    x: coordinate.optional(),
    z: coordinate.optional(),
    days_per_month: days,
    locations: z
      .array(location)
      .min(1)
      .max(16)
      .optional()
      .describe('Compare named observed sites without a seed. Use instead of seed and center.'),
    radius: z
      .int()
      .min(0)
      .max(4096)
      .default(1024)
      .describe('Search radius in blocks. Zero assesses the exact seed location.'),
    resource_radius: z
      .int()
      .min(1)
      .max(4096)
      .default(512)
      .describe('Maximum distance to resources in blocks from each site.'),
    limit: z.int().min(1).max(12).default(5),
    priority: z.enum(['balanced', 'farming', 'resources']).default('balanced'),
    resources: z
      .array(label)
      .min(1)
      .max(16)
      .optional()
      .describe('Replace the default bronze, iron, anvil_rock and flux_rock goals with selected resources.'),
    view: z
      .enum(['summary', 'map', 'none'])
      .default('summary')
      .describe('Ranked comparison, numbered map for a seed search, or JSON only.'),
  }),
}
export type CatalogArgs = z.output<typeof farmSchemas.get_plant_requirements>
export type FarmArgs = z.output<typeof farmSchemas.plan_farm>
export type SiteArgs = z.output<typeof farmSchemas.find_base_sites>
