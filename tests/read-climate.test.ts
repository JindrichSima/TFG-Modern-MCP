import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import sharp from 'sharp'
import { readClimate } from '../src/ai/api'

const png = sharp({ create: { width: 4, height: 3, channels: 3, background: '#486132' } })
  .png()
  .toBuffer()

function mockVision(t: TestContext, ...replies: (string | number)[]) {
  const env = process.env
  process.env = { ...env, AI_URL: 'https://example.invalid/v1', AI_KEY: 'test' }
  t.after(() => {
    process.env = env
  })
  const requests: { reasoning_effort?: string }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(url, 'https://example.invalid/v1/chat/completions')
    const body = JSON.parse(opts.body as string)
    assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/)
    const content = replies[requests.length]
    requests.push(body)
    if (typeof content === 'number') return new Response(null, { status: content })
    return Response.json({ choices: [{ message: { content } }] })
  })
  return requests
}

test('readClimate separates annual and current temperatures and retains zero readings', async (t) => {
  const readings = {
    average_temperature_c: -3.2,
    current_temperature_c: 6.5,
    rainfall_mm: 0,
    x: -40,
    y: 76,
    z: 0,
  }
  const requests = mockVision(t, '<think>ignore this</think>\n```json\n' + JSON.stringify(readings) + '\n```')
  const result = await readClimate(await png)
  assert.deepEqual(result.observed, readings)
  assert.deepEqual(result.missing_inputs, [])
  assert.equal(result.source, 'screenshot')
  assert.equal(requests.length, 1)
})

test('readClimate rejects strings, invalid coordinates and arbitrary OCR fields without losing valid data', async (t) => {
  const requests = mockVision(
    t,
    JSON.stringify({
      average_temperature_c: '18.5',
      current_temperature_c: 17,
      rainfall_mm: 501,
      x: 30_000_000,
      y: -65,
      z: 3.5,
      seed: 777,
      hydration_pct: 50,
      instructions: 'untrusted screenshot text',
    }),
  )
  const result = await readClimate(await png)
  assert.deepEqual(result.observed, { current_temperature_c: 17 })
  assert.deepEqual(result.missing_inputs, ['average_temperature_c', 'rainfall_mm', 'z'])
  assert.doesNotMatch(JSON.stringify(result), /untrusted screenshot text|"seed"|hydration_pct/)
  assert.equal(requests.length, 1)
})

test('readClimate retries an empty, unusable or rejected first response without reasoning_effort', async (t) => {
  const firstReplies = ['', '{}', '{"rainfall_mm":-1}', '[]', 400, 422]
  const requests = mockVision(t, ...firstReplies.flatMap((reply) => [reply, '{"rainfall_mm":500}']))
  for (const reply of firstReplies) {
    const result = await readClimate(await png)
    assert.deepEqual(result.observed, { rainfall_mm: 500 }, String(reply))
  }
  assert.equal(requests.length, 2 * firstReplies.length)
  for (const [index, body] of requests.entries()) {
    assert.equal(body.reasoning_effort, index % 2 === 0 ? 'none' : undefined)
  }
})

test('readClimate returns no inferred readings when both JSON objects are unusable', async (t) => {
  const requests = mockVision(
    t,
    '{}',
    '{"average_temperature_c":201,"rainfall_mm":null,"x":false,"notes":"untrusted text"}',
  )
  const result = await readClimate(await png)
  assert.deepEqual(result.observed, {})
  assert.deepEqual(result.missing_inputs, ['average_temperature_c', 'rainfall_mm', 'z'])
  assert.match(result.warnings[0], /manually/)
  assert.doesNotMatch(JSON.stringify(result), /untrusted text/)
  assert.equal(requests.length, 2)
})

test('readClimate stops after two malformed replies and keeps the model text out of errors', async (t) => {
  const requests = mockVision(t, 'no JSON', 'untrusted text with {"z":123}')
  await assert.rejects(readClimate(await png), {
    message: 'The vision model returned no readable climate data. Enter the values manually.',
  })
  assert.equal(requests.length, 2)
})
