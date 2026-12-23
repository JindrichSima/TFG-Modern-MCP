import { build } from 'esbuild'
import { readdirSync } from 'node:fs'

const entries = {
  main: 'src/main.ts',
  'outcrop-worker': 'src/outcrop/worker.ts',
  ...Object.fromEntries(
    readdirSync('tests')
      .filter((f) => f.endsWith('.test.ts'))
      .map((f) => [f.slice(0, -3), 'tests/' + f]),
  ),
}
await build({
  entryPoints: entries,
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  packages: 'external',
  format: 'cjs',
  platform: 'node',
  target: 'node24',
  sourcemap: true,
  sourcesContent: false,
  tsconfig: 'Data/outcropmap/tsconfig.json',
  logLevel: 'warning',
})
