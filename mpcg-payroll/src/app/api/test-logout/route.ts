import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import { sendAttendanceWhatsAppNotification } from '@/lib/whatsapp';

/**
 * Dedicated Endpoint to Test Logout WhatsApp Notification
 * Restricted to authenticated admins with notification settings access.
 * Usage: GET or POST /api/test-logout?mobile=9876543210
 */
export async function GET(req: NextRequest) {
  return handleTest(req);
}

export async function POST(req: NextRequest) {
  return handleTest(req);
}

async function handleTest(req: NextRequest) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (session.user.role !== 'SUPER_ADMIN' && !hasPermission(session.user, 'settings.notifications')) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const searchParams = req.nextUrl.searchParams;
  let mobile = searchParams.get('mobile') || searchParams.get('phone') || '';

  if (!mobile && req.method === 'POST') {
    try {
      const body = await req.json();
      mobile = body.mobile || body.phone || body.EmpCode || body.empCode || '';
    } catch {}
  }

  if (!mobile) {
    return NextResponse.json({
      error: 'Please pass a target mobile number. Example: /api/test-logout?mobile=9876543210',
      usage: 'GET or POST /api/test-logout?mobile=9876543210'
    }, { status: 400 });
  }

  const todayStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const timeStr = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });

  const result = await sendAttendanceWhatsAppNotification({
    employeeName: 'Test Employee (Logout Test)',
    mobile,
    type: 'LOGOUT',
    dateStr: todayStr,
    timeStr,
    workingHours: 9.00,
    companyName: 'MY PAIN CLINIC GLOBAL',
    force: true,
  });

  return NextResponse.json({
    status: result.success ? 'SUCCESS' : 'FAILED',
    message: result.message,
    sentTo: mobile,
    type: 'LOGOUT',
    details: result
  });
}
