// Cultivated plants only. The guide's wild spawn tables use rainfall and
// different temperature bounds. See catalogSources() for the pinned releases.
type Range = [number, number]
type Nutrient = 'N' | 'P' | 'K'
export type Plant = {
  id: string
  name: string
  kind: 'crop' | 'tree' | 'bush' | 'vine' | 'palm' | 'banana'
  temperature_c: Range
  hydration_pct: Range
  temperature_tolerance_c: number
  hydration_tolerance_pct: number
  nutrient: Nutrient | null
  water: 'soil' | 'rainfall' | 'submerged' | 'none'
  support: 'stick' | 'trellis' | null
  growth_modifier: number
  expiry_modifier: number
  growing_months?: number[]
  flowering_months?: number[]
  fruit_months?: number[]
}

const display = (id: string) =>
  id === 'acai' ? 'Açaí' : id.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase())

// TFC crops have five degrees of temperature tolerance and no hydration
// tolerance. KubeJS-TFC takes integer hydration wiggle and float temperature.
function crop(
  id: string,
  nutrient: Nutrient,
  temperature_c: Range,
  hydration_pct: Range,
  temperature_tolerance_c = 5,
  hydration_tolerance_pct = 0,
): Plant {
  return {
    id,
    name: display(id),
    kind: 'crop',
    nutrient,
    temperature_c,
    hydration_pct,
    temperature_tolerance_c,
    hydration_tolerance_pct,
    water: id === 'rice' ? 'submerged' : 'soil',
    support: ['green_bean', 'tomato', 'cucumber'].includes(id) ? 'stick' : null,
    growth_modifier: id === 'flax' || id === 'sunflower' ? 1.2 : 1,
    expiry_modifier: id === 'flax' ? 1.2 : 1,
  }
}

// January through December. G = healthy growth, F = flowering, H = fruiting,
// . = dormant. For palms H indicates cluster production, not guaranteed ripeness.
function fruit(
  id: string,
  kind: Exclude<Plant['kind'], 'crop'>,
  temperature_c: Range,
  hydration_pct: Range,
  calendar: string,
  temperature_tolerance_c = 0,
  hydration_tolerance_pct = 0,
): Plant {
  const months = (stage: string) => [...calendar].flatMap((value, i) => (value === stage ? [i + 1] : []))
  return {
    id,
    name: display(id),
    kind,
    nutrient: null,
    temperature_c,
    hydration_pct,
    temperature_tolerance_c,
    hydration_tolerance_pct,
    water:
      id === 'cranberry' ? 'submerged' : kind === 'bush' ? 'soil' : kind === 'vine' ? 'none' : 'rainfall',
    support: kind === 'vine' ? 'trellis' : null,
    growth_modifier: 1,
    expiry_modifier: 1,
    growing_months: months('G'),
    flowering_months: months('F'),
    fruit_months: months('H'),
  }
}

// Crop.java and data/tfc/tfc/climate_ranges/crop agree in TFC 1.20.x
// (OutCrop snapshot b158c9c) and TFG Core 0.9.38.
const commonCrops = [
  crop('barley', 'N', [-8, 26], [18, 75]),
  crop('beet', 'K', [-5, 20], [18, 85]),
  crop('cabbage', 'N', [-10, 27], [15, 65]),
  crop('carrot', 'K', [3, 30], [25, 100]),
  crop('garlic', 'N', [-20, 18], [15, 75]),
  crop('green_bean', 'N', [2, 35], [38, 100]),
  crop('jute', 'K', [5, 37], [25, 100]),
  crop('maize', 'P', [13, 40], [75, 100]),
  crop('melon', 'P', [5, 37], [75, 100]),
  crop('oat', 'P', [3, 40], [35, 100]),
  crop('onion', 'N', [0, 30], [25, 90]),
  crop('papyrus', 'K', [19, 37], [70, 100]),
  crop('potato', 'K', [-1, 37], [50, 100]),
  crop('pumpkin', 'P', [0, 30], [30, 80]),
  crop('red_bell_pepper', 'K', [16, 30], [25, 60]),
  crop('rice', 'P', [15, 30], [25, 100]),
  crop('rye', 'P', [-11, 30], [25, 85]),
  crop('soybean', 'N', [8, 30], [40, 100]),
  crop('squash', 'K', [5, 33], [23, 95]),
  crop('sugarcane', 'K', [12, 38], [40, 100]),
  crop('tomato', 'K', [0, 36], [30, 95]),
  crop('wheat', 'P', [-4, 35], [25, 100]),
  crop('yellow_bell_pepper', 'K', [16, 30], [25, 60]),
]

// TFC 1.20.x, FruitBlocks.java and climate_ranges/plant.
export const tfc = [
  ...commonCrops,
  fruit('banana', 'banana', [10, 42], [33, 100], '..GGGGFFH...'),
  fruit('blackberry', 'bush', [7, 24], [24, 100], '.GGGGFFH....'),
  fruit('blueberry', 'bush', [7, 29], [12, 100], '..GGGGFFH...'),
  fruit('bunchberry', 'bush', [15, 35], [24, 100], '....GGGFFH..'),
  fruit('cherry', 'tree', [-2, 32], [12, 100], 'GGGFFH.....G'),
  fruit('cloudberry', 'bush', [-2, 17], [9, 100], '.GGGGFFFH...'),
  fruit('cranberry', 'bush', [-5, 17], [30, 100], '...GGGGFFH..'),
  fruit('elderberry', 'bush', [10, 33], [12, 100], '..GGGGFFH...'),
  fruit('gooseberry', 'bush', [5, 27], [24, 100], '...GGGGFFH..'),
  fruit('green_apple', 'tree', [-6, 32], [13, 100], '..GGGGGFFH..'),
  fruit('lemon', 'tree', [3, 37], [21, 100], '.GGGGFFH....'),
  fruit('olive', 'tree', [-2, 37], [18, 100], '..GGGGGFFH..'),
  fruit('orange', 'tree', [8, 43], [30, 100], '..GGGGFFH...'),
  fruit('peach', 'tree', [-3, 34], [7, 100], 'GGGFFH.....G'),
  fruit('plum', 'tree', [8, 38], [30, 100], 'GGGGFFH.....'),
  fruit('raspberry', 'bush', [5, 25], [24, 100], '...GGGGFFH..'),
  fruit('red_apple', 'tree', [-6, 32], [12, 100], '..GGGGGFFH..'),
  fruit('snowberry', 'bush', [-7, 18], [24, 100], '..GGGGFFH...'),
  fruit('strawberry', 'bush', [5, 28], [12, 100], 'FFH......GGG'),
  fruit('wintergreen_berry', 'bush', [-6, 17], [12, 100], '....GGGGGFFH'),
]

// TFG 0.13.21, Core 0.9.38 and Firmalife 2.1.28. Use game data over
// guide prose, including the wintergreen, coconut and cassava differences.
// Pack overrides come from CROP_CLIMATE_DATA, blocks.crops.js and
// kubejs/data/firmalife/tfc/climate_ranges/plant.
export const tfg = {
  overworld: [
    ...commonCrops,
    crop('sunflower', 'N', [5, 40], [20, 80], 5.5, 7),
    crop('canola', 'P', [-5, 25], [10, 60], 1.5, 7),
    crop('flax', 'N', [-8, 25], [15, 65], 3, 6),
    crop('radish', 'K', [-20, 20], [15, 65], 2, 7),
    crop('lentil', 'P', [-20, 18], [50, 100], 3, 7),
    crop('cucumber', 'N', [5, 40], [70, 100], 2, 6),
    fruit('banana', 'banana', [10, 42], [33, 100], '..GGGGFFH...'),
    fruit('blackberry', 'bush', [-17, 22], [24, 100], '.GGGGFFH....'),
    fruit('blueberry', 'bush', [-12, 27], [12, 100], '..GGGGFFH...'),
    fruit('bunchberry', 'bush', [3, 42], [24, 100], '....GGGFFH..'),
    fruit('cherry', 'tree', [-15, 32], [12, 100], 'GGGFFH.....G'),
    fruit('cloudberry', 'bush', [-22, 17], [9, 100], '.GGGGFFFH...'),
    fruit('cranberry', 'bush', [-17, 24], [30, 100], '...GGGGFFH..'),
    fruit('elderberry', 'bush', [-2, 40], [12, 100], '..GGGGFFH...'),
    fruit('gooseberry', 'bush', [-12, 34], [24, 100], '...GGGGFFH..'),
    fruit('green_apple', 'tree', [-19, 32], [13, 100], '..GGGGGFFH..'),
    fruit('lemon', 'tree', [-7, 37], [21, 100], '.GGGGFFH....'),
    fruit('olive', 'tree', [-15, 32], [18, 100], '..GGGGGFFH..'),
    fruit('orange', 'tree', [0, 43], [30, 100], '..GGGGFFH...'),
    fruit('peach', 'tree', [-17, 34], [7, 100], 'GGGFFH.....G'),
    fruit('plum', 'tree', [-2, 38], [30, 100], 'GGGGFFH.....'),
    fruit('raspberry', 'bush', [-12, 27], [24, 100], '...GGGGFFH..'),
    fruit('red_apple', 'tree', [-19, 32], [12, 100], '..GGGGGFFH..'),
    fruit('snowberry', 'bush', [-32, 12], [24, 100], '..GGGGFFH...'),
    fruit('strawberry', 'bush', [-7, 35], [12, 100], 'FFH......GGG'),
    fruit('wintergreen_berry', 'bush', [-27, 22], [10, 80], '....GGGGGFFH'),
    fruit('red_grapes', 'vine', [-7, 37], [0, 100], 'GGGGGFHGGGGG'),
    fruit('white_grapes', 'vine', [-7, 37], [0, 100], 'GGGGGFHGGGGG'),
    fruit('fig', 'tree', [8, 42], [15, 100], 'GGFFH.....GG'),
    fruit('cocoa', 'tree', [8, 42], [26, 100], 'GGGFFH.....G'),
    fruit('nightshade', 'bush', [-7, 31], [24, 100], '.GGGGGFH....'),
    fruit('pineapple', 'bush', [8, 39], [30, 100], '..GGGGFFH...'),
    fruit('coconut', 'palm', [15, 45], [35, 100], '....HHH..HHH'),
    fruit('date', 'palm', [20, 50], [40, 100], '........HHHH'),
  ],
  nether: [
    crop('peanut', 'K', [10, 80], [20, 80], 5.5, 7),
    crop('cassava', 'N', [10, 80], [50, 100], 5.5, 7),
    crop('blackstone_beans', 'K', [10, 80], [20, 80], 5.5, 7),
    crop('ghost_pepper', 'N', [10, 80], [20, 80], 5.5, 7),
    crop('cotton', 'N', [10, 80], [40, 100], 5.5, 7),
    fruit('lavacado', 'tree', [8, 80], [20, 100], 'GGGGFFH....G', 4, 5),
    fruit('magmango', 'tree', [8, 80], [30, 100], 'GGFFH....GGG', 5, 8),
    fruit('oil_palm', 'palm', [19, 62], [10, 100], 'H..HHHH...HH'),
    fruit('acai', 'palm', [24, 70], [10, 100], 'HHHH........'),
  ],
  mars: [
    crop('amber_root', 'P', [-150, 15], [0, 40], 5.5, 7),
    crop('blossom_berry', 'K', [-80, 30], [70, 100], 5.5, 7),
    crop('bolux_mushroom', 'P', [-150, 15], [0, 40], 5.5, 7),
    crop('bulbkin', 'N', [-100, 30], [0, 60], 5.5, 7),
    crop('chalmie_mushroom', 'P', [-150, 15], [0, 40], 5.5, 7),
    crop('nox_berry', 'K', [-80, 30], [50, 100], 5.5, 7),
  ],
}
