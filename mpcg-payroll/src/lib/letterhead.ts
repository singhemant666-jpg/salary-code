import fs from 'fs/promises';
import path from 'path';

interface CachedLetterhead {
  mtimeMs: number;
  size: number;
  dataUri: string;
}

const globalForLetterhead = globalThis as unknown as {
  __mpcgLetterheadCache?: CachedLetterhead | null;
};

function getHeaderPath(): string {
  return path.join(process.cwd(), 'public', 'header.png');
}

/**
 * Returns the cached base64 data URI for public/header.png when enabled,
 * or undefined immediately when the letterhead header is disabled.
 * Invalidates automatically if the file's mtimeMs or size changes.
 */
export async function getLetterheadDataUri(enabled: boolean): Promise<string | undefined> {
  if (!enabled) return undefined;

  const headerPath = getHeaderPath();
  try {
    const stat = await fs.stat(headerPath);
    const cached = globalForLetterhead.__mpcgLetterheadCache;
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.dataUri;
    }

    const buf = await fs.readFile(headerPath);
    const dataUri = `data:image/png;base64,${buf.toString('base64')}`;
    globalForLetterhead.__mpcgLetterheadCache = {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      dataUri,
    };
    return dataUri;
  } catch {
    console.warn('Header image not found at public/header.png');
    return undefined;
  }
}

/**
 * Returns a lightweight version tag representing the current letterhead state
 * for cache-key invalidation without reading the entire image bytes.
 */
export async function getLetterheadVersionTag(enabled: boolean): Promise<string> {
  if (!enabled) return 'off';
  try {
    const stat = await fs.stat(getHeaderPath());
    return `${Math.floor(stat.mtimeMs)}:${stat.size}`;
  } catch {
    return 'missing';
  }
}
