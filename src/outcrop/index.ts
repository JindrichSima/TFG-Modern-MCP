import { resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { z } from 'zod/v4'
import { imageOutputEnabled } from '../config'
import { coordinate, farmSchemas, worldSeed as seed } from '../farming/schema'

const profile = z
  .enum(['tfg', 'tfc-1.20'])
  .default('tfg')
  .describe('TFG Modern 0.13.8 or TFC 1.20.x for Minecraft 1.20.1.')
const id = z.string().trim().min(1).max(160)
const work = z.int().min(0).max(149)
const point = z.strictObject({
  profile,
  seed,
  dimension: z
    .enum(['overworld', 'nether', 'moon', 'mars', 'venus', 'glacio'])
    .default('overworld')
    .describe('In TFG, nether means Beneath. TFC supports only overworld.'),
  x: coordinate,
  z: coordinate,
})
const area = point.extend({
  radius: z.int().min(1).max(4096).default(512).describe('Search radius in blocks from X, Z.'),
  limit: z.int().min(1).max(12).default(5),
  ore: id
    .optional()
    .describe(
      'English material name or vein ID, e.g. silver, kaolin, deep_galena. Cannot be combined with structure.',
    ),
  structure: id.optional().describe('Structure ID, group such as village, or * for all TFG structures.'),
  biome: id.optional().describe('Biome ID or its last component, e.g. tfg:earth/canyons or canyons.'),
  rock: id.optional().describe('Surface rock, e.g. basalt.'),
  min_temperature: z.number().optional().describe('Minimum average temperature in °C.'),
  max_temperature: z.number().optional().describe('Maximum average temperature in °C.'),
  min_rainfall: z.number().min(0).optional().describe('Minimum annual rainfall in mm.'),
  max_rainfall: z.number().min(0).optional().describe('Maximum annual rainfall in mm.'),
})
const schemas = {
  ...farmSchemas,
  solve_anvil: z.strictObject({
    profile,
    recipe: id.optional().describe('Recipe key or full ID, e.g. tfc:anvil/steel_saw_blade.'),
    rules: z
      .array(
        z
          .string()
          .regex(
            /^(?:hit(?:_light|_medium|_hard)?|draw|punch|bend|upset|shrink)_(?:last|second_last|third_last|any|not_last)$/,
          ),
      )
      .max(3)
      .optional()
      .describe('Custom rules in place of a recipe, e.g. punch_last, bend_not_last, draw_not_last.'),
    start: work.default(0),
    target: work.optional().describe('Exact target value shown on the anvil.'),
    seed: seed.optional(),
  }),
  probe_world: point,
  find_nearby: area,
  render_map: area.extend({
    layer: z.enum(['biome', 'rock', 'temperature', 'rainfall', 'terrain']).default('biome'),
  }),
}
type Tool = keyof typeof schemas
export type AnvilArgs = z.output<typeof schemas.solve_anvil>
export type PointArgs = z.output<typeof point>
export type AreaArgs = z.output<typeof area>
export type MapArgs = z.output<typeof schemas.render_map>
export type Operation = Tool | 'guides'
type ToolResult = { data: any; image?: { data: string; mimeType: string } }
type Guide = { id: string; markdown: string }

const descriptions: Record<Tool, string> = {
  get_plant_requirements:
    'Look up planting temperature, hydration, nutrients, support and fruit seasons. Use English plant names or IDs. Includes TFG Beneath and Mars requirements.',
  plan_farm:
    'Compare outdoor cultivation with a managed field. Returns monthly climate, planting and harvest estimates, irrigation and nutrients as JSON with optional charts. Supply a seed and X/Z, measured annual temperature and Z, or 12 local temperatures. Pass read_climate readings as observed. Ask the user for missing_inputs before inferring seasons.',
  find_base_sites:
    'Rank overworld sites by farming and nearby resources. Supply a seed with center X/Z or named observations. Radius 0 checks one seed site. Use view map for a numbered seed map. Report any partial coverage. Use plan_farm for the chosen site to explain water, nutrients and sowing dates.',
  solve_anvil:
    'Finds the shortest anvil sequence and shows the work value after each action. Supply a recipe with either a target or a seed. Custom rules require an exact target.',
  probe_world:
    'Locally estimates biome, climate, rock layers and elevation at the given seed and block coordinates. Assumes default world generation settings.',
  find_nearby:
    'Finds the nearest predicted deposits or structures, or matching sites on a sampled grid. Supply at least one filter. All environmental conditions must hold at the same location.',
  render_map:
    'Returns JSON with center readings (center), marker readings (markerReadings) and layer samples (grid.values, rows by grid.z and columns by grid.x). Includes a north-up PNG map when image output is enabled. Use probe_world for other coordinates. Optional filters add numbered results from find_nearby.',
}

// A generator has a sizeable mutable cache. Run one request at a time outside
// the MCP event loop and terminate a stuck computation even if it never yields.
let worker: Worker | undefined
let pending = 0
let generation = 0
let tail = Promise.resolve()

async function execute<T>(op: Operation, args: unknown): Promise<T> {
  const thread = (worker ??= new Worker(resolve('dist/outcrop-worker.cjs'), {
    env: { XDG_CACHE_HOME: process.env.XDG_CACHE_HOME, MCP_OUTPUT_IMAGES: String(imageOutputEnabled) },
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 640 },
  }))
  thread.ref()
  return new Promise<T>((accept, reject) => {
    const timer = setTimeout(() => {
      if (worker === thread) worker = undefined
      void thread.terminate()
      finish(new Error('OutCrop timed out after 25 seconds. Reduce the radius or narrow the filter.'))
    }, 25_000)
    function finish(error?: Error, value?: T) {
      clearTimeout(timer)
      thread.off('message', message).off('error', failed).off('exit', failed)
      thread.unref()
      if (error) reject(error)
      else accept(value!)
    }
    function failed() {
      if (thread === worker) worker = undefined
      finish(new Error('The OutCrop calculation was interrupted.'))
    }
    function message(reply: { result?: T; error?: string }) {
      finish(reply.error ? new Error(reply.error) : undefined, reply.result)
    }
    thread.once('message', message).once('error', failed).once('exit', failed)
    thread.postMessage({ op, args })
  })
}

async function request<T>(op: Operation, args: unknown): Promise<T> {
  if (pending >= 6) throw new Error('The OutCrop queue is full. Try again later.')
  pending++
  const current = generation
  const job = tail.then(async () => {
    if (current !== generation) throw new Error('OutCrop was stopped.')
    return execute<T>(op, args)
  })
  tail = job.then(
    () => {},
    () => {},
  )
  try {
    return await job
  } finally {
    pending--
  }
}

export const outcropTools = (Object.keys(schemas) as Tool[]).map((name) => ({
  name,
  description: descriptions[name],
  schema: schemas[name] as z.ZodObject<any>,
  async run(args: unknown): Promise<ToolResult> {
    return request<ToolResult>(name, schemas[name].parse(args))
  },
}))

export const getGuides = (): Promise<Guide[]> => request<Guide[]>('guides', {})

export async function closeWorkers() {
  generation++
  const old = worker
  worker = undefined
  await old?.terminate()
}
