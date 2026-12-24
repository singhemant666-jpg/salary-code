import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

// Strict allowlist of non-secret keys that the Payroll Settings UI is permitted to read.
// NEVER return smtp_email_config, whatsapp_gupshup_config, biometric_api_secret, or raw realtime_password.
const ALLOWED_PUBLIC_SETTING_KEYS = new Set([
  'standard_working_hours',
  'half_day_threshold',
  'late_threshold_minutes',
  'late_allowed_grace_count',
  'late_rule_mode',
  'sudden_leave_allowed_count',
  'overtime_after_hours',
  'shift_start_time',
  'shift_end_time',
  'weekly_off_days',
  'lop_calculation_method',
  'lop_based_on',
  'overtime_rate_per_hour',
  'company_name',
  'company_address',
  'leave_approval_otp_phone',
  'realtime_cloud_url',
  'realtime_company_code',
  'realtime_username',
]);

/**
 * Authenticated API to fetch whitelisted payroll settings for the Settings UI.
 * Sensitive credentials are strictly excluded / masked.
 * GET /api/biometric/settings
 */
export async function GET(_req: NextRequest) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!hasPermission(session.user, 'settings.payroll')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const keysToFetch = [...ALLOWED_PUBLIC_SETTING_KEYS, 'realtime_password'];
    const settings = await prisma.payrollSetting.findMany({
      where: { key: { in: keysToFetch } },
      select: { key: true, value: true },
    });

    const result: Record<string, string> = {};
    let hasRealtimePassword = false;

    for (const s of settings) {
      if (s.key === 'realtime_password') {
        hasRealtimePassword = Boolean(s.value && s.value.trim() !== '');
        continue;
      }
      if (ALLOWED_PUBLIC_SETTING_KEYS.has(s.key)) {
        result[s.key] = s.value;
      }
    }

    // Never send the raw password to the browser — only report whether one is stored
    result.realtime_password = '';
    result.has_realtime_password = hasRealtimePassword ? 'true' : 'false';

    return NextResponse.json(result, {
      headers: {
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  } catch (err: any) {
    console.error('Failed to fetch settings API:', err);
    return NextResponse.json({ error: 'Failed to load settings' }, { status: 500 });
  }
}
