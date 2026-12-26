import assert from 'node:assert/strict'
import { createServer } from 'vite'

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })
const previousWindow = globalThis.window

try {
  const { createEmbedLoaders } = await server.ssrLoadModule('/src/editor/embedLoaders.ts')

  let workspaceId = 'ws-1'
  let resolveCalls = 0
  let readCalls = 0
  let resolveImpl = async (_ws, _note, src) => ({ path: src, fragment: '' })
  let readImpl = async (_ws, path) => ({ ok: true, path, content: 'hello', version: 'v1', has_bom: false })

  globalThis.window = {
    pywebview: {
      api: {
        resolve_note_link: (ws, note, src) => {
          resolveCalls += 1
          return resolveImpl(ws, note, src)
        },
        read_text_file: (ws, path) => {
          readCalls += 1
          return readImpl(ws, path)
        },
      },
    },
  }

  const loaders = createEmbedLoaders({
    getWorkspaceId: () => workspaceId,
    getWorkspaceFileReadUrl: () => '',
  })

  // Text embed: in-flight deduplication + BOM strip + language detection
  const gate = deferred()
  resolveImpl = async (_ws, _note, src) => {
    await gate.promise
    return { path: src, fragment: '' }
  }
  readImpl = async (_ws, path) => ({
    ok: true,
    path,
    content: '\uFEFFprint("hi")\n',
    version: 'v1',
    has_bom: true,
  })
  const p1 = loaders.loadTextEmbedInFlight('app.py', 'App', 'index.md')
  const p2 = loaders.loadTextEmbedInFlight('app.py', 'App', 'index.md')
  assert.equal(p1, p2, 'concurrent identical text embed calls share the same promise')
  gate.resolve()
  const textOk = await p1
  assert.equal(textOk.ok, true)
  assert.equal(textOk.content, 'print("hi")\n')
  assert.equal(textOk.truncated, false)
  assert.equal(textOk.language, 'Python')
  assert.equal(resolveCalls, 1)
  assert.equal(readCalls, 1)

  // clearEmbedCaches drops active in-flight entry; old settlement does not evict newer entry
  const oldGate = deferred()
  const newGate = deferred()
  let callNum = 0
  resolveImpl = async (_ws, _note, src) => {
    callNum += 1
    await (callNum === 1 ? oldGate.promise : newGate.promise)
    return { path: src, fragment: '' }
  }
  readImpl = async (_ws, path) => ({
    ok: true,
    path,
    content: callNum === 1 ? 'old' : 'new',
    version: 'v1',
    has_bom: false,
  })
  const stalePromise = loaders.loadTextEmbedInFlight('a.txt', 'A', 'note.md')
  loaders.clearEmbedCaches()
  const freshPromise = loaders.loadTextEmbedInFlight('a.txt', 'A', 'note.md')
  const freshDup = loaders.loadTextEmbedInFlight('a.txt', 'A', 'note.md')
  assert.notEqual(stalePromise, freshPromise)
  assert.equal(freshPromise, freshDup)
  oldGate.resolve()
  await stalePromise
  const stillFresh = loaders.loadTextEmbedInFlight('a.txt', 'A', 'note.md')
  assert.equal(stillFresh, freshPromise, 'settling cleared promise must not evict new in-flight entry')
  newGate.resolve()
  const freshResult = await freshPromise
  assert.equal(freshResult.ok, true)
  assert.equal(freshResult.content, 'new')

  // Text embed: unsupported source path, fragment, and error reasons
  const unsupportedSource = await loaders.loadTextEmbedInFlight('photo.png', 'Photo', 'note.md')
  assert.equal(unsupportedSource.ok, false)
  assert.match(unsupportedSource.message, /does not support text previews/)

  resolveImpl = async () => ({ path: 'a.txt', fragment: 'line-1' })
  const withFrag = await loaders.loadTextEmbedInFlight('a.txt', 'A', 'note.md')
  assert.equal(withFrag.ok, false)
  assert.match(withFrag.message, /fragments/)

  resolveImpl = async () => ({ path: 'other.png', fragment: '' })
  const resolvedUnsupported = await loaders.loadTextEmbedInFlight('a.txt', 'A', 'note.md')
  assert.equal(resolvedUnsupported.ok, false)
  assert.match(resolvedUnsupported.message, /does not support text previews/)

  resolveImpl = async (_ws, _note, src) => ({ path: src, fragment: '' })
  const textErrors = [
    [{ ok: false, path: 'big.txt', reason: 'too_large', max_bytes: 2 * 1024 * 1024 }, /limited to 2 MB/],
    [{ ok: false, path: 'bin.txt', reason: 'binary' }, /binary data/],
    [{ ok: false, path: 'enc.txt', reason: 'encoding' }, /unsupported text encoding/],
  ]
  for (const [payload, pattern] of textErrors) {
    readImpl = async () => payload
    const res = await loaders.loadTextEmbedInFlight(payload.path, 'L', 'note.md')
    assert.equal(res.ok, false)
    assert.match(res.message, pattern)
  }

  resolveImpl = async () => { throw new Error('missing') }
  const textThrown = await loaders.loadTextEmbedInFlight('missing.txt', 'Missing', 'note.md')
  assert.equal(textThrown.ok, false)
  assert.equal(textThrown.path, undefined)
  assert.match(textThrown.message, /Could not load this text preview/)

  // Markdown embed: in-flight deduplication + BOM & frontmatter stripping
  resolveCalls = 0
  readCalls = 0
  const mdGate = deferred()
  resolveImpl = async (_ws, _note, src) => {
    await mdGate.promise
    return { path: src, fragment: '' }
  }
  readImpl = async (_ws, path) => ({
    ok: true,
    path,
    content: '\uFEFF---\ntitle: Embedded\n---\n# Heading\nBody line\n',
    version: 'v1',
    has_bom: true,
  })
  const m1 = loaders.loadMarkdownNoteEmbedInFlight('sub.md', 'Sub', 'host.md')
  const m2 = loaders.loadMarkdownNoteEmbedInFlight('sub.md', 'Sub', 'host.md')
  assert.equal(m1, m2)
  mdGate.resolve()
  const mdOk = await m1
  assert.equal(mdOk.ok, true)
  assert.equal(mdOk.content, '# Heading\nBody line\n')
  assert.equal(resolveCalls, 1)
  assert.equal(readCalls, 1)

  // Markdown embed: self-embed, fragment, unsupported source/target, and read errors
  resolveImpl = async () => ({ path: 'folder/host.md', fragment: '' })
  const selfEmbed = await loaders.loadMarkdownNoteEmbedInFlight('../folder/host.md', 'Self', 'folder/host.md')
  assert.equal(selfEmbed.ok, false)
  assert.match(selfEmbed.message, /cannot embed itself/)

  resolveImpl = async () => ({ path: 'other.md', fragment: 'sec' })
  const mdFrag = await loaders.loadMarkdownNoteEmbedInFlight('other.md', 'Other', 'host.md')
  assert.equal(mdFrag.ok, false)
  assert.match(mdFrag.message, /section fragments/)

  const mdBadExt = await loaders.loadMarkdownNoteEmbedInFlight('plain.txt', 'Txt', 'host.md')
  assert.equal(mdBadExt.ok, false)
  assert.match(mdBadExt.message, /not a supported Markdown note/)

  resolveImpl = async () => ({ path: 'redirect.txt', fragment: '' })
  const mdBadTarget = await loaders.loadMarkdownNoteEmbedInFlight('alias.md', 'Alias', 'host.md')
  assert.equal(mdBadTarget.ok, false)
  assert.match(mdBadTarget.message, /not a supported Markdown note/)

  resolveImpl = async (_ws, _note, src) => ({ path: src, fragment: '' })
  const mdErrors = [
    [{ ok: false, path: 'big.md', reason: 'too_large', max_bytes: 3 * 1024 * 1024 }, /limited to 3 MB/],
    [{ ok: false, path: 'bin.md', reason: 'binary' }, /binary data/],
    [{ ok: false, path: 'enc.md', reason: 'encoding' }, /unsupported text encoding/],
  ]
  for (const [payload, pattern] of mdErrors) {
    readImpl = async () => payload
    const res = await loaders.loadMarkdownNoteEmbedInFlight(payload.path, 'L', 'host.md')
    assert.equal(res.ok, false)
    assert.match(res.message, pattern)
  }

  // Graceful fallback when pywebview API is unavailable
  globalThis.window = {}
  const noTextApi = await loaders.loadTextEmbedInFlight('a.txt', 'A', 'host.md')
  assert.equal(noTextApi.ok, false)
  assert.match(noTextApi.message, /unavailable/)
  const noMdApi = await loaders.loadMarkdownNoteEmbedInFlight('a.md', 'A', 'host.md')
  assert.equal(noMdApi.ok, false)
  assert.match(noMdApi.message, /unavailable/)

  // Ensure different workspace IDs do not share an in-flight key
  const wsGate = deferred()
  let seenWs = []
  globalThis.window = {
    pywebview: {
      api: {
        resolve_note_link: async (ws, _note, src) => {
          seenWs.push(ws)
          await wsGate.promise
          return { path: src, fragment: '' }
        },
        read_text_file: async (ws, path) => ({
          ok: true,
          path,
          content: ws,
          version: 'v1',
          has_bom: false,
        }),
      },
    },
  }
  workspaceId = 'ws-A'
  const wa = loaders.loadTextEmbedInFlight('shared.txt', 'S', 'note.md')
  workspaceId = 'ws-B'
  const wb = loaders.loadTextEmbedInFlight('shared.txt', 'S', 'note.md')
  assert.notEqual(wa, wb)
  wsGate.resolve()
  assert.deepEqual(seenWs, ['ws-A', 'ws-B'])
  assert.equal((await wa).content, 'ws-A')
  assert.equal((await wb).content, 'ws-B')

  console.log('embed_loaders_unit checks passed')
} finally {
  if (previousWindow === undefined) {
    delete globalThis.window
  } else {
    globalThis.window = previousWindow
  }
  await server.close()
}
