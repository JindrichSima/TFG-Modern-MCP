import { z } from 'zod/v4'

// This setting controls outgoing MCP attachments only. Screenshot input and
// indexing still need to process images when output is disabled.
const output = z.stringbool().default(true).safeParse(process.env.MCP_OUTPUT_IMAGES)
if (!output.success) throw new Error('Set MCP_OUTPUT_IMAGES to true or false.')
export const imageOutputEnabled = output.data
