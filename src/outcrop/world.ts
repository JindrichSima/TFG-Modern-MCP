import '../../Data/outcropmap/src/worldgen/profiles'
import { getProfile, createGenerator } from '../../Data/outcropmap/src/worldgen/registry'
import {
  markerConfidence,
  veinFilterId,
  type DepositFeature,
  type WorldGenerator,
} from '../../Data/outcropmap/src/worldgen/api/types'
import { seedFromString } from '../../Data/outcropmap/src/core/random/seed'
import { tfgStructureSets } from '../../Data/outcropmap/src/worldgen/tfg/structures'
import { compileFilterMatcher } from '../../Data/outcropmap/src/layers/filter'
import beneath from '../../Data/outcropmap/src/data/tfg/rock-layers-beneath.json'
import type { PointArgs, AreaArgs } from './index'

export class InputError extends Error {}

// Keep only the active world's generator in RAM. Its internal caches make
// repeated lookups much faster. Do not copy the seed to output or storage.
let active: WorldGenerator | undefined
export function world(a: PointArgs) {
  const descriptor = getProfile(a.profile)
  if (!descriptor.dimensions.includes(a.dimension))
    throw new InputError('The TFC 1.20.x profile only supports the overworld.')
  const seed = seedFromString(a.seed)
  if (!active || active.profile.id !== a.profile || active.dimension !== a.dimension || active.seed !== seed)
    active = createGenerator(a.profile, { seed, dimension: a.dimension })
  return active
}

export function metadata(g: WorldGenerator) {
  const caveats = ['Estimates assume default world generation settings and exclude in-game changes.']
  if (g.dimension === 'overworld')
    caveats.push('Terrain elevation and depth below the surface are approximate.')
  else if (g.dimension === 'nether')
    caveats.push('Beneath has a ceiling at Y 208. Biomes are sampled at Y 195. TFC climate does not apply.')
  else
    caveats.push(
      'Planets lack terrain, rock and TFC climate models. Surrounding rock and depth below the surface cannot be verified.',
    )
  return {
    source: 'OutCrop',
    profile: g.profile.id,
    version: g.profile.label,
    minecraft: g.profile.mcVersion,
    dimension: g.dimension,
    approximate: true,
    caveats,
  }
}

export function environment(g: WorldGenerator, x: number, z: number) {
  const { biome, climate, rocks, surfaceY, terrain, chunkX, chunkZ } = g.probe(x, z)
  return {
    x,
    z,
    chunkX,
    chunkZ,
    biome,
    surfaceY,
    rocks,
    climate:
      g.dimension === 'overworld' && climate
        ? { temperature_c: climate.temperature, rainfall_mm: climate.rainfall }
        : null,
    terrain: terrain && {
      land: terrain.land,
      island: terrain.island,
      mountain: terrain.mountain,
      coastalMountain: terrain.coastalMountain,
    },
  }
}

export function probe(g: WorldGenerator, a: PointArgs) {
  return { ...metadata(g), ...environment(g, a.x, a.z) }
}

export function biomeIds(g: WorldGenerator) {
  return g.profile.dimensionBiomeIds?.[g.dimension] ?? Object.keys(g.profile.biomePalette ?? {})
}

export function rockIds(g: WorldGenerator): string[] {
  return g.dimension === 'nether'
    ? [
        ...new Set([
          ...beneath.bottom,
          ...beneath.layers.flatMap((layer) => layer.entries.map((pair) => pair[0]!)),
        ]),
      ]
    : Object.keys(g.profile.rockPalette ?? {})
}

const normal = (s: string) => s.toLowerCase().replace(/\s+/g, '_')
const short = (s: string) => s.slice(Math.max(s.lastIndexOf(':'), s.lastIndexOf('/')) + 1)
const matches = (id: string, key: string) => id === key || short(id) === key

function oreIds(g: WorldGenerator, term: string) {
  if (g.dimension === 'glacio') throw new InputError('Deposit data is unavailable for Glacio.')
  const item = normal(term)
  const key = (item.match(/^tfc:ore\/([^/]+)/)?.[1] ?? short(item)).replace(/^kaolin_disc$/, 'kaolin')
  const ids = g.profile.dimensionDepositOres?.[g.dimension] ?? g.profile.depositOres ?? []
  // A specific vein wins over a same-named ore grade. TFC records grades
  // separately, whereas TFG usually records a bare material.
  if (ids.includes(key)) return [key]
  const ores = ids.filter(
    (id) =>
      id === 'surface_' + key ||
      g.profile.depositYields?.[id]?.some((material) => {
        const bare = material.replace(/^(poor|normal|rich)_/, '').replace(/_deposit$/, '')
        return material === key || bare === key || bare === 'native_' + key
      }),
  )
  // An empty array tells OutCrop to generate every vein. Never broaden a failed lookup.
  if (!ores.length)
    throw new InputError(
      'OutCrop cannot predict this vein or material in this dimension. Use an English ID from the catalog.',
    )
  return ores
}

function structureIds(g: WorldGenerator, term: string) {
  const sets = g.profile.id === 'tfg' ? tfgStructureSets(g.dimension).filter((s) => s.structures.length) : []
  if (!sets.length)
    throw new InputError(
      'Structure searches require TFG and one of the overworld, nether or moon dimensions.',
    )
  const key = normal(term)
  const ids = new Set(
    sets.flatMap((set) => {
      if (key === '*' || matches(set.id, key) || (key === 'village' && set.id.endsWith('_village')))
        return set.structures
      return set.structures.filter((id) => matches(id, key))
    }),
  )
  if (!ids.size)
    throw new InputError(
      'Unknown structure. Choose an ID from the groups ' + sets.map((s) => s.id).join(', ') + '.',
    )
  return ids
}

function filters(g: WorldGenerator, a: AreaArgs) {
  if (Math.max(Math.abs(a.x), Math.abs(a.z)) + a.radius > 29_999_984)
    throw new InputError('The search area crosses the world border. Reduce the radius.')
  if (a.ore && a.structure) throw new InputError('Search for deposits and structures separately.')
  const climate = [a.min_temperature, a.max_temperature, a.min_rainfall, a.max_rainfall].some(
    (v) => v !== undefined,
  )
  if (climate && g.dimension !== 'overworld')
    throw new InputError('TFC climate is only available in the overworld.')
  if (
    (a.min_temperature ?? -Infinity) > (a.max_temperature ?? Infinity) ||
    (a.min_rainfall ?? 0) > (a.max_rainfall ?? Infinity)
  )
    throw new InputError('The minimum cannot exceed the maximum.')
  if (a.rock && !['overworld', 'nether'].includes(g.dimension))
    throw new InputError('Planets have no rock model.')
  const rock = a.rock && short(normal(a.rock))
  if (rock && !rockIds(g).includes(rock))
    throw new InputError('Unknown rock. Use a rock ID from the selected dimension.')
  const biomes = a.biome ? biomeIds(g).filter((id) => matches(id, normal(a.biome!))) : []
  if (a.biome && !biomes.length)
    throw new InputError('Unknown biome. Use a biome ID from the selected dimension.')
  const matchesSite = compileFilterMatcher({
    rocks: rock ? [rock] : [],
    rockMatch: 'top',
    biomes,
    tempMin: a.min_temperature ?? null,
    tempMax: a.max_temperature ?? null,
    rainMin: a.min_rainfall ?? null,
    rainMax: a.max_rainfall ?? null,
  })
  return {
    ores: a.ore ? oreIds(g, a.ore) : undefined,
    structures: a.structure ? structureIds(g, a.structure) : undefined,
    hasSite: !!(a.biome || a.rock || climate),
    accepts(x: number, z: number) {
      // The visible rock is skewed relative to the abstract top of the stack.
      const stack = rock ? g.rocks(x, z) : null
      return matchesSite(
        stack && { ...stack, top: stack.surface ?? stack.top },
        climate ? g.climate(x, z) : null,
        a.biome ? g.biome(x, z) : null,
      )
    },
  }
}

type XY = { x: number; z: number }
type Candidate = XY & {
  id: string
  name: string
  kind: 'deposit' | 'structure' | 'location'
  [key: string]: unknown
}
export type Marker = Candidate & { number: number; distance: number }
const distance = (a: XY, b: XY) => Math.hypot(a.x - b.x, a.z - b.z)

export function deposit(g: WorldGenerator, d: DepositFeature) {
  const key = veinFilterId(d.ore)
  return {
    id: d.id,
    x: d.x,
    z: d.z,
    name: key,
    kind: 'deposit',
    ore: d.ore,
    shape: d.shape,
    bottomY: d.bottomY,
    topY: d.topY,
    surfaceY: d.surfaceY,
    depthBelowSurface: d.depthBelowSurface,
    produces: g.profile.depositYields?.[key] ?? d.produces,
    confidence: markerConfidence(
      g.profile.depositReliability,
      g.dimension === 'overworld' ? g.profile.depositDepthReliability : undefined,
      key,
      d.depthBelowSurface,
    ),
  } satisfies Candidate
}

// Enumerate non-overlapping chunks in order of their minimum distance from
// the origin. A marker can move away from its generating chunk, so include a
// halo for discs and accept only markers whose centres belong to this tile.
export function tiles(a: XY & { radius: number }, size = 256) {
  const boxes = []
  for (let x = Math.floor((a.x - a.radius) / size) * size; x <= a.x + a.radius; x += size) {
    for (let z = Math.floor((a.z - a.radius) / size) * size; z <= a.z + a.radius; z += size) {
      const maxX = x + size - 1,
        maxZ = z + size - 1
      const minDistance = Math.hypot(Math.max(0, x - a.x, a.x - maxX), Math.max(0, z - a.z, a.z - maxZ))
      if (minDistance <= a.radius) boxes.push({ minX: x, minZ: z, maxX, maxZ, minDistance })
    }
  }
  return boxes.sort((a, b) => a.minDistance - b.minDistance)
}

function searchFeatures(g: WorldGenerator, a: AreaArgs, f: ReturnType<typeof filters>, deadline: number) {
  const found: Candidate[] = []
  const boxes = tiles(a)
  let scanned = 0,
    partial = false
  for (const box of boxes) {
    if (found.length === a.limit && distance(a, found[a.limit - 1]!) < box.minDistance) break
    if (performance.now() > deadline) {
      partial = true
      break
    }
    const pad = f.ores ? 64 : 0
    const features = g.features(
      {
        minX: box.minX - pad,
        minZ: box.minZ - pad,
        maxX: box.maxX + pad,
        maxZ: box.maxZ + pad,
      },
      [f.ores ? 'deposits' : 'structures'],
      f.ores,
    )
    scanned++
    const keep = ({ x, z }: XY) =>
      x >= box.minX &&
      x <= box.maxX &&
      z >= box.minZ &&
      z <= box.maxZ &&
      distance(a, { x, z }) <= a.radius &&
      f.accepts(x, z)
    for (const d of features.deposits) if (keep(d)) found.push(deposit(g, d))
    for (const s of features.structures)
      if (f.structures?.has(s.type) && keep(s)) {
        found.push({ ...s, name: short(s.type), kind: 'structure' })
      }
    found.sort((left, right) => distance(a, left) - distance(a, right) || left.id.localeCompare(right.id))
    if (found.length > a.limit) found.length = a.limit
  }
  return { found, partial, coverage: { scanned_tiles: scanned, total_tiles: boxes.length, tile_blocks: 256 } }
}

function searchSites(g: WorldGenerator, a: AreaArgs, f: ReturnType<typeof filters>, deadline: number) {
  const step = Math.max(1, 2 ** Math.ceil(Math.log2(a.radius / 64)))
  const separation = Math.max(step, Math.floor(a.radius / 8))
  const points: XY[] = []
  const reach = Math.floor(a.radius / step) * step
  for (let dz = -reach; dz <= reach; dz += step)
    for (let dx = -reach; dx <= reach; dx += step)
      if (Math.hypot(dx, dz) <= a.radius) points.push({ x: a.x + dx, z: a.z + dz })
  points.sort((l, r) => distance(a, l) - distance(a, r))
  const found: Candidate[] = []
  let partial = false,
    scanned = 0
  for (const p of points) {
    if (performance.now() > deadline) {
      partial = true
      break
    }
    if (found.some((previous) => distance(p, previous) < separation)) continue
    scanned++
    if (!f.accepts(p.x, p.z)) continue
    const data = environment(g, p.x, p.z)
    found.push({
      ...data,
      id: 'site@' + p.x + ',' + p.z,
      name: short(data.biome ?? 'site'),
      kind: 'location',
    })
    if (found.length >= a.limit) break
  }
  return { found, partial, coverage: { sampled_points: scanned, step, separation } }
}

export function nearby(g: WorldGenerator, a: AreaArgs, deadline: number, map = false) {
  const f = filters(g, a)
  const info = metadata(g)
  const center = { x: a.x, z: a.z }
  if (!f.ores && !f.structures && !f.hasSite) {
    if (!map) throw new InputError('Select a deposit, structure, biome, rock or climate condition.')
    return { ...info, center, radius: a.radius, partial: false, markers: [] as Marker[] }
  }
  const { found, partial, coverage } =
    f.ores || f.structures ? searchFeatures(g, a, f, deadline) : searchSites(g, a, f, deadline)
  if (partial) info.caveats.push('The time limit cut the search short. Closer matches may exist.')
  if (f.ores)
    info.caveats.push(
      'Centers and Y ranges indicate possible deposits. Exact block positions and exposure can vary. Confidence is an empirical estimate. A null value means insufficient data.',
    )
  else if (f.structures)
    info.caveats.push('Each marker shows the center of the starting chunk of a possible structure.')
  else
    info.caveats.push(
      'The search samples a grid. The grid step and minimum distance between results are in blocks. Narrow bands may be missed.',
    )
  const markers: Marker[] = found.map((item, i) => ({
    ...item,
    number: i + 1,
    distance: Math.round(distance(a, item) * 10) / 10,
  }))
  return { ...info, center, radius: a.radius, partial, coverage, markers, resolved_veins: f.ores }
}
