import { NextRequest, NextResponse } from 'next/server';
import { appendFile } from 'fs/promises';
import { join } from 'path';
import { auth } from '@/lib/auth';

/**
 * Debug endpoint to capture exact raw payloads from Realtime Software.
 * Restricted strictly to SUPER_ADMIN and disabled in production unless ENABLE_BIOMETRIC_DEBUG=true.
 */

const LOG_FILE = join(process.cwd(), 'realtime-debug-log.txt');

async function ensureDebugAllowed(): Promise<NextResponse | null> {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_BIOMETRIC_DEBUG !== 'true') {
    return NextResponse.json({ error: 'Debug endpoint is disabled in production' }, { status: 404 });
  }
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (session.user.role !== 'SUPER_ADMIN') {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  return null;
}

export async function GET(req: NextRequest) {
  const denied = await ensureDebugAllowed();
  if (denied) return denied;

  const entry = `\n=== GET REQUEST @ ${new Date().toISOString()} ===\nURL: ${req.url}\nQuery: ${req.nextUrl.search}\n`;
  try { await appendFile(/*turbopackIgnore: true*/ LOG_FILE, entry); } catch {}
  return NextResponse.json({ status: 'DEBUG_CAPTURED', method: 'GET' });
}

export async function POST(req: NextRequest) {
  const denied = await ensureDebugAllowed();
  if (denied) return denied;

  const rawBody = (await req.text().catch(() => '')).slice(0, 16384);
  const entry = `\n=== POST REQUEST @ ${new Date().toISOString()} ===\nURL: ${req.url}\nContent-Type: ${req.headers.get('content-type')}\nRaw Body:\n${rawBody}\n`;
  try { await appendFile(/*turbopackIgnore: true*/ LOG_FILE, entry); } catch {}
  return NextResponse.json({ status: 'DEBUG_CAPTURED', method: 'POST', bodyLength: rawBody.length });
}
