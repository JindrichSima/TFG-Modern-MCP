import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { hash } from '../../knowledge/cache'
import { COMMIT } from '../guides'

export function save(path: string, data: Uint8Array | string) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.' + process.pid + '.part'
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

// All seeds come from the catalogue. Links in third-party markup and every
// redirect are checked as well. This client never receives AI credentials.
const hosts = new Set([
  'api.modrinth.com',
  'cdn.modrinth.com',
  'cdn.conczin.net',
  'gitlab.com',
  'github.com',
  'raw.githubusercontent.com',
  'user-images.githubusercontent.com',
  'github-production-user-asset-6210df.s3.amazonaws.com',
  'private-user-images.githubusercontent.com',
  'objects.githubusercontent.com',
  'i.imgur.com',
  'www.creeptech.net',
  'creeptech.net',
  'edge.forgecdn.net',
  'mediafilez.forgecdn.net',
  'media.forgecdn.net',
  'tweaked.cc',
  'bgamexl.github.io',
  'mods.twelveiterations.com',
  'wiki.createmod.net',
  'docs.advanced-peripherals.de',
  'create.fandom.com',
  'static.wikia.nocookie.net',
])
async function request(input: string, limit: number, etag?: string) {
  let url = new URL(input)
  const signal = AbortSignal.timeout(30000)
  for (let i = 0; i < 5; i++) {
    if (url.protocol !== 'https:' || !hosts.has(url.hostname) || url.port || url.username || url.password)
      throw new Error('Unsupported documentation host ' + url.hostname)
    const response = await fetch(url, {
      redirect: 'manual',
      signal,
      headers: {
        'User-Agent': 'TFC-Knowledge-MCP/1.0',
        ...(etag ? { 'If-None-Match': etag } : {}),
      },
    })
    if (response.status === 304 && etag) return
    const location = response.headers.get('location')
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel()
      url = new URL(location, url)
      continue
    }
    if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel()
      const problem = response.ok ? 'Empty or oversized resource' : 'HTTP ' + response.status
      throw new Error(problem + ' at ' + url.hostname + url.pathname)
    }
    let size = 0
    const chunks: Uint8Array[] = []
    for await (const part of response.body) {
      size += part.byteLength
      if (size > limit) throw new Error('Resource too large')
      chunks.push(part)
    }
    if (!size) throw new Error('Empty download')
    return { data: Buffer.concat(chunks), etag: response.headers.get('etag') }
  }
  throw new Error('Too many redirects')
}

export function downloader(root: string) {
  const pending = new Map<string, Promise<Buffer>>()
  async function get(url: string, limit: number, allowStale: boolean) {
    const path = join(root, 'downloads', hash(url))
    const fixed = url.startsWith('https://edge.forgecdn.net/files/') || url.includes('/' + COMMIT + '/')
    let etag: string | undefined
    let previous: Buffer | undefined
    if (existsSync(path) && existsSync(path + '.json')) {
      try {
        const saved = JSON.parse(readFileSync(path + '.json', 'utf8'))
        const data = readFileSync(path)
        if (hash(data) === saved.hash && data.length <= limit) {
          if (fixed || Date.now() - saved.time < 3600_000) return data
          etag = saved.etag
          if (allowStale) previous = data
        }
      } catch {
        /* replace partial or invalid cache entries */
      }
    }
    for (let i = 0; ; i++) {
      try {
        const result = await request(url, limit, etag)
        const data = result?.data || readFileSync(path)
        if (result) save(path, data)
        save(
          path + '.json',
          JSON.stringify({ time: Date.now(), hash: hash(data), etag: result?.etag || etag }),
        )
        return data
      } catch (e) {
        if (i >= 2 || /Unsupported|oversized|HTTP 4(?!29)/.test(String(e))) {
          if (previous) return previous
          throw e
        }
        await delay(500 * 2 ** i)
      }
    }
  }
  return (url: string, limit = 24 * 1024 ** 2, allowStale = false) => {
    const key = url + '@' + limit + ':' + allowStale
    let job = pending.get(key)
    if (!job) {
      job = get(url, limit, allowStale).finally(() => pending.delete(key))
      pending.set(key, job)
    }
    return job
  }
}
