import type { FileReadOutcome } from './fileSession.svelte'
import type { LoadedFileSnapshot, TextFileReadResult } from './sharedTypes'

function buildFileUrl(baseUrl: string, workspaceId: string, filePath: string, kind: 'note' | 'text'): string {
  const params = new URLSearchParams({ workspace: workspaceId, path: filePath, kind })
  return `${baseUrl}?${params}`
}

export async function readNoteFast(
  fileReadUrl: string,
  workspaceId: string,
  notePath: string,
  fallback: () => Promise<LoadedFileSnapshot>,
): Promise<LoadedFileSnapshot> {
  if (!fileReadUrl) return await fallback()
  try {
    const resp = await fetch(buildFileUrl(fileReadUrl, workspaceId, notePath, 'note'), { cache: 'no-store' })
    if (!resp.ok || resp.headers.get('X-Acorn-Ok') !== '1') return await fallback()
    const content = await resp.text()
    const version = resp.headers.get('X-Acorn-Version') ?? ''
    const hasBom = resp.headers.get('X-Acorn-Bom') === '1'
    if (!version) return await fallback()
    return { path: notePath, content, version, has_bom: hasBom }
  } catch {
    return await fallback()
  }
}

export async function readTextFileResultFast(
  fileReadUrl: string,
  workspaceId: string,
  filePath: string,
  fallback: () => Promise<TextFileReadResult>,
): Promise<TextFileReadResult> {
  if (!fileReadUrl) return await fallback()
  try {
    const resp = await fetch(buildFileUrl(fileReadUrl, workspaceId, filePath, 'text'), { cache: 'no-store' })
    if (!resp.ok) return await fallback()
    const okHeader = resp.headers.get('X-Acorn-Ok')
    if (okHeader === '0') {
      const reason = resp.headers.get('X-Acorn-Reason')
      const sizeBytes = Number(resp.headers.get('X-Acorn-Size-Bytes') ?? '0')
      const maxBytes = Number(resp.headers.get('X-Acorn-Max-Bytes') ?? '0')
      if (reason === 'too_large' || reason === 'binary' || reason === 'unsupported_encoding') {
        return { ok: false, path: filePath, reason, size_bytes: sizeBytes, max_bytes: maxBytes }
      }
      return await fallback()
    }
    if (okHeader !== '1') return await fallback()
    const content = await resp.text()
    const version = resp.headers.get('X-Acorn-Version') ?? ''
    const hasBom = resp.headers.get('X-Acorn-Bom') === '1'
    const sizeBytes = Number(resp.headers.get('X-Acorn-Size-Bytes') ?? '0')
    if (!version) return await fallback()
    return { ok: true, path: filePath, content, version, has_bom: hasBom, size_bytes: sizeBytes }
  } catch {
    return await fallback()
  }
}

export async function readTextFileFast(
  fileReadUrl: string,
  workspaceId: string,
  filePath: string,
  fallback: () => Promise<TextFileReadResult>,
): Promise<FileReadOutcome> {
  const result = await readTextFileResultFast(fileReadUrl, workspaceId, filePath, fallback)
  if (!result.ok) {
    return {
      ok: false,
      reason: result.reason,
      sizeBytes: result.size_bytes,
      maxBytes: result.max_bytes,
    }
  }
  return {
    ok: true,
    file: {
      path: result.path,
      content: result.content,
      version: result.version,
      has_bom: result.has_bom,
    },
  }
}
