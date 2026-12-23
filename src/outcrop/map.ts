import sharp from 'sharp'
import { imageOutputEnabled } from '../config'
import { getRasterLayer } from '../../Data/outcropmap/src/layers/index'
import { categoricalColor, hashString, sequentialColor } from '../../Data/outcropmap/src/render/colormap'
import type { WorldGenerator } from '../../Data/outcropmap/src/worldgen/api/types'
import { biomeIds, rockIds, environment, InputError, nearby, type Marker } from './world'
import type { MapArgs } from './index'

const names = {
  biome: 'Biomes',
  rock: 'Surface rocks',
  terrain: 'Elevation',
  temperature: 'Temperature',
  rainfall: 'Rainfall',
}
const palette = { 'map-bg': 0x254437, 'map-label': 0xffe6af, 'map-grid-strong': 0x58abdc }
const size = 768,
  left = 24,
  top = 72,
  width = 1120,
  height = 902
const sourceSize = 384
type Legend = { label: string; color: string } & (
  { value: number; unit: string } | { id: string; samples: number }
)
const hex = (color: number) => '#' + color.toString(16).padStart(6, '0')
const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const shortened = (s: string, n: number) => escape(s.length > n ? s.slice(0, n - 1) + '…' : s)
const human = (s: string) => s.replace(/^.*[:/]/, '').replaceAll('_', ' ')

function surfaceRock(g: WorldGenerator, x: number, z: number) {
  const stack = g.rocks(x, z)
  return stack?.surface ?? stack?.top ?? null
}

// Keep the text response bounded. Sample world coordinates directly, since the
// terrain PNG interpolates heights and the climate palettes clip extreme values.
function sampleGrid(g: WorldGenerator, a: MapArgs) {
  const half = Math.min(4, a.radius)
  const offsets = Array.from({ length: 2 * half + 1 }, (_, i) => Math.round(((i - half) * a.radius) / half))
  const x = offsets.map((dx) => a.x + dx)
  const z = offsets.map((dz) => a.z + dz)
  function grid<T>(field: string, sample: (x: number, z: number) => T) {
    return { field, x, z, values: z.map((row) => x.map((col) => sample(col, row))) }
  }
  switch (a.layer) {
    case 'biome':
      return grid('biome', (x, z) => g.biome(x, z))
    case 'rock':
      return grid('surfaceRock', (x, z) => surfaceRock(g, x, z))
    case 'temperature':
      return grid('temperature_c', (x, z) => g.climate(x, z).temperature)
    case 'rainfall':
      return grid('rainfall_mm', (x, z) => g.climate(x, z).rainfall)
    case 'terrain':
      return grid('surfaceY', (x, z) => g.surfaceY(x, z))
  }
}

function drawLayer(
  g: WorldGenerator,
  a: MapArgs,
  pixels: Uint8ClampedArray | undefined,
  step: number,
): Legend[] {
  const key = a.layer
  const layer = getRasterLayer(key)!
  const ox = a.x - a.radius,
    oz = a.z - a.radius
  const scale = layer.legend
  if (pixels && key !== 'rock' && key !== 'biome') layer.render(g, pixels, ox, oz, sourceSize, step, palette)
  if (scale?.kind === 'ramp') {
    const unit = scale.unit ?? (key === 'temperature' ? '°C' : 'mm')
    return scale.stops.map((stop) => ({
      label: stop.value + ' ' + unit,
      color: hex(stop.color),
      value: stop.value,
      unit,
    }))
  }
  if (key === 'terrain') {
    // Match the water break and both ramps in OutCrop's terrainLayer.
    return [3, 32, 62, 63, 100, 140, 180, 223].map((y) => ({
      value: y,
      unit: 'Y',
      label: 'Y ' + y + (y < 63 ? '  ·  below sea level' : ''),
      color: hex(
        y < 63
          ? sequentialColor((y - 3) / 60, palette['map-bg'], palette['map-grid-strong'])
          : sequentialColor((y - 63) / 160, palette['map-bg'], palette['map-label']),
      ),
    }))
  }
  // The upstream palette reuses colours across different biomes. Count the
  // sampled IDs directly so the legend cannot invent an absent biome.
  const source = key === 'rock' ? g.profile.rockPalette : g.profile.biomePalette
  const ids = key === 'rock' ? rockIds(g) : biomeIds(g)
  const colors = new Map<string, number>(),
    used = new Set<number>()
  for (const id of ids) {
    let c = source?.[id] ?? categoricalColor(hashString(id))
    while (used.has(c)) c = (c + 0x254375) & 0xffffff
    colors.set(id, c)
    used.add(c)
  }
  const freq = new Map<string, number>()
  let offset = 0
  for (let row = 0; row < sourceSize; row++) {
    const z = Math.floor(oz + row * step)
    for (let col = 0; col < sourceSize; col++) {
      const x = Math.floor(ox + col * step)
      const id = key === 'rock' ? surfaceRock(g, x, z) : g.biome(x, z)
      if (id) freq.set(id, (freq.get(id) ?? 0) + 1)
      if (!pixels) continue
      const color = colors.get(id ?? '') ?? palette['map-bg']
      pixels[offset++] = (color >> 16) & 255
      pixels[offset++] = (color >> 8) & 255
      pixels[offset++] = color & 255
      pixels[offset++] = 255
    }
  }
  return [...freq]
    .sort((a, b) => b[1] - a[1])
    .map(([id, samples]) => ({
      id,
      samples,
      label: human(id),
      color: hex(colors.get(id) ?? palette['map-bg']),
    }))
}

type Pin = Pick<Marker, 'x' | 'z' | 'name' | 'number'>
// Keep badges apart, including at the crosshair. The line ends at the
// unshifted feature centre, even for several features in the same column.
function pins(a: MapArgs, markers: Pin[]) {
  const cx = left + size / 2,
    cy = top + size / 2
  const used = [{ x: cx, y: cy }]
  return markers
    .map((m) => {
      const px = cx + ((m.x - a.x) * size) / (2 * a.radius)
      const py = cy + ((m.z - a.z) * size) / (2 * a.radius)
      let x = px,
        y = py
      search: for (let r = 0; r <= 144; r += 32) {
        for (let i = 0; i < 16; i++) {
          const angle = (Math.PI * i) / 8
          x = px + Math.cos(angle) * r
          y = py + Math.sin(angle) * r
          if (
            x >= left + 14 &&
            x <= left + size - 14 &&
            y >= top + 14 &&
            y <= top + size - 14 &&
            used.every((p) => Math.hypot(x - p.x, y - p.y) >= 30)
          )
            break search
        }
      }
      used.push({ x, y })
      return `<path d="M${px} ${py} L${x} ${y}" stroke="#161c22" stroke-width="3"/>
      <circle cx="${px}" cy="${py}" r="3" fill="#ffda74" stroke="#151b23"/>
      <circle cx="${x}" cy="${y}" r="13" fill="#ffda74" stroke="#151b23" stroke-width="2.5"/>
      <text x="${x}" y="${y + 5}" text-anchor="middle" fill="#151b23" font-size="14" font-weight="bold">${m.number}</text>`
    })
    .join('')
}

function overlay(a: MapArgs, entries: Legend[], markers: Pin[], partial: boolean, title: string) {
  const cx = left + size / 2,
    cy = top + size / 2
  const blocks = Math.max(1, 2 ** Math.floor(Math.log2(a.radius / 2)))
  const scalePixels = (size * blocks) / (a.radius * 2)
  const profile = a.profile === 'tfg' ? 'TFG 0.13.8' : 'TFC 1.20.x'
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="DejaVu Sans, sans-serif" fill="#eff3ef">
    <text x="24" y="46" font-size="27" font-weight="bold">${title}</text>
    <text x="792" y="45" text-anchor="end" font-size="16">X ${a.x}   Z ${a.z}   ·   ${a.radius} ${a.radius === 1 ? 'block' : 'blocks'} from center</text>
    <text x="816" y="45" font-size="17" font-weight="bold" fill="#97d7c6">${profile}  /  ${a.dimension}</text>
    ${markers.length ? `<circle cx="${cx}" cy="${cy}" r="383" fill="none" stroke="#fff" stroke-opacity=".6" stroke-dasharray="4 6"/>` : ''}
    <path d="M${cx - 14} ${cy} h28 M${cx} ${cy - 14} v28" stroke="#141a20" stroke-width="5"/>
    <path d="M${cx - 14} ${cy} h28 M${cx} ${cy - 14} v28" stroke="white" stroke-width="2"/>
    ${pins(a, markers)}
    <text x="818" y="88" font-size="17" font-weight="bold">Legend</text>
    ${entries
      .slice(0, 10)
      .map(
        (
          { label, color },
          i,
        ) => `<rect x="818" y="${104 + i * 21}" width="18" height="14" rx="3" fill="${color}" stroke="#b3c2c6" stroke-width=".5"/>
      <text x="846" y="${116 + i * 21}" font-size="14">${shortened(label, 29)}</text>`,
      )
      .join('')}
    ${entries.length > 10 ? `<text x="818" y="327" font-size="13" fill="#a2b8c2">+ ${entries.length - 10} more in JSON</text>` : ''}
    <path d="M818 342 H1096" stroke="#42535e"/>
    <text x="818" y="371" font-size="17" font-weight="bold">${partial ? 'Partial results' : 'Matches'} (${markers.length})</text>
    ${markers
      .map(
        (m, i) => `<g transform="translate(818 ${399 + i * 38})">
      <text x="0" y="4" font-size="15" font-weight="bold" fill="#ffda74">${m.number}.</text>
      <text x="32" y="0" font-size="14" font-weight="bold">${shortened(human(m.name), 25)}</text>
      <text x="32" y="16" font-size="13" fill="#b5c9d2">X ${m.x}   Z ${m.z}</text></g>`,
      )
      .join('')}
    <path d="M24 862 v10 h${scalePixels} v-10" fill="none" stroke="#eff3ef" stroke-width="2"/>
    <text x="${36 + scalePixels}" y="876" font-size="15">${blocks} ${blocks === 1 ? 'block' : 'blocks'}</text>
    <text x="790" y="876" text-anchor="end" font-size="15">↑ North (−Z)   ·   East (+X) →</text>
    <text x="818" y="876" font-size="14" fill="#97d7c6">OutCrop   /   Seed-based estimate</text>
  </svg>`
  return Buffer.from(svg)
}

export async function renderLayer(
  g: WorldGenerator,
  a: MapArgs,
  markers: Pin[],
  partial: boolean,
  title = names[a.layer],
) {
  const pixels = imageOutputEnabled ? new Uint8ClampedArray(sourceSize * sourceSize * 4) : undefined
  const step = (a.radius * 2) / sourceSize
  const entries = drawLayer(g, a, pixels, step)
  const data = {
    layer: a.layer,
    grid: sampleGrid(g, a),
    legend: entries,
    north: '-Z',
    blocks_per_sample: step,
    width,
    height,
  }
  if (!pixels) return { data, image: undefined }
  const png = await sharp(Buffer.from(pixels.buffer), {
    raw: { width: sourceSize, height: sourceSize, channels: 4 },
  })
    .resize(size, size, { kernel: 'nearest' })
    .extend({ left, top, bottom: height - size - top, right: width - size - left, background: '#13212a' })
    .composite([{ input: overlay(a, entries, markers, partial, title) }])
    .png()
    .toBuffer()
  return {
    data,
    image: { data: png.toString('base64'), mimeType: 'image/png' },
  }
}

export async function render(g: WorldGenerator, a: MapArgs, deadline: number) {
  if (a.dimension !== 'overworld' && a.layer !== 'biome' && !(a.dimension === 'nether' && a.layer === 'rock'))
    throw new InputError(
      'This layer is unavailable in the selected dimension. Use biome for planets, or biome or rock for Beneath.',
    )
  const found = nearby(g, a, deadline - 6000, true)
  const layer = await renderLayer(g, a, found.markers, found.partial)
  return {
    data: {
      ...found,
      center: environment(g, a.x, a.z),
      markerReadings: found.markers.map(({ number, x, z }) => {
        const { biome, surfaceY, rocks, climate } = environment(g, x, z)
        return { number, x, z, biome, surfaceY, rocks, climate }
      }),
      ...layer.data,
    },
    image: layer.image,
  }
}
