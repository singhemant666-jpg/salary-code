import crypto from 'crypto';

/**
 * Compute a deterministic short SHA-256 content hash for a rendered salary slip.
 * Any change to pay figures, employee details, layout toggles, custom items, or letterhead
 * automatically yields a new version hash and invalidates the old cached PDF.
 */
export function computeSalarySlipVersionHash(payload: Record<string, unknown>): string {
  const normalized = stableStringify(payload);
  return crypto.createHash('sha256').update(normalized).digest('hex').slice(0, 12);
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

export function buildSalarySlipFileName(
  employeeId: string | null | undefined,
  employeeName: string | null | undefined,
  monthName: string,
  year: number
): string {
  const safeName = (employeeName || 'Employee')
    .replace(/[/\\?%*:|"<>]/g, '')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_');
  const rawEmpId = (employeeId || '').trim();
  const cleanEmpId = rawEmpId.startsWith('MPC-') ? rawEmpId : `MPC-${rawEmpId}`;
  return `${cleanEmpId}_${safeName}_${monthName}_${year}.pdf`;
}

export function buildSalarySlipStorageKey(
  year: number,
  monthName: string,
  baseFileName: string,
  versionHash: string
): string {
  const baseWithoutExt = baseFileName.replace(/\.pdf$/i, '');
  return `salary-slips/${year}/${monthName}/${baseWithoutExt}_v${versionHash}.pdf`;
}

/**
 * Extracts a clean S3 object key from either a bare S3 key ("salary-slips/...")
 * or a legacy AWS S3 HTTPS URL ("https://bucket.s3.region.amazonaws.com/salary-slips/...").
 */
export function extractS3KeyFromLocation(filePath: string | null | undefined): string | null {
  if (!filePath) return null;
  const trimmed = filePath.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    try {
      const url = new URL(trimmed);
      const key = decodeURIComponent(url.pathname.replace(/^\/+/, ''));
      return key || null;
    } catch {
      return null;
    }
  }

  const normalized = trimmed.replace(/\\/g, '/').replace(/^\/+/, '');
  if (normalized.startsWith('salary-slips/') || normalized.startsWith('employee-documents/')) {
    return normalized;
  }

  return null;
}

/**
 * Sanitize an error message for safe HTTP header values (ASCII single line, bounded length).
 */
export function sanitizeHeaderMessage(msg: string): string {
  return msg
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}
