import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getCachedPayrollSetting } from '@/lib/settings-cache';
import { safeEqual } from '@/lib/secret-utils';
import { sendAttendanceWhatsAppNotification } from '@/lib/whatsapp';

let warnedUnsetBiometricSecret = false;

/**
 * Real-Time Biometric Webhook / Push API Endpoint
 * URL: POST /api/biometric/punch
 *
 * Accepts punches in real-time from ZKTeco ADMS, Essl, Hikvision, Realtime,
 * or custom middleware scripts.
 */
function extractBiometricIdFromItem(item: any): string {
  if (!item || typeof item !== 'object') return '';

  const directKeys = [
    'biometricId', 'biometric_id', 'bioId', 'bio_id',
    'EmpCode', 'empCode', 'emp_code', 'Emp_Code',
    'EmployeeCode', 'employeeCode', 'employee_code',
    'EnrollNumber', 'enrollNumber', 'EnrollNo', 'enrollNo', 'enroll_no',
    'UserId', 'userId', 'user_id',
    'EmpNo', 'empNo', 'emp_no',
    'cardNo', 'CardNo', 'Card_No',
    'employeeId', 'employee_id',
    'Code', 'code', 'Id', 'id'
  ];

  for (const k of directKeys) {
    if (item[k] !== undefined && item[k] !== null && String(item[k]).trim() !== '') {
      return String(item[k]).trim();
    }
  }

  // Case-insensitive regex key search
  for (const [key, value] of Object.entries(item)) {
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      const lowerKey = key.toLowerCase();
      if (
        lowerKey.includes('code') ||
        lowerKey.includes('emp') ||
        lowerKey.includes('enroll') ||
        lowerKey.includes('user') ||
        lowerKey.includes('card') ||
        lowerKey.includes('bio') ||
        lowerKey.includes('id')
      ) {
        return String(value).trim();
      }
    }
  }

  return '';
}

export async function POST(req: NextRequest) {
  try {
    // 1. Verify API Key security (timing-safe x-api-key header check — cached 15s)
    const apiKey = req.headers.get('x-api-key');
    const secretValue = (process.env.BIOMETRIC_API_SECRET?.trim()) || (await getCachedPayrollSetting('biometric_api_secret'));
    if (secretValue && secretValue.trim() !== '') {
      if (!safeEqual(apiKey, secretValue.trim())) {
        return NextResponse.json({ error: 'Unauthorized: Invalid x-api-key' }, { status: 401 });
      }
    } else if (!warnedUnsetBiometricSecret) {
      warnedUnsetBiometricSecret = true;
      console.warn('[SECURITY] biometric_api_secret is not configured for /api/biometric/punch. Configure it in DB or BIOMETRIC_API_SECRET env var to restrict webhook pushes.');
    }

    // Try to parse body from multiple formats: JSON, form-encoded, query params
    let body: any = null;
    const contentType = req.headers.get('content-type') || '';
    const rawText = await req.text().catch(() => '');

    console.log('=== BIOMETRIC PUNCH RECEIVED ===');
    console.log('Content-Type:', contentType);
    console.log('Raw Body:', rawText);
    console.log('URL:', req.url);

    if (rawText) {
      // Try JSON parse first
      try { body = JSON.parse(rawText); } catch {}

      // Try form-encoded parse (key=value&key2=value2)
      if (!body && rawText.includes('=')) {
        const params = new URLSearchParams(rawText);
        const obj: Record<string, string> = {};
        params.forEach((v, k) => { obj[k] = v; });
        if (Object.keys(obj).length > 0) body = obj;
      }
    }

    // Also check URL query parameters
    if (!body) {
      const searchParams = req.nextUrl.searchParams;
      if (searchParams.toString()) {
        const obj: Record<string, string> = {};
        searchParams.forEach((v, k) => { obj[k] = v; });
        if (Object.keys(obj).length > 0) body = obj;
      }
    }

    if (!body) {
      return NextResponse.json({ error: 'No parseable payload found. Received raw: ' + rawText.substring(0, 200) }, { status: 400 });
    }

    console.log('Parsed Payload:', JSON.stringify(body));

    // Standardize body into array of punch items
    const rawItems = Array.isArray(body) ? body : [body];
    const results: Array<{ biometricId: string; status: string; whatsappSent: boolean; message?: string }> = [];

    // Fetch all employees for fast biometricId matching
    const employees = await prisma.employee.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, biometricId: true, employeeId: true, name: true, mobile: true, shiftStartTime: true, shiftEndTime: true, standardWorkingHours: true },
    });

    const biometricMap = new Map<string, typeof employees[0]>();
    for (const emp of employees) {
      const bio = (emp.biometricId || '').trim();
      const empId = (emp.employeeId || '').trim();
      const strippedBio = bio.replace(/^0+/, '') || bio;
      const strippedEmp = empId.replace(/^0+/, '') || empId;

      biometricMap.set(emp.id, emp);

      if (bio) {
        biometricMap.set(bio, emp);
        biometricMap.set(bio.padStart(8, '0'), emp);
        biometricMap.set(bio.padStart(3, '0'), emp);
      }
      if (empId) {
        biometricMap.set(empId, emp);
        biometricMap.set(empId.toLowerCase(), emp);
      }
      if (strippedBio) {
        biometricMap.set(strippedBio, emp);
        biometricMap.set(strippedBio.padStart(8, '0'), emp);
        biometricMap.set(`MPC-${strippedBio.padStart(3, '0')}`, emp);
        biometricMap.set(`MPC-${strippedBio}`, emp);
        biometricMap.set(`MPC ${strippedBio}`, emp);
      }
      if (strippedEmp) {
        biometricMap.set(strippedEmp, emp);
        biometricMap.set(`MPC-${strippedEmp.padStart(3, '0')}`, emp);
        biometricMap.set(`MPC-${strippedEmp}`, emp);
      }
    }

    // Pre-parse all valid punches in the batch so we can batch-load AttendanceDaily & ShiftOverride once
    type ParsedPunch = {
      bioId: string;
      employee: typeof employees[0];
      punchDate: Date;
      dateUtc: Date;
      timeStr: string;
      punchType: 'IN' | 'OUT';
    };
    const parsedPunches: ParsedPunch[] = [];

    for (const item of rawItems) {
      // Log all keys for debugging Realtime Software payload structure
      console.log('Punch item keys:', Object.keys(item), 'Values:', JSON.stringify(item));

      let bioId = extractBiometricIdFromItem(item);

      // Last resort: if no biometric ID found, try the first numeric-looking value
      if (!bioId) {
        for (const [key, value] of Object.entries(item)) {
          const strVal = String(value).trim();
          if (/^\d+$/.test(strVal) && strVal.length <= 10) {
            console.log(`Fallback: using key "${key}" with value "${strVal}" as biometric ID`);
            bioId = strVal;
            break;
          }
        }
      }

      if (!bioId) {
        results.push({ biometricId: 'UNKNOWN', status: 'SKIPPED', whatsappSent: false, message: `Missing biometric ID. Received keys: ${Object.keys(item).join(', ')}` });
        continue;
      }

      const strippedId = bioId.replace(/^0+/, '') || bioId;
      const employee = biometricMap.get(bioId) || biometricMap.get(strippedId);

      if (!employee) {
        results.push({ biometricId: bioId, status: 'NOT_FOUND', whatsappSent: false, message: `No active employee found for Biometric ID "${bioId}"` });
        continue;
      }

      // Parse timestamp from all possible biometric software fields (Realtime, ZKTeco, Essl, etc.)
      let punchDate: Date = new Date();
      let timeStr = '';

      const rawDateTime = item.LogDateTime || item.logDateTime || item.log_date_time || item.timestamp || item.dateTime || item.datetime;
      const rawDate = item.LogDate || item.logDate || item.log_date || item.date;
      const rawTime = item.LogTime || item.logTime || item.log_time || item.time;

      if (rawDateTime) {
        const normalized = String(rawDateTime).trim().replace(' ', 'T');
        const d = new Date(normalized);
        if (!isNaN(d.getTime())) {
          punchDate = d;
        }
      } else if (rawDate && rawTime) {
        const d = new Date(`${String(rawDate).trim()}T${String(rawTime).trim()}`);
        if (!isNaN(d.getTime())) {
          punchDate = d;
        }
      }

      const hoursStr = String(punchDate.getHours()).padStart(2, '0');
      const minsStr = String(punchDate.getMinutes()).padStart(2, '0');
      const secsStr = String(punchDate.getSeconds()).padStart(2, '0');

      if (rawTime && typeof rawTime === 'string' && rawTime.trim()) {
        timeStr = rawTime.trim();
      } else {
        timeStr = `${hoursStr}:${minsStr}:${secsStr}`;
      }

      const dateUtc = new Date(Date.UTC(
        punchDate.getFullYear(),
        punchDate.getMonth(),
        punchDate.getDate()
      ));

      let punchType: 'IN' | 'OUT' = 'IN';
      if (item.punchType === 'OUT' || item.type === 'OUT' || item.state === '1') punchType = 'OUT';

      parsedPunches.push({ bioId, employee, punchDate, dateUtc, timeStr, punchType });
    }

    if (parsedPunches.length > 0) {
      const targetEmpIds = Array.from(new Set(parsedPunches.map((p) => p.employee.id)));
      const dateTimes = parsedPunches.map((p) => p.dateUtc.getTime());
      const minDate = new Date(Math.min(...dateTimes));
      const maxDate = new Date(Math.max(...dateTimes));

      const [existingDailies, overrides] = await Promise.all([
        prisma.attendanceDaily.findMany({
          where: {
            employeeId: { in: targetEmpIds },
            date: { gte: minDate, lte: maxDate },
          },
        }),
        prisma.shiftOverride.findMany({
          where: {
            employeeId: { in: targetEmpIds },
            fromDate: { lte: new Date(maxDate.getTime() + 86400000) },
            toDate: { gte: new Date(minDate.getTime() - 86400000) },
          },
        }).catch(async () => {
          try {
            return await prisma.$queryRaw<any[]>`SELECT employeeId, fromDate, toDate, shiftStartTime FROM shift_overrides`;
          } catch {
            return [] as any[];
          }
        }),
        prisma.attendanceRaw.createMany({
          data: parsedPunches.map((p) => ({
            employeeId: p.employee.id,
            date: p.dateUtc,
            time: p.timeStr,
            punchType: p.punchType,
            source: 'API',
          })),
        }),
      ]);

      const dailyMap = new Map<string, any>();
      for (const d of existingDailies) {
        dailyMap.set(`${d.employeeId}_${d.date.toISOString().split('T')[0]}`, d);
      }

      const findShiftOverride = (empId: string, dateIso: string): string | null => {
        const targetMs = new Date(`${dateIso}T00:00:00.000Z`).getTime();
        for (const ov of overrides) {
          if (ov.employeeId !== empId) continue;
          const fromMs = new Date(ov.fromDate).getTime();
          const toMs = new Date(ov.toDate).getTime();
          if (fromMs <= targetMs && toMs >= targetMs && ov.shiftStartTime) {
            return ov.shiftStartTime;
          }
        }
        return null;
      };

      for (const p of parsedPunches) {
        const { bioId, employee, punchDate, dateUtc, timeStr } = p;
        const dateKey = `${employee.id}_${dateUtc.toISOString().split('T')[0]}`;
        const existingDaily = dailyMap.get(dateKey);

        let isNewLogin = false;
        let isNewLogout = false;
        let firstIn = existingDaily?.firstIn || null;
        let lastOut = existingDaily?.lastOut || null;

        if (!firstIn) {
          firstIn = timeStr;
          isNewLogin = true;
        } else {
          const [h1, m1] = firstIn.split(':').map(Number);
          const [h2, m2] = timeStr.split(':').map(Number);
          const minsDiff = (h2 * 60 + m2) - (h1 * 60 + m1);

          if (minsDiff >= 15) {
            if (!lastOut || lastOut !== timeStr) {
              lastOut = timeStr;
              isNewLogout = true;
            }
          }
        }

        let workingHours = Number(existingDaily?.workingHours || 0);
        if (firstIn && lastOut) {
          const [h1, m1] = firstIn.split(':').map(Number);
          const [h2, m2] = lastOut.split(':').map(Number);
          const mins = (h2 * 60 + m2) - (h1 * 60 + m1);
          if (mins > 0) {
            workingHours = parseFloat((mins / 60).toFixed(2));
          }
        }

        let lateMinutes = 0;
        let empShift = employee.shiftStartTime || '09:00';

        if (firstIn) {
          const ovShift = findShiftOverride(employee.id, punchDate.toISOString().split('T')[0]);
          if (ovShift) empShift = ovShift;

          const [sh, sm] = empShift.split(':').map(Number);
          const shiftMins = (sh || 9) * 60 + (sm || 0);

          const match = firstIn.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
          if (match) {
            let h = parseInt(match[1], 10);
            const m = parseInt(match[2], 10);
            const ampm = match[4]?.toUpperCase();
            if (ampm === 'PM' && h < 12) h += 12;
            if (ampm === 'AM' && h === 12) h = 0;

            const punchMins = h * 60 + m;
            if (punchMins > shiftMins) {
              lateMinutes = punchMins - shiftMins;
            }
          }
        }

        const isPaidLeaveDay = existingDaily?.status === 'PAID_LEAVE';
        const status = isPaidLeaveDay ? 'PAID_LEAVE' : (firstIn ? 'PRESENT' : 'ABSENT');
        const finalWorkingHours = isPaidLeaveDay ? 0 : workingHours;
        const finalLateMinutes = isPaidLeaveDay ? 0 : lateMinutes;

        await prisma.attendanceDaily.upsert({
          where: {
            employeeId_date: {
              employeeId: employee.id,
              date: dateUtc,
            },
          },
          update: {
            firstIn,
            lastOut,
            workingHours: finalWorkingHours,
            lateMinutes: finalLateMinutes,
            status: status as any,
          },
          create: {
            employeeId: employee.id,
            date: dateUtc,
            firstIn,
            lastOut,
            workingHours: finalWorkingHours,
            lateMinutes: finalLateMinutes,
            status: status as any,
          },
        });

        // Update in-memory map in case multiple punches for the same employee/date arrive in one request
        dailyMap.set(dateKey, {
          ...existingDaily,
          firstIn,
          lastOut,
          workingHours: finalWorkingHours,
          lateMinutes: finalLateMinutes,
          status,
        });

        const dateFormatted = `${String(punchDate.getDate()).padStart(2, '0')}/${String(punchDate.getMonth() + 1).padStart(2, '0')}/${punchDate.getFullYear()}`;
        const formatTime12 = (tStr: string) => {
          if (!tStr) return tStr;
          const [hStr, mStr] = tStr.split(':');
          if (!hStr || !mStr) return tStr;
          let h = parseInt(hStr, 10);
          const ampm = h >= 12 ? 'PM' : 'AM';
          h = h % 12 || 12;
          return `${String(h).padStart(2, '0')}:${mStr} ${ampm}`;
        };

        let whatsappSent = false;
        const nowMs = Date.now();
        const minsAgo = !isNaN(punchDate.getTime()) ? (nowMs - punchDate.getTime()) / (1000 * 60) : 0;
        const isLivePunch = minsAgo >= -5 && minsAgo <= 15;

        if (employee.mobile && isLivePunch) {
          if (isNewLogin && firstIn) {
            const alertRes = await sendAttendanceWhatsAppNotification({
              employeeName: employee.name,
              mobile: employee.mobile,
              type: 'LOGIN',
              dateStr: dateFormatted,
              timeStr: formatTime12(firstIn),
              lateMinutes,
              shiftStartTime: employee.shiftStartTime || undefined,
            });
            whatsappSent = alertRes.success;
          } else if (isNewLogout && lastOut) {
            const alertRes = await sendAttendanceWhatsAppNotification({
              employeeName: employee.name,
              mobile: employee.mobile,
              type: 'LOGOUT',
              dateStr: dateFormatted,
              timeStr: formatTime12(lastOut),
              workingHours,
              loginTime: firstIn,
              shiftStartTime: employee.shiftStartTime || undefined,
              shiftEndTime: employee.shiftEndTime || undefined,
              standardWorkingHours: Number(employee.standardWorkingHours || 9),
            });
            whatsappSent = alertRes.success;
          }
        }

        results.push({
          biometricId: bioId,
          status: 'SUCCESS',
          whatsappSent,
          message: `Punch recorded for ${employee.name} (${timeStr}). WhatsApp ${whatsappSent ? 'sent' : 'skipped/disabled'}.`,
        });
      }
    }

    return NextResponse.json({
      success: true,
      processedCount: results.length,
      results,
    });
  } catch (error: any) {
    console.error('Biometric Realtime Punch API Error:', error);
    return NextResponse.json({ error: error.message || 'Internal server error' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const searchParams = Object.fromEntries(req.nextUrl.searchParams.entries());
  if (Object.keys(searchParams).length === 0) {
    return NextResponse.json({
      status: 'ONLINE',
      endpoint: '/api/biometric/punch',
      message: 'Biometric Realtime Webhook Endpoint is ready to receive live GET and POST punches.',
    });
  }

  // Create a synthetic request to handle GET searchParams through standard POST pipeline
  const syntheticReq = new NextRequest(req.url, {
    method: 'POST',
    headers: req.headers,
    body: JSON.stringify(searchParams),
  });

  return POST(syntheticReq);
}
