export type LocalMediaKind = 'audio' | 'video'

const MEDIA_KINDS: Record<string, LocalMediaKind> = {
  '.mp3': 'audio',
  '.m4a': 'audio',
  '.aac': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.oga': 'audio',
  '.opus': 'audio',
  '.flac': 'audio',
  '.weba': 'audio',
  '.aif': 'audio',
  '.aiff': 'audio',
  '.mp4': 'video',
  '.m4v': 'video',
  '.webm': 'video',
  '.ogv': 'video',
  '.mov': 'video',
  '.avi': 'video',
  '.mkv': 'video',
}

export function localMediaKind(src: string): LocalMediaKind | null {
  if (!src || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) return null
  let path = src.split(/[?#]/, 1)[0] ?? ''
  try {
    path = decodeURIComponent(path)
  } catch {
    // Keep an invalid encoded path for the normal missing-media fallback.
  }
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  const dot = path.lastIndexOf('.')
  if (dot <= separator) return null
  return MEDIA_KINDS[path.slice(dot).toLowerCase()] ?? null
}
