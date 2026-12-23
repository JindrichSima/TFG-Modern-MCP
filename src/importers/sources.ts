import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { parse as parseYaml } from 'yaml'
import type { ImportContext, SourceDocument, SourceImage } from './types'

const wikiHost = 'https://wiki.terrafirmagreg.team'
const mailHost = 'https://notenoughmail.github.io'
const outcropRepo = 'https://github.com/PauAixala/outcropmap'
const projects: Record<string, string> = {
  kubejs_tfc: 'KubeJS TFC',
  precpros: 'Precision Prospecting',
  tfcgv: 'TFCGenViewer',
  worldjs: 'WorldJS',
  configjs: 'ConfigJS',
}

function revisionOf(root: string) {
  if (!existsSync(join(root, '.git'))) return
  try {
    return execFileSync('git', ['-c', 'safe.directory=' + root, '-C', root, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return undefined
  }
}

function files(root: string, dir: string, suffix: string): string[] {
  return readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name.endsWith(suffix))
    .map((f) => relative(root, join(f.parentPath, f.name)).split(sep).join('/'))
    .sort()
}

interface Page {
  key: string
  meta: Record<string, unknown>
  body: string
}

function markdown(root: string, key: string): Page {
  const text = readFileSync(join(root, key), 'utf8').replace(/\r\n/g, '\n')
  const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text)
  if (!header) return { key, meta: {}, body: text }
  // Keep version strings such as 2.0. As in Jekyll, the last of two "name"
  // values in WorldJS's random-selector fragment takes precedence.
  const meta = parseYaml(header[1], { schema: 'failsafe', uniqueKeys: false }) ?? {}
  return { key, meta, body: text.slice(header[0].length) }
}

// Preserve generic types in examples, e.g. Consumer<ParticleSetBuilder>.
function clean(text: string) {
  return text
    .replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[^]*?-->/g, '')
    .replace(/<span style="[^"]*top: -0\.\dem;?">([^<]+)<\/span>/g, '^$1')
    .replace(
      /<\/?(?:ModernHeader|GradientText|div|span|details|summary|figure|figcaption|a|p)(?:\s+[^>]*)?>/g,
      '',
    )
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/\{:[^}\n]*\}/g, '')
    .replace(/^:::[ \t]*(.*?)$/gm, '$1')
    .replace(/\n(?:[ \t]*\n){2,}/g, '\n\n')
    .trim()
}

// Remote links stay in Markdown. Only read an image inside the corresponding
// checkout, including the Wiki's links back to its own GitHub public directory.
function localImages(root: string, body: string, site: string): SourceImage[] {
  const images = new Map<string, SourceImage>()
  const base = join(realpathSync(root), site === wikiHost ? 'public' : 'assets/images') + sep
  for (const match of body.matchAll(/!\[([^\]]*)\]\(([^)]+)\)|<img\b[^>]*>/gi)) {
    const src = match[2] ?? match[0].match(/\bsrc=["']([^"']+)["']/i)?.[1]
    if (!src) continue
    const caption = match[1] ?? match[0].match(/\balt=["']([^"']+)["']/i)?.[1]
    let url: URL, name: string
    try {
      url = new URL(src, site)
      name = decodeURIComponent(url.pathname)
    } catch {
      continue
    }
    if (site === wikiHost) {
      if (
        url.origin === 'https://github.com' &&
        /^\/TerraFirmaGreg-Team\/Wiki\/blob\/[^/]+\/public\//.test(name)
      ) {
        name = name.replace(/^\/TerraFirmaGreg-Team\/Wiki\/blob\/[^/]+/, '')
      } else if (url.origin === site) name = '/public' + name
      else continue
    } else if (url.origin !== site || !name.startsWith('/assets/images/')) continue
    if (!/\.(?:png|webp|gif|jpe?g)$/i.test(name) || name.includes('\0')) continue
    const path = join(root, name)
    if (!path.startsWith(root + sep) || !existsSync(path) || !realpathSync(path).startsWith(base)) continue
    images.set(path, { path, caption, url: url.href })
  }
  return [...images.values()]
}

function wiki(ctx: ImportContext) {
  const root = join(ctx.data, 'Wiki')
  const revision = revisionOf(root)
  for (const key of files(root, 'docs/modern/en_us', '.md')) {
    if (key.endsWith('/index.md')) continue
    const { meta, body } = markdown(root, key)
    const text = clean(body)
    if (!text) continue
    const title = String(meta.title ?? text.match(/^# (.+)$/m)?.[1] ?? key)
    const modVersion = key.match(/\/(?:major-changelogs\/|upgrade-guides\/from-[\d.]+-to-)([\d.]+)\.md$/)?.[1]
    ctx.add({
      source: 'wiki',
      key,
      title,
      text,
      game: 'tfg',
      mcVersion: '1.20.1',
      modVersion,
      url: wikiHost + key.slice(4, -3),
      revision,
      images: localImages(root, body, wikiHost),
    })
  }
}

// NotEnoughMail uses custom Jekyll tags. Read the text values and replacement
// dictionaries, without running Ruby plugins, fetching includes or building the site.
function replacements(body: string) {
  const values = new Map<string, string>()
  for (const [, name, value] of body.matchAll(/{%\s*capture (\w+)\s*%}([\s\S]*?){%\s*endcapture\s*%}/g)) {
    values.set(name, value.trim())
  }
  const map = body.match(/{% map replacements %}([\s\S]*?){% endmap %}/)?.[1] ?? ''
  for (const line of map.trim().split('\n')) {
    const match = line.match(/^{% (\w+)\s*%}(.*){% end_\1 %}$/) ?? line.match(/^{% (\w+) (.*?)\s*%}$/)
    if (match) values.set('replacements.' + match[1], match[2].replace(/\\([{}])/g, '$1'))
  }
  return values
}

function liquidText(text: string, page: Page, links: Map<string, string>, parent?: Page) {
  const vars = replacements((parent?.body ?? '') + '\n' + page.body)
  vars.set('page.title', String(page.meta.title ?? ''))
  vars.set('page.anchor', String(page.meta.anchor ?? ''))
  text = text.replace(/{%\s*(comment|capture|map)\b[^]*?{%\s*end\1\s*%}/g, '')
  // Two fragments use simple list loops for their method names or arguments.
  const lists = new Map<string, string[]>()
  text = text.replace(/{% list (\w+) %}([^]*?){%\s*endlist %}/g, (_, key, block: string) => {
    lists.set(
      key,
      [...block.matchAll(/{% (\w+) %}/g)].map((m) => m[1]),
    )
    return ''
  })
  text = text.replace(/{% for l in page.layers %}([^]*?){% endfor %}/g, (_, block: string) =>
    (page.meta.layers as { l: string[] }[])
      .map(({ l }) => block.replace(/{{ l\['l'\]\[(\d)\] }}/g, (_, i) => l[i]))
      .join(''),
  )
  text = text.replace(
    /{% for (\w+) in (ranges|squishes) %}([^]*?){% endfor %}/g,
    (_, name, key, block: string) =>
      (lists.get(key) ?? []).map((item) => block.replaceAll('{{ ' + name + ' }}', item)).join(''),
  )
  // Index the actual fragments below, skipping the template loops on their parent pages.
  text = text
    .replace(/{% for [^%]+%}(?:(?!{% for )[^])*?{% endfor %}/g, '')
    .replace(/{% for [^%]+%}[^]*?{% endfor %}/g, '')
  for (let depth = 0; depth < 4; depth++) {
    text = text
      .replace(/\[\[\s*(\w+)\s*\]\]/g, (_, name) => vars.get('replacements.' + name) ?? '')
      .replace(/{{\s*([\w.]+)\s*}}/g, (_, name) => vars.get(name) ?? '')
  }
  return clean(
    text
      .replace(/{% link ([^%]+?) %}/g, (_, path) => links.get(path) ?? path)
      .replace(/{% (in_)?(range_unit|unit|range)\s*([^%]*)%}/g, (_, prefix, type, raw: string) => {
        const [min, max, brackets = ''] = type === 'range' ? raw.trim().split(',') : ['0', '1']
        return (
          (prefix ? 'in the range ' : '') +
          (brackets.includes('(') ? '(' : '[') +
          (min || '-∞') +
          ', ' +
          (max || '∞') +
          (brackets.includes(')') ? ')' : ']')
        )
      })
      .replace(/{% color ([\da-f]+)[^%]*%}/gi, '#$1')
      .replace(/{% include enum_list\.html [^%]*values='([^']+)'[^%]*%}/g, '$1')
      .replace(/{[%{][^]*?[%}]}/g, ''),
  )
}

function fragmentText(page: Page) {
  const m = page.meta
  const kind = (m.cat as string[])[2]
  const parts = [m.desc, m.tagline, m.exp]
  const indent = (value: unknown, spaces: number) => String(value).replace(/^/gm, ' '.repeat(spaces))
  const code = (value: string) => '\n```js\n' + value + '\n```'
  let example: string | undefined
  if (kind === 'recipe' || kind === 'data') {
    const method =
      kind === 'recipe' ? `event.recipes.${m.mod}.${m.func ?? m.anchor}` : `event.${m.method ?? m.anchor}`
    const event = kind === 'recipe' ? 'ServerEvents.recipes' : (m.group ?? 'TFCEvents') + '.data'
    parts.push(
      '### Method Signature',
      code(`${method}(\n${indent(m.sig, 4)}\n)${m.sig_add ? '\n' + m.sig_add : ''}`),
    )
    const extra = m.example_add ? '\n' + indent(m.example_add, 4) : ''
    example = `${event}(event => {\n    ${method}(\n${indent(m.example, 8)}\n    )${extra}\n})`
  } else if (kind === 'command') {
    parts.push(
      '`/kubejs_tfc ' + m.form + '`',
      (m.args as string[] | undefined)?.map((arg) => '- ' + arg).join('\n'),
    )
  } else if (kind === 'event') {
    parts.push(`Script type: ${m.type}_scripts`)
    example = `TFCEvents.${m.name}(${m.target ? "'" + m.target + "', " : ''}event => {\n${indent(m.example, 4)}\n})`
  } else if (m.example) {
    const registries: Record<string, string> = {
      block: 'block',
      item: 'item',
      reg: String(m.reg),
      conf_feature: 'minecraft:configured_feature',
      feature: 'worldgen/configured_feature',
      biome_mod: 'neoforge:biome_modifier',
      biome_squisher: 'biomesquisher:' + (m.reg ?? m.anchor),
    }
    const group =
      kind === 'reg'
        ? (m.group ?? 'StartupEvents')
        : ['block', 'item'].includes(kind)
          ? 'StartupEvents'
          : 'ServerEvents'
    const type = kind === 'conf_feature' ? 'tfc:' + m.type : m.type
    const name = m.name ?? (['feature', 'conf_feature'].includes(kind) ? m.type : (m.reg ?? m.anchor))
    if (type) parts.push('Type: `' + type + '`')
    if (m.inherit) parts.push(`Inherits methods from [${m['inherit-display']}](${m.inherit}).`)
    if (m.wiki_link) parts.push(m.wiki_link)
    example = `${group}.registry('${registries[kind]}', event => {\n    event.create('${name}'${type ? ", '" + type + "'" : ''})\n${indent(m.example, 8)}\n})`
  }
  parts.push(page.body)
  if (example) parts.push('### Example', code(example))
  return parts.filter(Boolean).join('\n\n')
}

function notEnoughMail(ctx: ImportContext) {
  const root = join(ctx.data, 'notenoughmail.github.io')
  const revision = revisionOf(root)
  const github = 'https://github.com/Notenoughmail/notenoughmail.github.io/blob/' + (revision ?? 'main') + '/'
  const pages = Object.keys(projects)
    .flatMap((dir) => files(root, dir, '.md'))
    .map((key) => markdown(root, key))
  const links = new Map<string, string>()
  const parents = new Map<string, Page>()
  const minecraftVersions = new Map<string, string>()
  for (const page of pages) {
    links.set(page.key, page.meta.permalink ? mailHost + page.meta.permalink : github + page.key)
    if (/^[^/]+\/index\.md$/.test(page.key)) {
      for (const [, version, major] of page.body.matchAll(/^## \[([\d.]+)\].*\n\s*Version (\d+)\.x/gm)) {
        minecraftVersions.set(page.key.split('/')[0] + '/' + major, version)
      }
    }
    for (const [, project, version, kind] of page.body.matchAll(
      /fragments(?:_replace)?:[^']*'([^']+)', '([^']+)', '([^']+)'/g,
    )) {
      parents.set([project, version, kind].join('/'), page)
    }
  }
  for (const page of pages) {
    const { key, meta, body } = page
    const [project, version] = key.split('/')
    const text = liquidText(body, page, links)
    if (!text.replace(/^#+ .*$/gm, '').trim()) continue
    const title = String(meta.title ?? key)
    const modVersion = meta.version == null ? undefined : String(meta.version)
    const mcVersion = /^1\.\d+\.\d+$/.test(version)
      ? version
      : minecraftVersions.get(project + '/' + modVersion?.split('.')[0])
    ctx.add({
      source: 'notenoughmail',
      key,
      game: 'tfc',
      revision,
      text,
      mcVersion,
      modVersion,
      title: title.startsWith(projects[project]) ? title : projects[project] + ' — ' + title,
      url: links.get(key)!,
      images: localImages(root, body, mailHost),
    })
  }
  for (const key of files(root, 'collections/_fragments', '.md')) {
    const [, , project, mcVersion] = key.split('/')
    if (!Object.hasOwn(projects, project)) continue
    const page = markdown(root, key)
    const { cat, title, anchor } = page.meta
    const kind = (cat as string[])[2]
    const parent = parents.get([project, mcVersion, kind].join('/'))
    const text = liquidText(fragmentText(page), page, links, parent)
    // fluid_container.md has a misspelled category and is absent on the rendered site.
    const url =
      parent && (cat as string[])[0] === project ? links.get(parent.key) + '#' + anchor : github + key
    ctx.add({
      source: 'notenoughmail',
      key,
      game: 'tfc',
      mcVersion,
      revision,
      text,
      url,
      title: [projects[project], parent?.meta.title ?? kind, clean(String(title))].join(' — '),
      images: localImages(root, text, mailHost),
    })
  }
}

type Row = Record<string, unknown>
interface Vein extends Row {
  min_y: number
  max_y: number
  blocks: Record<string, { block: string }[]>
}
interface Recipe extends Row {
  recipeId: string
  input: { item?: string; tag?: string }
  result: { item: string; count?: number }
  rules: string[]
}

function recipeText(recipe: Recipe) {
  const { input, recipeId, result, rules, tier } = recipe
  return [
    `Anvil recipe ${recipeId} (tier ${tier})`,
    `Input: ${input.item ?? '#' + input.tag}`,
    `Output: ${result.count ?? 1} × ${result.item}`,
    `Finishing rules: ${rules.join(', ')}`,
  ].join('\n')
}

function veinText(vein: Vein) {
  const { blocks, min_y, max_y, ...params } = vein
  const projected = vein.project ? 'relative to surface' : 'absolute'
  return [
    `Configured Y range (${projected}): ${min_y} to ${max_y}`,
    `Host blocks: ${Object.keys(blocks).join(', ')}`,
    JSON.stringify(params),
    `Generated blocks: ${[
      ...new Set(
        Object.values(blocks)
          .flat()
          .map((x) => x.block),
      ),
    ].join(', ')}`,
  ].join('\n')
}

// Keep each original record intact for exact lookup. The text is a smaller
// search representation, especially for large per-host ore distributions.
function outcropTables(ctx: ImportContext, root: string, revision?: string) {
  for (const profile of ['tfc-1.20', 'tfg']) {
    const game = profile === 'tfg' ? 'tfg' : 'tfc'
    const modVersion = game === 'tfg' ? '0.13.8' : undefined
    const base = 'src/data/' + profile
    const paths = files(root, base, '.json')
    const dimensions = new Map<string, string>()
    for (const path of paths) {
      const file = path.slice(base.length + 1, -5)
      if (file === 'biome-palette' || file === 'vein-verification') continue
      const data = JSON.parse(readFileSync(join(root, path), 'utf8'))
      const url = `${outcropRepo}/blob/${revision ?? 'master'}/${path}`
      function add(kind: string, recordId: string, record: Row, dimension?: string, summary?: string) {
        const label =
          kind === 'recipe' ? 'anvil recipe' : kind === 'vein' ? 'ore vein' : kind.replaceAll('_', ' ')
        const location = dimension === 'nether' ? 'Beneath (nether)' : dimension
        const title = [game.toUpperCase(), location, label, recordId.replaceAll('_', ' ')]
          .filter(Boolean)
          .join(' — ')
        ctx.add({
          source: 'outcrop',
          key: path + '#' + kind + '/' + recordId,
          revision,
          url,
          game,
          mcVersion: '1.20.1',
          modVersion,
          dimension,
          kind,
          recordId,
          record,
          title,
          text: recordId + '\n' + (summary ?? JSON.stringify(record)),
        })
      }
      if (file === 'anvil-recipes') {
        for (const [id, row] of Object.entries<Recipe>(data.recipes))
          add('recipe', id, row, undefined, recipeText(row))
      } else if (file === 'anvil') {
        for (const [id, delta] of Object.entries(data.actions)) add('action', id, { id, delta })
      } else if (/^veins(?:-|$)/.test(file)) {
        const dimension = file.split('-')[1] ?? 'overworld'
        for (const [id, row] of Object.entries<Vein>(data.veins)) {
          dimensions.set(id, dimension)
          add('vein', id, row, dimension, veinText(row))
        }
      } else if (file === 'climate-ranges') {
        for (const [id, row] of Object.entries<Row>(data.ranges)) add('climate', id, row, 'overworld')
      } else if (file === 'kaolin') {
        add('kaolin', 'kaolin', data, 'overworld')
      } else if (file === 'rocks') {
        for (const [id, row] of Object.entries<Row>(data.rocks)) add('rock', id, row, 'overworld')
        if (data.rockLayers) add('rock_layers', 'overworld', data.rockLayers, 'overworld')
      } else if (file === 'rock-categories') {
        for (const [id, category] of Object.entries(data.rocks))
          add('rock_category', id, { id, category }, 'overworld')
      } else if (file.startsWith('rock-layers')) {
        const dimension = file.endsWith('-beneath') ? 'nether' : 'overworld'
        add('rock_layers', dimension, data, dimension)
      } else if (file === 'biomes') {
        for (const [id, row] of Object.entries<Row>(data.biomes ?? {})) add('biome', id, row, 'overworld')
        for (const [id, name] of Object.entries(data.names ?? {})) add('biome', id, { id, name }, 'overworld')
      } else if (file === 'biome-tags') {
        for (const [id, biomes] of Object.entries(data.tags))
          add('biome_tag', id, { id, biomes }, id.startsWith('tfg:nether/') ? 'nether' : 'overworld')
      } else if (file === 'biome-heights') {
        for (const [id, row] of Object.entries<Row>(data.biomes)) add('biome_height', id, row, 'overworld')
      } else if (file === 'biome-rivers') {
        add('river_order', 'order', { order: data.order }, 'overworld')
        for (const [id, type] of Object.entries(data.biomes))
          add('biome_river', id, { id, type }, 'overworld')
      } else if (file === 'structures') {
        for (const set of data.sets) add('structure', set.id, set, set.dimension)
      } else if (file.startsWith('dimensions/')) {
        const dimension = file.slice('dimensions/'.length).replace(/^beneath$/, 'nether')
        // Several climate regions can select the same biome. Keep all of them.
        const biomes = new Map<string, Row[]>()
        for (const { biome, parameters } of data.biomes) {
          if (!biomes.has(biome)) biomes.set(biome, [])
          biomes.get(biome)!.push(parameters)
        }
        const { id, minY, height, seaLevel } = data
        add(
          'dimension',
          id,
          data,
          dimension,
          JSON.stringify({ id, minY, height, seaLevel, biomes: [...biomes.keys()] }),
        )
        for (const [key, parameters] of biomes) add('biome', key, { biome: key, parameters }, dimension)
      } else ctx.log('Unknown OutCrop data table: ' + path)
    }
    const path = base + '/vein-verification.json'
    if (paths.includes(path)) {
      const { veins, depth, _meta } = JSON.parse(readFileSync(join(root, path), 'utf8'))
      for (const [id, record] of Object.entries<Row>({ ...veins, depth })) {
        const dimension = id === 'depth' ? 'overworld' : dimensions.get(id === 'kaolin' ? 'kaolin_disc' : id)
        ctx.add({
          source: 'outcrop',
          key: path + '#' + id,
          revision,
          game,
          url: `${outcropRepo}/blob/${revision ?? 'master'}/${path}`,
          title: 'TFG — OutCrop marker verification — ' + id,
          text: _meta.source + '\n' + id + '\n' + JSON.stringify(record),
          mcVersion: '1.20.1',
          dimension,
          kind: 'verification',
          recordId: id,
          record: { ...record, measured: _meta.measured, world: _meta.world },
        })
      }
    }
  }
}

export async function importSources(
  ctx: ImportContext,
  guides: { id: string; markdown: string }[],
): Promise<void> {
  wiki(ctx)
  notEnoughMail(ctx)
  const root = join(ctx.data, 'outcropmap')
  const revision = revisionOf(root)
  outcropTables(ctx, root, revision)
  for (const { id, markdown } of guides) {
    const game = id.startsWith('tfg-') ? 'tfg' : id.startsWith('tfc-') ? 'tfc' : 'both'
    ctx.add({
      source: 'outcrop',
      key: 'guides/' + id,
      title: markdown.match(/^# (.+)$/m)?.[1] ?? id,
      text: markdown,
      game,
      mcVersion: '1.20.1',
      modVersion: game === 'tfg' ? '0.13.8' : undefined,
      url: 'https://outcropmap.com/' + id + '.html',
      revision,
    })
  }
}
