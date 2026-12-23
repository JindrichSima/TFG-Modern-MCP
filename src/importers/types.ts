export interface SourceImage {
  /** Absolute path, or in-memory bytes, e.g. for an image in a Git tree. */
  path?: string
  bytes?: Uint8Array
  caption?: string
  url?: string
}
export interface SourceDocument {
  source: 'wiki' | 'notenoughmail' | 'tfc-guide' | 'tfg-guide' | 'outcrop' | 'mod-wiki'
  mod?: string
  category?: import('./mods/shared').Category
  sourcePriority?: 'primary' | 'supplementary' | 'unverified'
  versionVerified?: boolean
  /** Stable path/key unique within this source. */
  key: string
  title: string
  /** Markdown, including headings where possible. */
  text: string
  game: 'tfc' | 'tfg' | 'both'
  mcVersion?: string
  modVersion?: string
  dimension?: string
  url: string
  revision?: string
  kind?: string // article (default), recipe, vein, rock, biome, structure, ...
  recordId?: string
  record?: unknown
  images?: SourceImage[]
}
export interface ImportContext {
  data: string // absolute Data
  storage: string // absolute storage
  add: (doc: SourceDocument) => void
  log: (msg: string) => void
}
