import { NextRequest, NextResponse } from 'next/server';
import { syncRealtimeCloudPunches } from '@/actions/realtime-cloud-sync';
import { auth } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import { safeEqual } from '@/lib/secret-utils';

/**
 * REST endpoint to trigger Realtime Cloud Sync from a scheduled task or authenticated admin
 * GET /api/biometric/sync
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const fromDate = searchParams.get('from') || undefined;
    const toDate = searchParams.get('to') || undefined;

    const providedToken =
      searchParams.get('token') ||
      req.headers.get('x-api-key') ||
      (req.headers.get('authorization')?.startsWith('Bearer ')
        ? req.headers.get('authorization')!.slice(7).trim()
        : null);

    const validTokens = [
      process.env.BIOMETRIC_SYNC_SECRET?.trim(),
      process.env.AUTH_SECRET?.trim(),
      process.env.NEXTAUTH_SECRET?.trim(),
    ].filter(Boolean) as string[];

    let authorized = Boolean(providedToken && validTokens.some((t) => safeEqual(providedToken, t)));

    if (!authorized) {
      const session = await auth().catch(() => null);
      if (
        session?.user &&
        (session.user.role === 'SUPER_ADMIN' || hasPermission(session.user, 'attendance.import'))
      ) {
        authorized = true;
      }
    }

    if (!authorized) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    console.log('=== AUTOMATED REALTIME CLOUD SYNC TRIGGERED ===');
    const result = await syncRealtimeCloudPunches(fromDate, toDate, true);
    return NextResponse.json(result);
  } catch (err: any) {
    console.error('Automated Realtime Cloud Sync Error:', err);
    return NextResponse.json({ success: false, message: 'Realtime cloud sync failed' }, { status: 500 });
  }
}
