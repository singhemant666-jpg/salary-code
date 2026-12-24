import crypto from 'crypto';
import { getEnvSecret, safeEqual } from '@/lib/secret-utils';

const getTokenSecret = () => getEnvSecret(['NEXTAUTH_SECRET', 'AUTH_SECRET'], 'salary-slip-token-secret');

/**
 * Generate a deterministic secure token for an employee's monthly payroll salary slip.
 * Allows WhatsApp media crawler and public download without an HR login session.
 */
export function generateSalarySlipToken(payrollId: string): string {
  const raw = crypto.createHmac('sha256', getTokenSecret()).update(`mpcg-slip-${payrollId}`).digest('hex').slice(0, 32);
  // Break into 4-char groups with hyphens so WhatsApp never interprets 10 consecutive digits as a phone number
  return raw.match(/.{1,4}/g)?.join('-') || raw;
}

/**
 * Verify if the provided salary slip token matches the payroll record.
 * Supports both hyphenated and un-hyphenated tokens for backward compatibility.
 */
export function verifySalarySlipToken(payrollId: string, token?: string | null): boolean {
  if (!token || !payrollId) return false;
  const cleanInput = token.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
  const rawExpected = crypto.createHmac('sha256', getTokenSecret()).update(`mpcg-slip-${payrollId}`).digest('hex').slice(0, 32).toLowerCase();
  return safeEqual(cleanInput, rawExpected);
}
