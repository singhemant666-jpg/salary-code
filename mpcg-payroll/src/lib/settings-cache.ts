import { prisma } from '@/lib/prisma';

const DEFAULT_TTL_MS = 15_000;
const ALL_SETTINGS_KEY = '__ALL_PAYROLL_SETTINGS__';

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const singleCache = new Map<string, CacheEntry<string | null>>();
let allSettingsCache: CacheEntry<Array<{ key: string; value: string }>> | null = null;

/**
 * Fetch a single payroll_settings value with a short in-memory TTL.
 * Immediately invalidated whenever settings are saved in the app.
 */
export async function getCachedPayrollSetting(
  key: string,
  ttlMs: number = DEFAULT_TTL_MS
): Promise<string | null> {
  const now = Date.now();
  const cached = singleCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  // If the full table cache is already warm, satisfy from it without a DB query
  if (allSettingsCache && allSettingsCache.expiresAt > now) {
    const match = allSettingsCache.value.find((s) => s.key === key);
    const val = match ? match.value : null;
    singleCache.set(key, { value: val, expiresAt: allSettingsCache.expiresAt });
    return val;
  }

  const row = await prisma.payrollSetting.findUnique({
    where: { key },
    select: { value: true },
  });
  const val = row?.value ?? null;
  singleCache.set(key, { value: val, expiresAt: now + ttlMs });
  return val;
}

/**
 * Fetch all payroll_settings key/value pairs with a short in-memory TTL.
 */
export async function getCachedAllPayrollSettings(
  ttlMs: number = DEFAULT_TTL_MS
): Promise<Array<{ key: string; value: string }>> {
  const now = Date.now();
  if (allSettingsCache && allSettingsCache.expiresAt > now) {
    return allSettingsCache.value;
  }

  const rows = await prisma.payrollSetting.findMany({
    select: { key: true, value: true },
  });
  allSettingsCache = { value: rows, expiresAt: now + ttlMs };
  return rows;
}

/**
 * Immediately invalidate one key or the entire settings cache.
 */
export function invalidatePayrollSettingCache(key?: string): void {
  if (!key || key === ALL_SETTINGS_KEY) {
    singleCache.clear();
    allSettingsCache = null;
    return;
  }
  singleCache.delete(key);
  allSettingsCache = null;
}
