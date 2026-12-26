import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom' })

try {
  const { formatMetadataPropertyKey, noteBadges } = await server.ssrLoadModule(
    '/src/app/commandMetadata.svelte.ts',
  )

  // formatMetadataPropertyKey
  assert.equal(formatMetadataPropertyKey('status'), 'status')
  assert.equal(formatMetadataPropertyKey('due_date'), 'due_date')
  assert.equal(formatMetadataPropertyKey(''), '')
  assert.equal(formatMetadataPropertyKey('first name'), '"first name"')
  assert.equal(formatMetadataPropertyKey('a:b'), '"a:b"')
  assert.equal(formatMetadataPropertyKey('a=b'), '"a=b"')
  assert.equal(formatMetadataPropertyKey('a~b'), '"a~b"')
  assert.equal(formatMetadataPropertyKey('#tag'), '"#tag"')
  assert.equal(formatMetadataPropertyKey('mid#ok'), 'mid#ok')
  assert.equal(formatMetadataPropertyKey('say "hi"\\now'), '"say \\"hi\\"\\\\now"')
  assert.equal(formatMetadataPropertyKey("owner's"), `"owner's"`)

  // noteBadges: empty lists
  assert.deepEqual(
    noteBadges({ path: 'empty.md', properties: [], tags: [] }),
    { props: [], tags: [], overflow: 0 },
  )

  // noteBadges: within cap preserves order and duplicates
  assert.deepEqual(
    noteBadges({
      path: 'simple.md',
      properties: [
        { key: 'tag', value: 'a', type: 'string' },
        { key: 'tag', value: 'a', type: 'string' },
      ],
      tags: ['work', 'work'],
    }),
    {
      props: [
        { key: 'tag', value: 'a', type: 'string' },
        { key: 'tag', value: 'a', type: 'string' },
      ],
      tags: ['work', 'work'],
      overflow: 0,
    },
  )

  // noteBadges: reserves up to 3 slots for tags when properties exceed remaining cap
  const manyProps = Array.from({ length: 5 }, (_, i) => ({
    key: `k${i}`,
    value: `v${i}`,
    type: 'string',
  }))
  const manyTags = ['t1', 't2', 't3', 't4', 't5']
  assert.deepEqual(
    noteBadges({ path: 'dense.md', properties: manyProps, tags: manyTags }),
    {
      props: manyProps.slice(0, 3),
      tags: manyTags.slice(0, 3),
      overflow: 4,
    },
  )

  // noteBadges: fewer than 3 tags frees remaining slots for properties
  assert.deepEqual(
    noteBadges({ path: 'few-tags.md', properties: manyProps, tags: ['only'] }),
    {
      props: manyProps.slice(0, 5),
      tags: ['only'],
      overflow: 0,
    },
  )

  // noteBadges: fewer properties than propCap frees remaining slots for tags
  assert.deepEqual(
    noteBadges({ path: 'few-props.md', properties: manyProps.slice(0, 1), tags: manyTags }),
    {
      props: manyProps.slice(0, 1),
      tags: manyTags.slice(0, 5),
      overflow: 0,
    },
  )

  // noteBadges: custom maxBadges including 0
  assert.deepEqual(
    noteBadges({ path: 'cap4.md', properties: manyProps, tags: manyTags }, 4),
    {
      props: manyProps.slice(0, 1),
      tags: manyTags.slice(0, 3),
      overflow: 6,
    },
  )
  assert.deepEqual(
    noteBadges({ path: 'cap0.md', properties: manyProps, tags: manyTags }, 0),
    {
      props: [],
      tags: [],
      overflow: 10,
    },
  )

  console.log('command_metadata_unit checks passed')
} finally {
  await server.close()
}
