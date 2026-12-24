/**
 * Timing-safe string comparison and secret helpers compatible with both
 * Node.js and Edge runtimes (uses Web Crypto API when Node crypto is unavailable).
 */

const globalForSecrets = globalThis as unknown as {
  __mpcgRuntimeSecrets?: Record<string, string>;
};

export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.length !== bufB.length) return false;

  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

export function getEnvSecret(names: string[], cacheKey: string): string {
  for (const name of names) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }

  if (!globalForSecrets.__mpcgRuntimeSecrets) {
    globalForSecrets.__mpcgRuntimeSecrets = {};
  }
  const existing = globalForSecrets.__mpcgRuntimeSecrets[cacheKey];
  if (existing) return existing;

  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  const generated = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  globalForSecrets.__mpcgRuntimeSecrets[cacheKey] = generated;

  if (process.env.NODE_ENV === 'production') {
    console.error(
      `[SECURITY] Missing required environment secret (${names.join(' or ')}). Using ephemeral random secret for "${cacheKey}". Set it in production env immediately.`
    );
  }

  return generated;
}

export const SECRET_MASK_PLACEHOLDER = '••••••••';

export function isMaskedOrBlank(value: string | null | undefined): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  return trimmed === '' || trimmed === SECRET_MASK_PLACEHOLDER || /^[•*]+$/.test(trimmed);
}

/**
 * Sanitize filename for HTTP Content-Disposition header to prevent header injection.
 */
export function sanitizeDownloadFilename(name: string): string {
  return (name || 'file')
    .replace(/[\r\n"\\]/g, '_')
    .replace(/[^\x20-\x7E]/g, '_')
    .trim() || 'file';
}
