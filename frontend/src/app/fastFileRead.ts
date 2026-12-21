import type { FileReadOutcome } from './fileSession.svelte'
import type { LoadedFileSnapshot, TextFileReadResult } from '../sharedTypes'

const utf8PreserveBomDecoder = new TextDecoder('utf-8', { ignoreBOM: true })

function buildFileUrl(baseUrl: string, workspaceId: string, filePath: string, kind: 'note' | 'text'): string {
  const params = new URLSearchParams({ workspace: workspaceId, path: filePath, kind })
  return `${baseUrl}?${params}`
}

function parseNonNegativeInt(raw: string | null): number {
  if (!raw) return 0
  const n = Number(raw)
  return Number.isSafeInteger(n) && n >= 0 ? n : 0
}

async function decodeResponseText(resp: Response): Promise<string> {
  return utf8PreserveBomDecoder.decode(await resp.arrayBuffer())
}

export async function readNoteFast(
  fileReadUrl: string,
  workspaceId: string,
  notePath: string,
  fallback: () => Promise<LoadedFileSnapshot>,
): Promise<LoadedFileSnapshot> {
  if (fileReadUrl) {
    try {
      const resp = await fetch(buildFileUrl(fileReadUrl, workspaceId, notePath, 'note'), { cache: 'no-store' })
      if (resp.ok && resp.headers.get('X-Acorn-Ok') === '1') {
        const version = resp.headers.get('X-Acorn-Version') ?? ''
        const hasBom = resp.headers.get('X-Acorn-Bom') === '1'
        if (version) {
          const content = await decodeResponseText(resp)
          return { path: notePath, content, version, has_bom: hasBom }
        }
      }
    } catch {
      // Fall through to IPC fallback once below.
    }
  }
  return await fallback()
}

export async function readTextFileResultFast(
  fileReadUrl: string,
  workspaceId: string,
  filePath: string,
  fallback: () => Promise<TextFileReadResult>,
): Promise<TextFileReadResult> {
  if (fileReadUrl) {
    try {
      const resp = await fetch(buildFileUrl(fileReadUrl, workspaceId, filePath, 'text'), { cache: 'no-store' })
      if (resp.ok) {
        const okHeader = resp.headers.get('X-Acorn-Ok')
        if (okHeader === '0') {
          const reason = resp.headers.get('X-Acorn-Reason')
          const sizeBytes = parseNonNegativeInt(resp.headers.get('X-Acorn-Size-Bytes'))
          const maxBytes = parseNonNegativeInt(resp.headers.get('X-Acorn-Max-Bytes'))
          if (reason === 'too_large' || reason === 'binary' || reason === 'unsupported_encoding') {
            return { ok: false, path: filePath, reason, size_bytes: sizeBytes, max_bytes: maxBytes }
          }
        } else if (okHeader === '1') {
          const version = resp.headers.get('X-Acorn-Version') ?? ''
          const hasBom = resp.headers.get('X-Acorn-Bom') === '1'
          const sizeBytes = parseNonNegativeInt(resp.headers.get('X-Acorn-Size-Bytes'))
          if (version) {
            const content = await decodeResponseText(resp)
            return { ok: true, path: filePath, content, version, has_bom: hasBom, size_bytes: sizeBytes }
          }
        }
      }
    } catch {
      // Fall through to IPC fallback once below.
    }
  }
  return await fallback()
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
