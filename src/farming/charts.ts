import sharp from 'sharp'
import { imageOutputEnabled } from '../config'
import type { Plant } from './catalog'
import type { FarmResult } from './model'
import type { FarmArgs, SiteArgs } from './schema'
import type { MonthState } from './growth'

// SVG stays inside the renderer. All display text, including location names,
// is escaped before it reaches librsvg. JSON comes from the same model.
const width = 1320
const bg = '#101b23',
  card = '#192832',
  ink = '#f2f6f7',
  muted = '#adc1cc'
const line = '#30434f',
  mint = '#66dbb6',
  blue = '#72b7ef',
  gold = '#ffbf67'
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const colors: Record<MonthState, string> = {
  grow: '#55c99d',
  survive: '#fdc664',
  die: '#75444e',
  unknown: '#3f5261',
  mixed: '#5085ae',
  blocked: '#c88669',
  dormant: '#293c49',
  flower: '#c4a4fd',
  fruit: '#f487b4',
}
const escape = (value: string) =>
  value
    .replace(/[\u0000-\u001f]/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
const short = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const fmt = (n: number | null | undefined, unit = '') => (n == null ? '—' : Math.round(n * 10) / 10 + unit)
const range = (v: [number, number], unit = '') => v[0] + ' – ' + v[1] + unit
const rect = (x: number, y: number, w: number, h: number, fill: string, r = 0) =>
  `<rect x="${x}" y="${y}" width="${Math.max(w, 0)}" height="${h}" rx="${r}" fill="${fill}"/>`
const text = (x: number, y: number, s: string, size = 16, color = ink, weight = 400, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}">${escape(s)}</text>`
const caption = (x: number, y: number, s: string) => text(x, y, s.toUpperCase(), 13, muted, 700)
const meter = (x: number, y: number, w: number, value: number | null, color: string) =>
  rect(x, y - 9, w, 8, line, 4) +
  (value === null ? '' : rect(x, y - 9, (value * w) / 100, 8, color, 4)) +
  text(x + w + 12, y, fmt(value), 15, color, 700)
const header = (title: string, subtitle: string) =>
  rect(40, 34, 5, 50, mint, 2) +
  text(64, 49, 'FIELD GUIDE     /     ' + subtitle.toUpperCase(), 14, mint, 700) +
  text(62, 85, title, 33, ink, 700)
async function png(svg: string, height: number) {
  const buffer = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="DejaVu Sans, sans-serif">${rect(0, 0, width, height, bg)}${svg}</svg>`,
  )
  const bytes = await sharp(buffer).png().toBuffer()
  return { data: bytes.toString('base64'), mimeType: 'image/png' }
}

function plot(result: FarmResult) {
  const { climate, score } = result
  const values = climate.months
  const low = Math.floor(Math.min(...values.map((m) => m.min)) / 10) * 10
  const high = Math.max(low + 10, Math.ceil(Math.max(...values.map((m) => m.max)) / 10) * 10)
  const py = (n: number) => 318 - (156 * (n - low)) / (high - low)
  const px = (i: number) => 108 + i * 73
  let body =
    rect(40, 114, 916, 260, card, 14) +
    caption(66, 142, 'Temperature  /  °C') +
    text(925, 142, 'Monthly mean   ·   Shaded daily range', 14, muted, 400, 'end')
  for (let i = 0; i <= 4; i++) {
    const n = low + (i * (high - low)) / 4
    body += rect(108, py(n), 803, 1, line) + text(96, py(n) + 5, fmt(n) + '°', 13, muted, 400, 'end')
  }
  const points = (key: 'min' | 'mean' | 'max') => values.map((m, i) => px(i) + ',' + py(m[key]))
  body += `<polygon points="${[...points('min'), ...points('max').reverse()].join(' ')}" fill="${gold}" opacity=".12"/>
  <polyline points="${points('mean').join(' ')}" fill="none" stroke="${gold}" stroke-width="4" stroke-linejoin="round"/>`
  values.forEach((v, i) => {
    const y = py(v.mean)
    body +=
      `<circle cx="${px(i)}" cy="${y}" r="5" fill="${gold}"/>` +
      text(px(i), y < 188 ? y + 24 : y - 13, fmt(v.mean) + '°', 14, ink, 700, 'middle') +
      text(px(i), 348, months[i], 14, muted, 400, 'middle')
  })
  body += rect(974, 114, 306, 260, card, 14)
  const rows = [
    ['Annual average', fmt(climate.average, ' °C')],
    ['Rainfall', fmt(climate.rainfall, ' mm')],
    ['Crop elevation', 'Y ' + climate.y],
    ['Days per month', String(climate.days_per_month)],
    ['Field score', fmt(score.natural, ' / 100')],
    ['Managed score', fmt(score.managed, ' / 100')],
  ]
  rows.forEach(([label, value], i) => {
    const y = 150 + i * 39
    body += text(996, y, label, 15, muted) + text(1256, y, value, 17, i > 3 ? mint : ink, 700, 'end')
    if (i === 3) body += rect(996, y + 12, 258, 1, line)
  })
  return body
}

function span(
  x: number,
  y: number,
  w: number,
  values: [number, number],
  min: number,
  max: number,
  reference: number | null,
  color: string,
) {
  const scale = (n: number) => x + ((n - min) / (max - min)) * w
  const [a, b] = values.map(scale)
  let s = rect(x, y - 10, w, 8, line, 4) + rect(a, y - 10, Math.max(3, b - a), 8, color, 4)
  if (reference !== null && reference >= min && reference <= max)
    s += rect(scale(reference) - 1, y - 16, 2, 20, ink)
  return s
}

function calendarKey(x: number, y: number) {
  const keys = Object.keys(colors) as MonthState[]
  return keys
    .map((k, i) => rect(x + 126 * i, y - 12, 13, 13, colors[k], 3) + text(x + 126 * i + 20, y, k, 14, muted))
    .join('')
}

function calendar(x: number, y: number, w: number, states: MonthState[], sow?: number[], harvest?: number[]) {
  return states
    .map((state, i) => {
      const s = sow?.includes(i + 1) ? 'S' : ''
      const h = harvest?.includes(i + 1) ? 'H' : ''
      const n = x + w * i
      return (
        rect(n, y - 18, w - 4, 23, colors[state] ?? colors.unknown, 4) +
        text(n + (w - 4) / 2, y - 2, s + h, 12, state === 'mixed' ? ink : bg, 700, 'middle')
      )
    })
    .join('')
}

type PlantRow = FarmResult['plants'][number]
function groupPeppers(plants: Plant[]) {
  const red = plants.find((p) => p.id === 'red_bell_pepper')
  const yellow = plants.find((p) => p.id === 'yellow_bell_pepper')
  if (
    !red ||
    !yellow ||
    red.temperature_c.join() !== yellow.temperature_c.join() ||
    red.hydration_pct.join() !== yellow.hydration_pct.join()
  )
    return [...plants]
  return plants.filter((p) => p !== yellow).map((p) => (p === red ? { ...p, name: 'Bell Pepper (R/Y)' } : p))
}

export async function farmChart(
  view: FarmArgs['view'],
  version: string,
  dimension: string,
  plants: Plant[],
  result?: FarmResult,
  annualAverage?: number,
) {
  if (!imageOutputEnabled || view === 'none') return
  const rows = groupPeppers(plants).sort(
    (a, b) =>
      a.temperature_c[0] - b.temperature_c[0] ||
      a.temperature_c[1] - b.temperature_c[1] ||
      a.name.localeCompare(b.name),
  )
  const reports = new Map(result?.plants.map((p) => [p.id, p]))
  const title = {
    summary: result ? 'Growing season' : 'Plant requirements',
    temperature: 'Growing temperatures',
    calendar: 'Planting and harvest',
    hydration: 'Soil and irrigation',
    comparison: 'Field comparison',
    climate: 'Annual climate',
  }[view]
  let svg = header(title, version + '     /     ' + (dimension === 'nether' ? 'Beneath' : dimension))
  const avg = result?.climate.average ?? annualAverage ?? null
  const low = Math.floor(Math.min(-20, ...rows.map((p) => p.temperature_c[0]), avg ?? 0) / 10) * 10
  const high = Math.ceil(Math.max(40, ...rows.map((p) => p.temperature_c[1]), avg ?? 0) / 10) * 10
  let y = 120
  if (result && (view === 'summary' || view === 'climate')) {
    svg += plot(result)
    y = 408
    if (view === 'climate') {
      svg += text(
        44,
        y,
        'Monthly temperatures at crop height. The shaded band includes seasonal and daily variation.',
        16,
        muted,
      )
      return png(svg, y + 30)
    }
  }
  const overview = view === 'summary' && !!result
  const timeline = view === 'calendar'
  const barColor = (plant: Plant) =>
    plant.temperature_c[1] <= 20 ? blue : plant.temperature_c[0] >= 12 ? gold : mint
  const step = timeline ? 62 : 35
  const base = y + 69
  const summaryLabel = avg === null ? 'Cultivated ranges' : 'White line = annual average  ' + fmt(avg, ' °C')
  svg += caption(52, y + 13, 'Plant')
  if (overview || timeline) {
    const x = overview ? 633 : 326,
      w = overview ? 53 : 78
    if (overview)
      svg += caption(266, y + 13, 'Growth °C') + caption(465, y + 13, 'Water %') + caption(570, y + 13, 'NPK')
    else svg += caption(227, y + 13, 'Field')
    svg += caption(
      x,
      y + 13,
      overview ? 'Managed field  /  monthly conditions' : 'Current and managed fields  /  S sow   H harvest',
    )
    months.forEach((m, i) => {
      svg += text(x + (i + 0.5) * w - 2, y + 39, m, 14, muted, 700, 'middle')
    })
  } else if (view === 'temperature') {
    svg += caption(276, y + 13, summaryLabel) + caption(1100, y + 13, 'Range °C')
    for (let i = 0; i <= 6; i++)
      svg += text(280 + 128 * i, y + 39, fmt(low + (i * (high - low)) / 6) + '°', 14, muted, 400, 'middle')
  } else if (view === 'hydration' && result) {
    svg +=
      caption(260, y + 13, 'Water %') +
      caption(623, y + 13, 'Field') +
      caption(749, y + 13, 'Water distance') +
      caption(969, y + 13, 'Nutrient') +
      caption(1117, y + 13, 'Needs')
    svg +=
      text(260, y + 39, 'White line = field hydration', 14, muted) +
      text(749, y + 39, 'Blocks at soil level', 14, muted) +
      text(969, y + 39, 'Initial min.', 14, muted)
  } else if (view === 'hydration') {
    svg +=
      caption(264, y + 13, 'Hydration %') +
      caption(806, y + 13, 'Tolerance') +
      caption(1000, y + 13, 'NPK') +
      caption(1100, y + 13, 'Needs')
    for (let i = 0; i <= 4; i++) svg += text(270 + 90 * i, y + 39, i * 25 + '%', 14, muted, 400, 'middle')
  } else if (view === 'comparison') {
    svg +=
      caption(280, y + 13, 'Current score') +
      caption(612, y + 13, 'Managed score') +
      caption(952, y + 13, 'Days to harvest') +
      caption(1140, y + 13, 'Nutrient')
    svg += text(952, y + 39, 'Managed field', 14, muted) + text(1140, y + 39, 'Initial min.', 14, muted)
  } else {
    svg +=
      caption(263, y + 13, 'Temperature °C') +
      caption(665, y + 13, 'Hydration %') +
      caption(1000, y + 13, 'NPK') +
      caption(1100, y + 13, 'Needs')
  }
  const pad = timeline ? 4 : 0
  rows.forEach((p, i) => {
    const r: PlantRow | undefined = reports.get(p.id)
    const at = base + step * i
    const nameY = at + pad
    const needs =
      p.support ??
      (p.water === 'submerged'
        ? 'Flooding'
        : p.water === 'rainfall'
          ? 'Rainfall'
          : p.water === 'none'
            ? 'No water'
            : 'Soil')
    const nutrient = p.nutrient ? p.nutrient + '  ' + fmt(r?.nutrient_pct_needed, '%') : '—'
    svg += rect(40, at - 24, 1240, step - 1, i % 2 ? '#15232c' : card, 4)
    svg += text(52, nameY, short(p.name, 21), p.name.length > 17 ? 14 : 16, ink, 600)
    if (timeline && r) {
      for (const [field, dy, label] of [
        [r.natural, 0, 'Current'],
        [r.managed, 28, 'Managed'],
      ] as const) {
        svg +=
          text(228, at + dy, label, 13, muted) +
          calendar(326, at + dy, 78, field.months, field.planting, field.harvest)
      }
    } else if (overview && r) {
      svg +=
        span(267, at, 96, p.temperature_c, low, high, avg, barColor(p)) +
        text(375, at, range(p.temperature_c), 14)
      svg +=
        text(464, at, p.water === 'none' ? '—' : range(p.hydration_pct), 14, blue) +
        text(585, at, p.nutrient ?? '—', 15, gold, 700, 'middle')
      svg += calendar(633, at, 53, r.managed.months)
    } else if (view === 'temperature') {
      svg +=
        span(280, at, 768, p.temperature_c, low, high, avg, barColor(p)) +
        text(1100, at, range(p.temperature_c, ' °C'), 16)
    } else if (view === 'hydration' && r) {
      if (p.water !== 'none')
        svg += span(260, at, 220, p.hydration_pct, 0, 100, r?.natural.hydration ?? null, blue)
      svg +=
        text(504, at, p.water === 'none' ? '—' : range(p.hydration_pct, '%'), 15) +
        text(624, at, fmt(r?.natural.hydration, '%'), 15, mint)
      svg +=
        text(750, at, r?.water_distances?.map((v) => (v === 5 ? '5+' : v)).join(', ') || '—', 15) +
        text(970, at, nutrient, 15, gold) +
        text(1117, at, needs, 15)
    } else if (view === 'hydration') {
      if (p.water !== 'none') svg += span(270, at, 360, p.hydration_pct, 0, 100, null, blue)
      svg +=
        text(665, at, p.water === 'none' ? '—' : range(p.hydration_pct, '%'), 15) +
        text(806, at, p.water === 'none' ? '—' : '±' + p.hydration_tolerance_pct + ' pp', 15) +
        text(1000, at, p.nutrient ?? '—', 15, gold) +
        text(1100, at, needs, 15)
    } else if (view === 'comparison' && r) {
      svg += meter(280, at, 224, r.natural.score, blue) + meter(612, at, 224, r.managed.score, mint)
      svg +=
        text(952, at, r.managed.growth_days ? range(r.managed.growth_days) : '—', 15) +
        text(1140, at, nutrient, 15, gold)
    } else {
      svg +=
        span(264, at, 252, p.temperature_c, low, high, avg, barColor(p)) +
        text(535, at, range(p.temperature_c, ' °C'), 15)
      if (p.water !== 'none') svg += span(665, at, 185, p.hydration_pct, 0, 100, null, blue)
      svg +=
        text(870, at, p.water === 'none' ? '—' : range(p.hydration_pct, '%'), 15) +
        text(1000, at, p.nutrient ?? '—', 15, gold) +
        text(1100, at, needs, 15)
    }
  })
  y = base + rows.length * step + 12
  if (timeline || overview) {
    svg += calendarKey(52, y)
    y += 32
  }
  const foot = overview
    ? summaryLabel + '     ·     Use calendar for sowing and harvest windows.'
    : timeline
      ? 'Letters mark months with at least one estimated date. A mixed month spans multiple conditions.'
      : view === 'comparison'
        ? 'Scores use estimated planting opportunities. Missing readings and unavailable estimates appear as dashes.'
        : view === 'hydration'
          ? result
            ? 'Water distance 5+ means rainfall alone. Nutrient is the estimated minimum for a viable planting window.'
            : 'Tolerance extends the survival range by the indicated number of percentage points.'
          : summaryLabel +
            '     ·     Temperature bars     ·     Blue = cool     Green = temperate     Amber = warm'
  svg += text(52, y, foot, 15, muted)
  return png(svg, y + 34)
}

type Site = {
  rank: number
  x: number | null
  z: number | null
  name: string
  rock: string | null
  score: number | null
  scores: { farming: number | null; resources: number | null; fruit: number | null }
  resource_coverage_complete: boolean
}

export async function siteChart(
  version: string,
  sites: Site[],
  partial: boolean,
  priority: SiteArgs['priority'],
) {
  if (!imageOutputEnabled) return
  let svg = header('Base site comparison', version + '     /     ' + priority + ' priority')
  svg +=
    caption(48, 148, 'Rank') +
    caption(126, 148, 'Site') +
    caption(425, 148, 'Farming') +
    caption(717, 148, 'Resources') +
    caption(1000, 148, 'Fruit') +
    caption(1164, 148, 'Overall')
  sites.forEach((s, i) => {
    const y = 188 + 80 * i
    const coordinates = s.x !== null && s.z !== null ? 'X ' + s.x + '   Z ' + s.z : ''
    const details = [coordinates, s.rock?.replaceAll('_', ' ')].filter(Boolean).join('   /   ')
    const incomplete =
      !s.resource_coverage_complete || s.scores.farming === null || s.scores.resources === null
    svg +=
      rect(40, y - 24, 1240, 74, i === 0 ? '#203c40' : card, 9) +
      text(64, y + 20, '#' + s.rank, 20, muted, 700)
    svg +=
      text(126, y + 3, short(s.name, 22), 17, ink, 700) + text(126, y + 28, short(details, 35), 14, muted)
    svg += meter(425, y + 17, 189, s.scores.farming, mint) + meter(717, y + 17, 189, s.scores.resources, gold)
    svg +=
      text(1000, y + 18, fmt(s.scores.fruit), 17, blue) +
      text(1164, y + 19, fmt(s.score) + (incomplete ? '*' : ''), 23, ink, 700)
  })
  let end = 188 + 80 * sites.length
  if (!sites.length) {
    svg += text(48, end, 'No sites to rank. Try a different center or radius.', 18, ink)
    end += 40
  }
  svg += text(
    48,
    end + 12,
    'Scores out of 100    ·    * Incomplete evidence    ·    — Unknown    ·    Fruit is separate unless only fruit is selected.',
    16,
    muted,
  )
  if (partial) {
    end += 32
    svg += text(48, end + 12, 'Partial survey. Some locations or resources may have been missed.', 16, gold)
  }
  return png(svg, end + 50)
}
