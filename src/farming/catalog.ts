import { InputError } from '../outcrop/world'
import { tfc, tfg, type Plant } from './data/plants'

export type { Plant }
type Profile = 'tfg' | 'tfc-1.20'
type Dimension = 'overworld' | 'nether' | 'mars'

export function catalogSources(profile: Profile): string[] {
  const repository = profile === 'tfg' ? 'TerraFirmaGreg-Team/Core-Modern' : 'TerraFirmaCraft/TerraFirmaCraft'
  const version = profile === 'tfg' ? '0.9.38' : 'b158c9c968cad7afb99cea2c937b301ff275e2e6'
  const base = 'https://github.com/' + repository
  const blocks = base + '/tree/' + version + '/src/main/java/net/dries007/tfc/common/blocks/'
  const java = base + '/blob/' + version + '/src/main/java/'
  const sources = [
    base + '/tree/' + version + '/src/main/resources/data/tfc/tfc/climate_ranges',
    blocks + 'crop',
    blocks + 'plant/fruit',
    java + 'net/dries007/tfc/common/blocks/crop/CropHelpers.java',
    java + 'net/dries007/tfc/common/blocks/soil/FarmlandBlock.java',
    java + 'net/dries007/tfc/util/climate/OverworldClimateModel.java',
  ]
  if (profile === 'tfg') {
    const pack = 'https://github.com/TerraFirmaGreg-Team/Modpack-Modern/'
    const scripts = pack + 'blob/0.13.21/kubejs/startup_scripts/tfg/'
    sources.push(
      scripts + 'food/constants.food.js#L866-L960',
      scripts + 'blocks.crops.js',
      pack + 'tree/0.13.21/kubejs/data/firmalife/tfc/climate_ranges/plant',
      base + '/tree/0.9.38/src/main/java/su/terrafirmagreg/core/common/data',
      java + 'su/terrafirmagreg/core/mixins/common/tfc/OverworldClimateModelMixin.java',
      'https://github.com/eerussianguy/FirmaLife/tree/v2.1.28/src/main/java/com/eerussianguy/firmalife/common',
    )
  }
  return sources
}

// Aliases include the original registry names for crops renamed by the pack.
// Unqualified apple, bell pepper and grape requests select both varieties.
const aliases: Record<string, string[]> = {
  barley: ['barley_grain'],
  beet: ['beetroot'],
  green_bean: ['string_bean'],
  maize: ['corn'],
  melon: ['watermelon'],
  potato: ['potatoes'],
  sugarcane: ['sugar_cane'],
  soybean: ['soy_bean', 'soy'],
  tomato: ['tomatoes'],
  red_bell_pepper: ['red_pepper', 'bell_pepper', 'pepper', 'green_bell_pepper', 'capsicum'],
  yellow_bell_pepper: ['yellow_pepper', 'bell_pepper', 'pepper', 'green_bell_pepper', 'capsicum'],
  canola: ['rapeseed'],
  green_apple: ['apple'],
  red_apple: ['apple'],
  cocoa: ['cacao', 'cocoa_bean'],
  nightshade: ['nightshade_berry'],
  wintergreen_berry: ['wintergreen'],
  red_grapes: ['red_grape', 'grape'],
  white_grapes: ['white_grape', 'grape'],
  blackstone_beans: ['blackstone_bean', 'beans'],
  bulbkin: ['cave_pumpkin'],
  nox_berry: ['shadow_berry'],
  chalmie_mushroom: ['chorus_mushroom'],
}

function normalize(text: string) {
  return text
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\s-]+/g, '_')
    .replace(/^(?:tfc|tfg|firmalife|betterend):/, '')
    .replace(/^(?:crop|food|seeds|plant|palm_tree|fruit_trees?)\//, '')
    .replace(/^wild_/, '')
    .replace(/^rape_seed$/, 'rapeseed')
    .replace(/_(?:tree|bush|plant|seeds?|branch|leaves|sapling|product)$/, '')
}

function matches(plant: Plant, key: string) {
  const names = [plant.id, ...(aliases[plant.id] ?? [])]
  if (plant.kind === 'palm' && !plant.id.endsWith('_palm')) names.push(plant.id + '_palm')
  return names.some((name) => {
    if (key === name) return true
    if (name.endsWith('s')) return false
    if (/[^aeiou]y$/.test(name)) return key === name.slice(0, -1) + 'ies'
    return key === name + (/(ch|sh)$/.test(name) ? 'es' : 's')
  })
}

export function selectPlants(
  profile: Profile,
  dimension: Dimension,
  crops?: string[],
  group: 'all' | 'crops' | 'fruit' = 'all',
): Plant[] {
  if (profile === 'tfc-1.20' && dimension !== 'overworld')
    throw new InputError('The TFC 1.20.x profile only supports the overworld.')
  const catalog = profile === 'tfg' ? tfg[dimension] : tfc
  const plants = catalog.filter((p) => group === 'all' || (group === 'crops') === (p.kind === 'crop'))
  if (!plants.length) throw new InputError('No ' + group + ' data for ' + dimension + '.')
  if (crops === undefined) return plants
  if (!crops.length) throw new InputError('Select at least one plant or omit crops.')
  const selected = new Set<Plant>()
  for (const term of crops) {
    const key = normalize(term)
    const found = plants.filter((p) => matches(p, key))
    if (!found.length)
      throw new InputError('Unknown plant for ' + profile + ' in ' + dimension + ' (' + group + '): ' + term)
    for (const plant of found) selected.add(plant)
  }
  return [...selected]
}
