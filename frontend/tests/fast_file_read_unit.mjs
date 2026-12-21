import assert from 'node:assert/strict'
import { readNoteFast, readTextFileResultFast } from '../src/app/fastFileRead.ts'

const originalFetch = globalThis.fetch
try {
  // 1. Double UTF-8 BOM: second BOM in body must be preserved (ignoreBOM: true)
  const doubleBomBody = new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x0a])
  globalThis.fetch = async () =>
    new Response(doubleBomBody, {
      status: 200,
      headers: {
        'X-Acorn-Ok': '1',
        'X-Acorn-Version': 'v1',
        'X-Acorn-Bom': '1',
        'X-Acorn-Size-Bytes': '12',
      },
    })

  const note = await readNoteFast('http://127.0.0.1:9/t/file', 'ws', 'double.md', async () => {
    throw new Error('should not fallback')
  })
  assert.equal(note.content, '\ufeffhello\n')
  assert.equal(note.has_bom, true)

  const txt = await readTextFileResultFast('http://127.0.0.1:9/t/file', 'ws', 'double.txt', async () => {
    throw new Error('should not fallback')
  })
  assert.equal(txt.ok, true)
  assert.equal(txt.content, '\ufeffhello\n')
  assert.equal(txt.size_bytes, 12)

  // 2. HTTP 404 fallback must be called EXACTLY once even if fallback throws
  globalThis.fetch = async () => new Response('', { status: 404 })
  let noteFallbackCalls = 0
  await assert.rejects(
    readNoteFast('http://127.0.0.1:9/t/file', 'ws', 'missing.md', async () => {
      noteFallbackCalls += 1
      throw new Error('IPC missing')
    }),
    /IPC missing/,
  )
  assert.equal(noteFallbackCalls, 1)

  let textFallbackCalls = 0
  await assert.rejects(
    readTextFileResultFast('http://127.0.0.1:9/t/file', 'ws', 'missing.txt', async () => {
      textFallbackCalls += 1
      throw new Error('IPC missing')
    }),
    /IPC missing/,
  )
  assert.equal(textFallbackCalls, 1)

  // 3. Non-numeric X-Acorn-Size-Bytes must yield 0 instead of NaN
  globalThis.fetch = async () =>
    new Response('ok', {
      status: 200,
      headers: {
        'X-Acorn-Ok': '1',
        'X-Acorn-Version': 'v1',
        'X-Acorn-Bom': '0',
        'X-Acorn-Size-Bytes': 'oops',
      },
    })
  const badSize = await readTextFileResultFast('http://127.0.0.1:9/t/file', 'ws', 'bad.txt', async () => {
    throw new Error('should not fallback')
  })
  assert.equal(badSize.ok, true)
  assert.equal(badSize.size_bytes, 0)

  console.log('fastFileRead unit checks passed')
} finally {
  globalThis.fetch = originalFetch
}
