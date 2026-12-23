import { resolve } from 'node:path'
import { Library } from './knowledge/search'
import { serve } from './mcp/server'
import { index } from './knowledge/indexer'

async function main() {
  const command = process.argv[2] || 'stdio'
  switch (command) {
    case 'sync':
    case 'index':
      await index(command === 'sync')
      break
    case 'stdio':
    case 'http':
      serve(new Library(resolve(process.env.STORAGE_DIR || 'storage')), command)
      break
    default:
      throw new Error('Usage: node dist/main.cjs [sync|index|stdio|http]')
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Service error')
  process.exitCode = 1
})
