import { getProfile } from '../../Data/outcropmap/src/worldgen/registry'
import type { WorldGenerator } from '../../Data/outcropmap/src/worldgen/api/types'
import { deposit, InputError, tiles } from '../outcrop/world'
import type { ManualLocation, SiteArgs } from './schema'

// Source tags refer to types of rock, not guaranteed loose rocks or anvils.
const rockGroups = {
  anvil_rock: ['granite', 'diorite', 'gabbro', 'rhyolite', 'basalt', 'andesite', 'dacite'],
  flux_rock: ['limestone', 'dolomite', 'chalk', 'marble'],
}
const routes = {
  tin_bronze: ['copper', 'tin'],
  bismuth_bronze: ['copper', 'zinc', 'bismuth'],
  black_bronze: ['copper', 'gold', 'silver'],
}
const defaults = ['bronze', 'iron', 'anvil_rock', 'flux_rock']

// Direct early metal outputs only. A matching substring, advanced processing
// byproduct or chemical formula is not evidence that an ore yields this metal.
function metalSources(tfg: boolean): Record<string, string[]> {
  return {
    copper: tfg
      ? ['copper', 'native_copper', 'malachite', 'tetrahedrite', 'chalcopyrite', 'chalcocite', 'bornite']
      : ['native_copper', 'malachite', 'tetrahedrite'],
    tin: tfg ? ['tin', 'cassiterite', 'cassiterite_sand'] : ['cassiterite'],
    bismuth: tfg ? ['bismuth'] : ['bismuthinite'],
    zinc: ['sphalerite'],
    silver: tfg ? ['silver', 'native_silver'] : ['native_silver'],
    gold: tfg ? ['gold', 'native_gold'] : ['native_gold'],
    iron: tfg
      ? [
          'hematite',
          'magnetite',
          'yellow_limonite',
          'limonite',
          'goethite',
          'pyrite',
          'vanadium_magnetite',
          'basaltic_mineral_sand',
          'granitic_mineral_sand',
        ]
      : ['hematite', 'magnetite', 'limonite'],
  }
}

function normal(s: string) {
  const key = s
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  return (
    key.match(/^tfc:ore\/([^/]+)/)?.[1] ?? key.slice(Math.max(key.lastIndexOf(':'), key.lastIndexOf('/')) + 1)
  )
}
const material = (s: string) =>
  normal(s)
    .replace(/^(poor|normal|rich)_/, '')
    .replace(/_deposit$/, '')
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
const round = (n: number) => Math.round(n * 10) / 10
type Point = { x: number; z: number }
type Evidence = {
  source: 'observed_ore' | 'observed_rock' | 'outcrop_vein' | 'outcrop_rock'
  resource: string
  distance: number
  x?: number
  z?: number
  id?: string
  bottomY?: number
  topY?: number
  depthBelowSurface?: number | null
  confidence?: number | null
}
type Result = {
  status: 'found' | 'not_found' | 'unknown' | 'out_of_range'
  score: number | null
  evidence?: Evidence
  route?: string
}
type Target = { id: string; kind: 'rock' | 'ore'; matches: Set<string>; veins: Set<string> }

export function resourcePlan(a: SiteArgs) {
  const tfg = a.profile === 'tfg'
  const profile = getProfile(a.profile)
  const veins = profile.dimensionDepositOres?.overworld ?? profile.depositOres ?? []
  const sources = metalSources(tfg)
  const requested = [...new Set((a.resources ?? defaults).map(normal))]
  const options = Object.entries(routes).filter(
    ([id]) => requested.includes('bronze') || requested.includes(id),
  )
  const ingredients = new Set(options.flatMap(([, metals]) => metals))
  const ids = new Set([
    ...requested.filter((id) => id !== 'bronze' && !Object.hasOwn(routes, id)),
    ...ingredients,
  ])
  const targets: Target[] = []
  for (const id of ids) {
    const rock = Object.hasOwn(rockGroups, id)
      ? rockGroups[id as keyof typeof rockGroups]
      : Object.hasOwn(profile.rockPalette ?? {}, id)
        ? [id]
        : undefined
    if (rock) {
      targets.push({ id, kind: 'rock', matches: new Set(rock), veins: new Set() })
      continue
    }
    const names = new Set(Object.hasOwn(sources, id) ? sources[id] : [id])
    // The field guide calls native metals by their TFC names. TFG vein
    // yields use the plain material ID, distinct from other metal-bearing ores.
    if (tfg && /^native_(copper|silver|gold)$/.test(id)) names.add(id.slice(7))
    const keys = veins.filter(
      (k) => k === id || profile.depositYields?.[k]?.some((v) => names.has(material(v))),
    )
    if (!keys.length && !a.locations)
      throw new InputError(
        'Unsupported overworld resource "' +
          id +
          '". Use a surface rock, a vein ID or a material for this profile.',
      )
    names.add(id)
    targets.push({ id, kind: 'ore', matches: names, veins: new Set(keys) })
  }
  const lookup = new Map<string, string[]>()
  for (const target of targets)
    for (const key of target.kind === 'rock' ? target.matches : target.veins) {
      lookup.set(key, [...(lookup.get(key) ?? []), target.id])
    }
  const oreIds = [...new Set(targets.flatMap((t) => [...t.veins]))]
  const hasRocks = targets.some((t) => t.kind === 'rock')
  const repo = tfg ? 'TerraFirmaGreg-Team/Core-Modern/0.9.38' : 'TerraFirmaCraft/TerraFirmaCraft/v3.2.25'
  const data = 'https://raw.githubusercontent.com/' + repo + '/src/main/resources/data/tfc/'
  const pack = 'https://raw.githubusercontent.com/TerraFirmaGreg-Team/Modpack-Modern/0.13.21/kubejs/'
  return {
    requested,
    targets,
    lookup,
    options,
    ingredients,
    oreIds,
    hasRocks,
    summary: targets.map((t) => ({
      resource: t.id,
      kind: t.kind,
      sources: [...t.matches],
      ...(t.kind === 'ore' ? { veins: [...t.veins] } : {}),
    })),
    references: [
      ...options.map(([id]) =>
        id === 'tin_bronze' && tfg
          ? pack + 'server_scripts/tfc/recipes.metals.js'
          : data + 'recipes/alloy/' + (id === 'tin_bronze' ? 'bronze' : id) + '.json',
      ),
      ...(hasRocks ? [data + 'tags/blocks/rock_anvils.json', data + 'tags/items/fluxstone.json'] : []),
      ...(oreIds.length
        ? [
            tfg
              ? pack + 'startup_scripts/tfg/materials/material_modification.tfc.js'
              : 'https://terrafirmacraft.github.io/Field-Guide/20/en_us/the_world/ores_and_minerals.html',
          ]
        : []),
    ],
  }
}
type Plan = ReturnType<typeof resourcePlan>

// A vein center may be offset from its generating chunk. Keep a margin
// around each candidate but avoid expensive queries under remote oceans.
const halo = 64
function surveyTiles(center: Point, candidates: Point[], a: SiteArgs) {
  const radius = a.resource_radius + halo
  const outer = a.radius + radius
  return tiles({ ...center, radius: outer }, 384).flatMap((box) => {
    let minX = Infinity,
      minZ = Infinity,
      maxX = -Infinity,
      maxZ = -Infinity
    for (const point of candidates) {
      const dx = Math.max(0, box.minX - point.x, point.x - box.maxX)
      const dz = Math.max(0, box.minZ - point.z, point.z - box.maxZ)
      if (dx * dx + dz * dz > radius * radius) continue
      const w = Math.ceil(Math.sqrt(radius * radius - dz * dz))
      const h = Math.ceil(Math.sqrt(radius * radius - dx * dx))
      minX = Math.min(minX, point.x - w)
      maxX = Math.max(maxX, point.x + w)
      minZ = Math.min(minZ, point.z - h)
      maxZ = Math.max(maxZ, point.z + h)
    }
    return minX === Infinity
      ? []
      : [
          {
            minX: Math.max(minX, box.minX),
            minZ: Math.max(minZ, box.minZ),
            maxX: Math.min(maxX, box.maxX),
            maxZ: Math.min(maxZ, box.maxZ),
          },
        ]
  })
}

type Sample = Omit<Evidence, 'distance'> & Point
export function survey(
  g: WorldGenerator,
  center: Point,
  candidates: Point[],
  a: SiteArgs,
  plan: Plan,
  deadline: number,
) {
  const reach = a.radius + a.resource_radius
  const samples = new Map<string, Sample[]>()
  function record(sample: Sample) {
    for (const id of plan.lookup.get(sample.resource) ?? []) {
      let list = samples.get(id)
      if (!list) samples.set(id, (list = []))
      list.push(sample)
    }
  }
  // Sample visible rock on a bounded grid. Each candidate's own column is
  // checked separately, even if it falls between grid points.
  const rockStep = Math.ceil(reach / 64)
  let rockPoints = 0,
    rockComplete = true
  if (plan.hasRocks) {
    outer: for (let dz = -Math.floor(reach / rockStep) * rockStep; dz <= reach; dz += rockStep) {
      for (let dx = -Math.floor(reach / rockStep) * rockStep; dx <= reach; dx += rockStep) {
        if (performance.now() > deadline) {
          rockComplete = false
          break outer
        }
        if (dx * dx + dz * dz > reach * reach) continue
        const x = center.x + dx,
          z = center.z + dz
        const rock = g.rocks(x, z)
        if (rock) record({ source: 'outcrop_rock', resource: rock.surface ?? rock.top, x, z })
        rockPoints++
      }
    }
  }
  // One shared pass over all requested veins. Include a halo for disc
  // centers offset from their generating chunks. Cluster queries overlap.
  const boxes = plan.oreIds.length ? surveyTiles(center, candidates, a) : []
  const seen = new Set<string>()
  let scanned = 0
  for (const box of boxes) {
    if (performance.now() > deadline) break
    for (const d of g.features(box, ['deposits'], plan.oreIds).deposits) {
      if (seen.has(d.id) || distance(d, center) > reach) continue
      seen.add(d.id)
      const { id, x, z, name, topY, bottomY, depthBelowSurface, confidence } = deposit(g, d)
      record({
        source: 'outcrop_vein',
        resource: name,
        id,
        x,
        z,
        topY,
        bottomY,
        depthBelowSurface,
        confidence,
      })
    }
    scanned++
  }
  const unscanned = boxes.slice(scanned)
  return {
    partial: !rockComplete || scanned < boxes.length,
    coverage: {
      rock_step: plan.hasRocks ? rockStep : null,
      rock_samples: rockPoints,
      rock_complete: rockComplete,
      scanned_tiles: scanned,
      total_tiles: boxes.length,
      unique_deposits: seen.size,
    },
    evaluate(point: Point, rock: string | null) {
      const oreComplete = !unscanned.some((box) => {
        const dx = Math.max(0, box.minX - point.x, point.x - box.maxX)
        const dz = Math.max(0, box.minZ - point.z, point.z - box.maxZ)
        return dx * dx + dz * dz <= (a.resource_radius + halo) ** 2
      })
      const result = new Map<string, Result>()
      for (const t of plan.targets) {
        const complete = t.kind === 'rock' ? rockComplete : oreComplete
        let best: Result = complete ? { status: 'not_found', score: 0 } : { status: 'unknown', score: null }
        if (t.kind === 'rock' && rock && t.matches.has(rock)) {
          best = {
            status: 'found',
            score: 100,
            evidence: { ...point, distance: 0, resource: rock, source: 'outcrop_rock' },
          }
        } else
          for (const sample of samples.get(t.id) ?? []) {
            if (
              Math.abs(sample.x - point.x) > a.resource_radius ||
              Math.abs(sample.z - point.z) > a.resource_radius
            )
              continue
            const d = distance(sample, point)
            if (d <= a.resource_radius) best = consider(best, sample, d, a.resource_radius)
          }
        result.set(t.id, best)
      }
      return combine(plan, result, oreComplete && rockComplete)
    },
  }
}

function consider(current: Result, sample: Omit<Evidence, 'distance'>, d: number, radius: number): Result {
  if (d > radius) {
    if (current.status === 'found' || d >= (current.evidence?.distance ?? Infinity)) return current
    return { status: 'out_of_range', score: 0, evidence: { ...sample, distance: round(d) } }
  }
  const depth = Math.max(0, sample.depthBelowSurface ?? 0)
  const score = round((100 - (90 * d) / radius) * (1 - Math.min(0.2, depth / 300)))
  if (
    current.score !== null &&
    (current.score > score || (current.score === score && (current.evidence?.distance ?? Infinity) <= d))
  )
    return current
  return { status: 'found', score, evidence: { ...sample, distance: round(d) } }
}

export function observedResources(p: ManualLocation, a: SiteArgs, plan: Plan) {
  const result = new Map<string, Result>()
  for (const t of plan.targets) {
    const empty = t.kind === 'rock' ? p.nearby_rocks?.length === 0 : p.ores?.length === 0
    let best: Result = empty ? { status: 'not_found', score: 0 } : { status: 'unknown', score: null }
    if (t.kind === 'rock') {
      const rocks = [...(p.rock ? [{ rock: p.rock, distance: 0 }] : []), ...(p.nearby_rocks ?? [])]
      for (const r of rocks)
        if (t.matches.has(normal(r.rock)))
          best = consider(best, { source: 'observed_rock', resource: r.rock }, r.distance, a.resource_radius)
    } else {
      for (const { ore, distance, ...details } of p.ores ?? []) {
        const key = normal(ore)
        if (t.veins.has(key) || t.matches.has(key) || t.matches.has(material(key)))
          best = consider(
            best,
            { source: 'observed_ore', resource: ore, ...details },
            distance,
            a.resource_radius,
          )
      }
    }
    result.set(t.id, best)
  }
  return combine(
    plan,
    result,
    [...result.values()].every((r) => r.score !== null),
  )
}

function combine(plan: Plan, result: Map<string, Result>, complete: boolean) {
  const bronzeRoutes: Record<string, Result> = {}
  for (const [name, metals] of plan.options) {
    const parts = metals.map((m) => result.get(m)!)
    const missing = parts.some((p) => p.score === 0)
    const unknown = parts.some((p) => p.score === null)
    const route: Result = missing
      ? { status: 'not_found', score: 0 }
      : unknown
        ? { status: 'unknown', score: null }
        : { status: 'found', score: Math.min(...parts.map((p) => p.score!)), route: name }
    result.set(name, route)
    bronzeRoutes[name] = route
  }
  if (plan.requested.includes('bronze')) {
    const ranked = Object.values(bronzeRoutes).sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    // Missing data on one route can still leave bronze possible even
    // when a surveyed alternative definitely lacks an ingredient.
    const best =
      ranked.find((r) => r.status === 'found') ?? ranked.find((r) => r.status === 'unknown') ?? ranked[0]!
    result.set('bronze', best)
  }
  const resources = Object.fromEntries(plan.requested.map((id) => [id, result.get(id)!]))
  const inputs = Object.fromEntries([...plan.ingredients].map((id) => [id, result.get(id)!]))
  const known = Object.values(resources).flatMap((r) => (r.score === null ? [] : [r.score]))
  return {
    resources,
    bronzeRoutes,
    inputs,
    complete,
    knownGoals: known.length,
    score: known.length ? round(known.reduce((sum, n) => sum + n, 0) / known.length) : null,
  }
}
