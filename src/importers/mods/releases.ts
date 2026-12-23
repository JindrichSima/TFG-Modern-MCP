import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { readBooks } from './books'
import type { Category, Feed } from './shared'
import { COMMIT, REPO } from '../guides'

const editions: [Category, string, string, string][] = [
  ['create', 'create', 'Create', '6.0.8'],
  ['gregtech', 'greate', 'Greate', '0.0.81'],
  ['create', 'create-connected', 'Create Connected', '1.2.4'],
  ['create', 'create-steam-n-rails', "Create Steam 'n' Rails", '1.7.3'],
  ['create', 'vintage-improvenents-ssw-edition', 'Create Vintage Improvements', '0.3.7.9'],
  ['create', 'createaddition', 'Create Crafts & Additions', '1.3.3'],
  ['ae2', 'ae2-uelm', 'Applied Energistics 2 (AE2 UELM)', '15.5.10-uelm'],
  ['ae2', 'ae2-import-export-card', 'AE2 Import Export Card', '1.3.0'],
  ['ae2', 'ae2-network-analyser', 'AE2 Network Analyser', '1.0.6'],
  ['ae2', 'expanded-ae', 'Expanded AE', '1.4.3'],
  ['ae2', 'ex-pattern-provider', 'ExtendedAE', '1.4.22'],
  ['computercraft', 'advanced-peripherals', 'Advanced Peripherals', '0.7.48r'],
  ['tfc', 'sacks-n-such', "Sacks 'N Such", '1.2.8'],
  ['tfc', 'water-flasks', 'Water Flasks', '3.0.10'],
  ['tfc', 'tfc-casting-with-channels', 'TFC Casting with Channels', '0.2.3-beta'],
  ['transport', 'ad-astra', 'Ad Astra (Astrodux)', '1.15.21'],
  ['transport', 'minecraft-transport-simulator', 'Immersive Vehicles', '25.0.0'],
  ['items', 'building-gadgets', 'Building Gadgets 2', '1.0.8'],
]

interface Release {
  type: string
  file_name: string
  id: string
  url: string
  size: number
  hashes: { sha1: string }
  mc_versions: string[]
}
interface Project {
  slug: { curseforge?: string }
  files: Release[]
}

// Only read player-facing data from the exact published artifact. ZIP entry
// names never become filesystem paths, and no bytecode or scripts are loaded.
export function resources(archive: Buffer, release: Pick<Release, 'hashes' | 'size'>) {
  if (
    archive.length !== release.size ||
    createHash('sha1').update(archive).digest('hex') !== release.hashes.sha1
  )
    throw new Error('Mod archive does not match the TFG lockfile')
  let size = 0
  const files = unzipSync(archive, {
    filter: ({ name, originalSize }) => {
      if (
        !/^assets\/[\w.-]+\/(?:ae2guide\/.+\.(?:md|png|gif|webp|jpe?g)|patchouli_books\/[^/]+\/en_us\/entries\/.+\.json|lang\/en_us\.json|jsondefs\/items\/handbook_\w+\.json|textures\/(?:book|gui)\/.+\.(?:png|gif|webp|jpe?g))$/i.test(
          name,
        ) ||
        name.includes('..') ||
        name.includes('\\')
      )
        return false
      size += originalSize
      if (originalSize > 8 * 1024 ** 2 || size > 80 * 1024 ** 2) throw new Error('Oversized game resources')
      return true
    },
  })
  return new Map(Object.entries(files).map(([key, data]) => [key, Buffer.from(data)]))
}

export const books: Feed[] = editions.map(([category, mod, name, version]) => ({
  category,
  mod,
  name,
  version,
  id: mod + '-book',
  mcVersion: '1.20.1',
  async load(io) {
    const manifest: { projects: Project[] } = JSON.parse(
      await io.text('https://raw.githubusercontent.com/' + REPO + '/' + COMMIT + '/pakku-lock.json'),
    )
    const release = manifest.projects
      .find((p) => p.slug.curseforge === mod)
      ?.files.find((f) => f.type === 'curseforge')
    if (
      !release ||
      !release.mc_versions.includes('1.20.1') ||
      !release.file_name.includes(version) ||
      !/^https:\/\/edge\.forgecdn\.net\/files\//.test(release.url)
    )
      throw new Error('Expected CurseForge release missing from lockfile')
    const data = await io.get(release.url)
    io.revision = release.hashes.sha1
    return readBooks(
      resources(data, release),
      'https://www.curseforge.com/minecraft/mc-mods/' + mod + '/files/' + release.id,
    )
  },
}))
