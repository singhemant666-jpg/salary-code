import { getCachedPayrollSetting } from '@/lib/settings-cache';
import {
  getNotificationChannelConfig,
  channelUsesEmail,
  channelUsesWhatsApp,
  maskEmail,
} from '@/lib/notification-channels';
import { sendAttendanceAlertEmail, sendLeaveStatusEmail } from '@/lib/email';

export interface WhatsAppNotificationPayload {
  employeeName: string;
  mobile: string;
  email?: string | null;
  type: 'LOGIN' | 'LOGOUT';
  dateStr: string;
  timeStr: string;
  workingHours?: number;
  loginTime?: string;
  lateMinutes?: number;
  shiftStartTime?: string;
  shiftEndTime?: string;
  standardWorkingHours?: number;
  force?: boolean;
  companyName?: string;
}

export interface WhatsAppSettings {
  enabled: boolean;
  apiKey: string;
  appName: string;
  sourceNumber: string;
  notifyLogin: boolean;
  notifyLogout: boolean;
  notifyLeaveStatus?: boolean;
  useTemplate: boolean;
  templateIdLogin: string;
  templateIdLogout: string;
  templateIdOtp?: string;
  templateIdLeave?: string;
  templateIdSalarySlip?: string;
  templateIdSalarySlipMedia?: string;
  salarySlipMode?: 'MEDIA_DOCUMENT' | 'TEXT_LINK';
  publicAppUrl?: string;
}

const DEFAULT_SETTINGS: WhatsAppSettings = {
  enabled: false,
  apiKey: '',
  appName: '',
  sourceNumber: '',
  notifyLogin: true,
  notifyLogout: true,
  notifyLeaveStatus: true,
  useTemplate: true,
  templateIdLogin: 'employee_checkin_alert',
  templateIdLogout: 'attendance_logout_alert',
  templateIdOtp: '',
  templateIdLeave: '',
  templateIdSalarySlip: '',
  templateIdSalarySlipMedia: '',
  salarySlipMode: 'MEDIA_DOCUMENT',
  publicAppUrl: '',
};

function calculateLateMinutes(timeStr: string, shiftStartStr?: string): number {
  if (!timeStr || !shiftStartStr) return 0;
  const match = timeStr.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/i);
  if (!match) return 0;

  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const ampm = match[4]?.toUpperCase();

  if (ampm === 'PM' && h < 12) h += 12;
  if (ampm === 'AM' && h === 12) h = 0;

  const punchMins = h * 60 + m;

  const [sh, sm] = shiftStartStr.split(':').map(Number);
  const shiftMins = sh * 60 + (sm || 0);

  return punchMins > shiftMins ? punchMins - shiftMins : 0;
}

/**
 * Safely parse a time string (e.g. "12:00", "12:15 PM", "10:05:00", "18:00") into minutes from midnight (0-1439).
 */
export function parseTimeToMinutes(tStr: string | null | undefined): number | null {
  if (!tStr) return null;
  const match = tStr.trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!match) return null;
  let h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const ampm = match[4]?.toUpperCase();
  if (ampm === 'PM' && h < 12) h += 12;
  if (ampm === 'AM' && h === 12) h = 0;
  return h * 60 + m;
}

/**
 * Check if the given punch time is close to or after the employee's shift end time.
 * windowMinutesBefore defaults to 45 mins.
 */
export function isNearShiftEnd(currentTimeStr?: string, shiftEndTimeStr?: string, windowMinutesBefore: number = 45): boolean {
  if (!currentTimeStr || !shiftEndTimeStr) return false;
  const currentMins = parseTimeToMinutes(currentTimeStr);
  const shiftEndMins = parseTimeToMinutes(shiftEndTimeStr);
  if (currentMins === null || shiftEndMins === null) return false;

  if (shiftEndMins >= 360) {
    return currentMins >= (shiftEndMins - windowMinutesBefore) && currentMins <= Math.min(1439, shiftEndMins + 300);
  }

  return currentMins >= (shiftEndMins - windowMinutesBefore);
}

/**
 * Smart Shift-End & Door-Access Filter:
 * Determines if a punch is a genuine shift completion vs a temporary mid-shift door access (lunch, tea, stepping out).
 */
export function isShiftActuallyCompleted(payload: {
  timeStr: string;
  workingHours?: number;
  loginTime?: string;
  shiftStartTime?: string;
  shiftEndTime?: string;
  standardWorkingHours?: number;
}): { completed: boolean; reason: string } {
  const hours = Number(payload.workingHours || 0);
  const stdHours = Number(payload.standardWorkingHours || 9);
  const currentMins = parseTimeToMinutes(payload.timeStr);

  if (currentMins === null) {
    return { completed: hours >= stdHours - 1.5, reason: `Fallback check on hours (${hours} hrs)` };
  }

  // 1. FULL SHIFT: If employee completed standard shift duration minus 45 mins (e.g. >= 8.25h for 9h shift)
  if (hours >= Math.max(4.0, stdHours - 0.75)) {
    return { completed: true, reason: `Completed full shift (${hours.toFixed(2)} hrs >= ${(stdHours - 0.75).toFixed(2)}h)` };
  }

  // Scheduled and Login times
  const loginMins = parseTimeToMinutes(payload.loginTime);
  const scheduledStartMins = parseTimeToMinutes(payload.shiftStartTime) ?? (9 * 60);  // 09:00 AM (540)
  const scheduledEndMins = parseTimeToMinutes(payload.shiftEndTime) ?? (18 * 60);    // 06:00 PM (1080)

  // 2. SCHEDULED HALF-DAY PROFILE (e.g. Part-time / Half-day employee with stdHours <= 5.5h)
  const isScheduledHalfDay = stdHours <= 5.5;
  if (isScheduledHalfDay) {
    if (hours >= Math.max(3.5, stdHours - 0.75) && currentMins >= (scheduledEndMins - 30)) {
      return { completed: true, reason: `Scheduled half-day shift completed (${hours.toFixed(2)} hrs worked)` };
    }
  }

  // FOR FULL-TIME EMPLOYEES (stdHours >= 6.0):
  // Rule: Do NOT trigger at lunch or tea breaks (< 6.5 - 7.0 hrs worked)!

  // Minimum threshold to qualify as an early evening checkout
  const minFullTimeHours = Math.max(6.5, stdHours - 2.0); // e.g. 7.0 hrs for 9h shift

  // How many minutes late was the arrival?
  const arrivalLateMins = loginMins !== null ? Math.max(0, loginMins - scheduledStartMins) : 0;

  // Dynamic Shift End (when the employee is expected to complete standard hours)
  const dynamicShiftEndMins = arrivalLateMins > 45 && loginMins !== null
    ? loginMins + Math.round(stdHours * 60)
    : scheduledEndMins;

  // 3. Evening Checkout Condition:
  // If employee has worked at least 7.0 hours (for 9h shift) AND:
  // - It is past clinic shift end (>= scheduledEndMins - 15, e.g. >= 05:45 PM / 17:45), OR
  // - It is near dynamic shift end (>= dynamicShiftEndMins - 45)
  const isEveningTime = currentMins >= (scheduledEndMins - 15);
  const isNearDynamicEnd = currentMins >= (dynamicShiftEndMins - 45);

  if (hours >= minFullTimeHours && (isEveningTime || isNearDynamicEnd)) {
    return {
      completed: true,
      reason: `Evening shift departure: worked ${hours.toFixed(2)} hrs (>= ${minFullTimeHours.toFixed(2)}h) at ${payload.timeStr}`,
    };
  }

  // Otherwise, it is a mid-shift door access (lunch, tea, stepping out)
  return {
    completed: false,
    reason: `Mid-shift door access: worked ${hours.toFixed(2)} hrs (< ${minFullTimeHours.toFixed(2)}h min or before evening ${Math.floor(scheduledEndMins / 60)}:${String(scheduledEndMins % 60).padStart(2, '0')})`,
  };
}

/**
 * Fetch WhatsApp Gupshup configuration from payroll_settings table
 */
export async function getWhatsAppSettings(): Promise<WhatsAppSettings> {
  let settings: WhatsAppSettings = { ...DEFAULT_SETTINGS };

  try {
    const raw = await getCachedPayrollSetting('whatsapp_gupshup_config');
    if (raw) {
      const parsed = JSON.parse(raw);
      settings = { ...DEFAULT_SETTINGS, ...parsed };
    }
  } catch (error) {
    console.error('Failed to load WhatsApp settings:', error);
  }

  // Priority override: Use environment variable for sensitive API Key if set
  if (process.env.GUPSHUP_API_KEY && process.env.GUPSHUP_API_KEY.trim() !== '') {
    settings.apiKey = process.env.GUPSHUP_API_KEY.trim();
  }

  return settings;
}

const GUPSHUP_TIMEOUT_MS = 12000;

export interface GupshupApiResult {
  success: boolean;
  message: string;
  data?: any;
  statusCode?: number;
}

/**
 * Send raw WhatsApp text message via Gupshup API
 */
export async function sendGupshupWhatsApp(
  toMobile: string,
  messageText: string,
  preloadedSettings?: WhatsAppSettings
): Promise<GupshupApiResult> {
  const settings = preloadedSettings ?? await getWhatsAppSettings();

  if (!settings.enabled) {
    return { success: false, message: 'WhatsApp notifications are disabled in settings.' };
  }

  if (!settings.apiKey || !settings.sourceNumber) {
    return { success: false, message: 'Gupshup API Key or Source Phone Number is missing in settings.' };
  }

  // Format mobile number: Ensure Indian country code prefix 91 if 10 digits
  let formattedNumber = toMobile.replace(/[^0-9]/g, '');
  if (formattedNumber.length === 10) {
    formattedNumber = '91' + formattedNumber;
  }

  try {
    const params = new URLSearchParams();
    params.append('channel', 'whatsapp');
    params.append('source', settings.sourceNumber.replace(/[^0-9]/g, ''));
    params.append('destination', formattedNumber);
    params.append('message', JSON.stringify({ type: 'text', text: messageText }));
    if (settings.appName) {
      params.append('src.name', settings.appName);
    }

    const response = await fetch('https://api.gupshup.io/wa/api/v1/msg', {
      method: 'POST',
      headers: {
        'Cache-Control': 'no-cache',
        'Content-Type': 'application/x-www-form-urlencoded',
        'apikey': settings.apiKey,
      },
      body: params.toString(),
      signal: AbortSignal.timeout(GUPSHUP_TIMEOUT_MS),
    });

    const resData = await response.json().catch(() => ({}));

    if (response.ok && (resData.status === 'submitted' || resData.status === 'success')) {
      return { success: true, message: 'WhatsApp message sent successfully via Gupshup!', data: resData, statusCode: response.status };
    } else {
      return {
        success: false,
        message: resData.message || resData.error || `Gupshup API returned status ${response.status}`,
        data: resData,
        statusCode: response.status,
      };
    }
  } catch (error: any) {
    console.error('Gupshup WhatsApp API Exception:', error);
    return { success: false, message: error.message || 'Network error connecting to Gupshup API' };
  }
}

export interface GupshupMediaHeader {
  type: 'document' | 'image' | 'video';
  url: string;
  filename?: string;
}

/**
 * Send WhatsApp Template Message via Gupshup Template API (supports text and media templates)
 */
export async function sendGupshupTemplate(
  toMobile: string,
  templateId: string,
  paramsList: string[],
  mediaHeader?: GupshupMediaHeader,
  preloadedSettings?: WhatsAppSettings
): Promise<GupshupApiResult> {
  const settings = preloadedSettings ?? await getWhatsAppSettings();

  if (!settings.enabled) {
    return { success: false, message: 'WhatsApp notifications are disabled in settings.' };
  }

  if (!settings.apiKey || !settings.sourceNumber) {
    return { success: false, message: 'Gupshup API Key or Source Phone Number is missing.' };
  }

  let formattedNumber = toMobile.replace(/[^0-9]/g, '');
  if (formattedNumber.length === 10) {
    formattedNumber = '91' + formattedNumber;
  }

  try {
    const params = new URLSearchParams();
    params.append('channel', 'whatsapp');
    params.append('source', settings.sourceNumber.replace(/[^0-9]/g, ''));
    params.append('destination', formattedNumber);
    params.append('template', JSON.stringify({ id: templateId, params: paramsList }));

    if (mediaHeader && mediaHeader.url) {
      if (mediaHeader.type === 'document') {
        params.append(
          'message',
          JSON.stringify({
            type: 'document',
            document: {
              link: mediaHeader.url,
              filename: mediaHeader.filename || 'Document.pdf',
            },
          })
        );
      } else if (mediaHeader.type === 'image') {
        params.append(
          'message',
          JSON.stringify({
            type: 'image',
            image: {
              link: mediaHeader.url,
            },
          })
        );
      }
    }

    if (settings.appName) {
      params.append('src.name', settings.appName);
    }

    const response = await fetch('https://api.gupshup.io/wa/api/v1/template/msg', {
      method: 'POST',
      headers: {
        'Cache-Control': 'no-cache',
        'Content-Type': 'application/x-www-form-urlencoded',
        'apikey': settings.apiKey,
      },
      body: params.toString(),
      signal: AbortSignal.timeout(GUPSHUP_TIMEOUT_MS),
    });

    const resData = await response.json().catch(() => ({}));

    if (response.ok && (resData.status === 'submitted' || resData.status === 'success')) {
      return { success: true, message: 'WhatsApp Template Message sent successfully via Gupshup!', data: resData, statusCode: response.status };
    } else {
      return {
        success: false,
        message: resData.message || resData.error || `Gupshup API returned status ${response.status}`,
        data: resData,
        statusCode: response.status,
      };
    }
  } catch (error: any) {
    return { success: false, message: error.message || 'Network error connecting to Gupshup API' };
  }
}

/**
 * Send raw WhatsApp document/file attachment directly via Gupshup API
 */
export async function sendGupshupWhatsAppDocument(
  toMobile: string,
  documentUrl: string,
  filename: string,
  caption?: string,
  preloadedSettings?: WhatsAppSettings
): Promise<GupshupApiResult> {
  const settings = preloadedSettings ?? await getWhatsAppSettings();

  if (!settings.enabled) {
    return { success: false, message: 'WhatsApp notifications are disabled in settings.' };
  }

  if (!settings.apiKey || !settings.sourceNumber) {
    return { success: false, message: 'Gupshup API Key or Source Phone Number is missing in settings.' };
  }

  let formattedNumber = toMobile.replace(/[^0-9]/g, '');
  if (formattedNumber.length === 10) {
    formattedNumber = '91' + formattedNumber;
  }

  try {
    const params = new URLSearchParams();
    params.append('channel', 'whatsapp');
    params.append('source', settings.sourceNumber.replace(/[^0-9]/g, ''));
    params.append('destination', formattedNumber);
    params.append(
      'message',
      JSON.stringify({
        type: 'file',
        url: documentUrl,
        filename,
        caption: caption || '',
      })
    );
    if (settings.appName) {
      params.append('src.name', settings.appName);
    }

    const response = await fetch('https://api.gupshup.io/wa/api/v1/msg', {
      method: 'POST',
      headers: {
        'Cache-Control': 'no-cache',
        'Content-Type': 'application/x-www-form-urlencoded',
        'apikey': settings.apiKey,
      },
      body: params.toString(),
      signal: AbortSignal.timeout(GUPSHUP_TIMEOUT_MS),
    });

    const resData = await response.json().catch(() => ({}));

    if (response.ok && (resData.status === 'submitted' || resData.status === 'success')) {
      return { success: true, message: 'WhatsApp PDF document sent successfully via Gupshup!', data: resData, statusCode: response.status };
    } else {
      return {
        success: false,
        message: resData.message || resData.error || `Gupshup API returned status ${response.status}`,
        data: resData,
        statusCode: response.status,
      };
    }
  } catch (error: any) {
    console.error('Gupshup WhatsApp Document API Exception:', error);
    return { success: false, message: error.message || 'Network error connecting to Gupshup API' };
  }
}

// In-memory cache to prevent duplicate WhatsApp notifications
// Key: mobile_type_dateStr or mobile
interface SentLogoutRecord {
  sentAt: number;
  timeStr: string;
  workingHours: number;
}
const sentNotificationCache = new Map<string, SentLogoutRecord | number>();

/**
 * Format and send automated Check-in (Login) or Check-out (Logout) Notification
 * via Email, WhatsApp (Gupshup), or Both based on global notification channel settings.
 */
export async function sendAttendanceWhatsAppNotification(payload: WhatsAppNotificationPayload): Promise<{ success: boolean; message: string }> {
  const [settings, channelConfig] = await Promise.all([
    getWhatsAppSettings(),
    getNotificationChannelConfig(),
  ]);

  const useWhatsApp = channelUsesWhatsApp(channelConfig.attendanceChannel);
  const useEmail = channelUsesEmail(channelConfig.attendanceChannel);

  const canTryWhatsApp =
    useWhatsApp &&
    settings.enabled &&
    Boolean(payload.mobile && payload.mobile.trim() !== '') &&
    ((payload.type === 'LOGIN' && settings.notifyLogin) ||
      (payload.type === 'LOGOUT' && settings.notifyLogout));

  const canTryEmail =
    useEmail &&
    Boolean(payload.email && payload.email.trim().includes('@')) &&
    ((payload.type === 'LOGIN' && channelConfig.notifyLoginEmail) ||
      (payload.type === 'LOGOUT' && channelConfig.notifyLogoutEmail));

  if (!canTryWhatsApp && !canTryEmail) {
    return {
      success: false,
      message: `No active ${channelConfig.attendanceChannel} attendance channel available for ${payload.employeeName}`,
    };
  }

  const cleanMobile = (payload.mobile || '').replace(/[^0-9]/g, '');
  const dedupeIdentity = cleanMobile || (payload.email || payload.employeeName).trim().toLowerCase();
  const now = Date.now();

  if (!payload.force) {
    // 1. DEDUPLICATION RULE 1: Only ONE LOGIN alert per employee per day
    if (payload.type === 'LOGIN') {
      const loginKey = `LOGIN_${dedupeIdentity}_${payload.dateStr}`;
      if (sentNotificationCache.has(loginKey)) {
        console.log(`[Alert Guard] Skipped duplicate LOGIN alert for ${payload.employeeName} (${dedupeIdentity}) on ${payload.dateStr}`);
        return { success: true, message: 'Skipped duplicate LOGIN notification for today' };
      }
    }

    // 2. DEDUPLICATION & RESEND RULE: Prevent duplicates, but ALLOW resending if employee stayed >= 30 mins longer
    if (payload.type === 'LOGOUT') {
      const logoutKey = `LOGOUT_${dedupeIdentity}_${payload.dateStr}`;
      const existingAlert = sentNotificationCache.get(logoutKey) as SentLogoutRecord | number | undefined;

      if (existingAlert) {
        const prevHours = typeof existingAlert === 'object' ? (existingAlert.workingHours || 0) : 0;
        const prevSentAt = typeof existingAlert === 'object' ? existingAlert.sentAt : Number(existingAlert);
        const hoursGained = (payload.workingHours || 0) - prevHours;
        const timePassedMs = now - prevSentAt;

        if (hoursGained >= 0.5 && timePassedMs >= 20 * 60 * 1000) {
          console.log(`[Alert Guard] Employee ${payload.employeeName} stayed longer (+${hoursGained.toFixed(2)}h, now ${payload.workingHours}h). Sending updated LOGOUT alert for ${payload.timeStr}.`);
        } else {
          console.log(`[Alert Guard] Skipped duplicate/minor LOGOUT alert for ${payload.employeeName} (${dedupeIdentity}) on ${payload.dateStr}`);
          return { success: true, message: 'Skipped duplicate LOGOUT notification for today' };
        }
      }
    }

    // 3. SMART SHIFT-END & DOOR-ACCESS FILTER: Suppress LOGOUT alerts for mid-shift door access
    if (payload.type === 'LOGOUT') {
      const check = isShiftActuallyCompleted({
        timeStr: payload.timeStr,
        workingHours: payload.workingHours,
        loginTime: payload.loginTime,
        shiftStartTime: payload.shiftStartTime,
        shiftEndTime: payload.shiftEndTime,
        standardWorkingHours: payload.standardWorkingHours,
      });

      if (!check.completed) {
        console.log(`[Alert Guard] Suppressed LOGOUT alert for ${payload.employeeName} (${dedupeIdentity}): ${check.reason}`);
        return { success: true, message: `Suppressed LOGOUT notification (${check.reason})` };
      }
    }

    // 4. Cooldown Window - Max 1 message per 10 minutes per employee for LOGOUT
    if (payload.type === 'LOGOUT') {
      const lastLogoutKey = `LOGOUT_${dedupeIdentity}`;
      const lastSentTime = Number(sentNotificationCache.get(lastLogoutKey) || 0);
      const cooldownMs = 10 * 60 * 1000;

      if (now - lastSentTime < cooldownMs) {
        const waitMins = Math.ceil((cooldownMs - (now - lastSentTime)) / 60000);
        console.log(`[Alert Guard] Cooldown active for ${payload.employeeName} (${dedupeIdentity}). Skipped duplicate LOGOUT alert (${waitMins}m remaining).`);
        return { success: true, message: `Skipped LOGOUT notification (10m cooldown active, ${waitMins}m remaining)` };
      }
    }
  }

  const lateMins = payload.lateMinutes ?? calculateLateMinutes(payload.timeStr, payload.shiftStartTime);
  const lateStr = lateMins > 0 ? `Late (${lateMins} mins)` : 'On Time';

  const statusParts: string[] = [];
  let anySuccess = false;

  const tasks: Promise<void>[] = [];

  if (canTryEmail && payload.email) {
    tasks.push(
      sendAttendanceAlertEmail({
        to: payload.email,
        employeeName: payload.employeeName,
        type: payload.type,
        dateStr: payload.dateStr,
        timeStr: payload.timeStr,
        workingHours: payload.workingHours,
        lateMinutes: lateMins,
        companyName: payload.companyName,
      }).then((emailRes) => {
        if (emailRes.success) {
          anySuccess = true;
          statusParts.push(`Email sent (${maskEmail(payload.email!)})`);
        } else {
          statusParts.push(`Email failed: ${emailRes.message}`);
        }
      })
    );
  }

  if (canTryWhatsApp) {
    tasks.push(
      (async () => {
        let waResult: { success: boolean; message: string; data?: any };

        if (settings.useTemplate) {
          const templateId = payload.type === 'LOGIN'
            ? (settings.templateIdLogin?.trim() || 'employee_checkin_alert')
            : (settings.templateIdLogout?.trim() || 'attendance_logout_alert');

          const totalWorkingMins = Math.round((payload.workingHours || 0) * 60);
          const wHours = Math.floor(totalWorkingMins / 60);
          const wMins = totalWorkingMins % 60;
          const workingHrsStr = `${wHours}.${String(wMins).padStart(2, '0')}`;

          if (templateId && templateId.trim() !== '') {
            const templateParams = payload.type === 'LOGIN'
              ? [payload.employeeName, payload.dateStr, payload.timeStr, lateStr]
              : [payload.employeeName, payload.dateStr, payload.timeStr, workingHrsStr];
            waResult = await sendGupshupTemplate(payload.mobile, templateId, templateParams, undefined, settings);
          } else {
            waResult = await sendFallbackText();
          }
        } else {
          waResult = await sendFallbackText();
        }

        if (waResult.success) {
          anySuccess = true;
          statusParts.push('WhatsApp sent');
        } else {
          statusParts.push(`WhatsApp failed: ${waResult.message}`);
        }
      })()
    );
  }

  await Promise.all(tasks);

  // If successfully sent via at least one channel, record in dedupe cache
  if (anySuccess) {
    if (payload.type === 'LOGIN') {
      sentNotificationCache.set(`LOGIN_${dedupeIdentity}_${payload.dateStr}`, now);
    } else if (payload.type === 'LOGOUT') {
      sentNotificationCache.set(`LOGOUT_${dedupeIdentity}_${payload.dateStr}`, {
        sentAt: now,
        timeStr: payload.timeStr,
        workingHours: payload.workingHours || 0,
      });
      sentNotificationCache.set(`LOGOUT_${dedupeIdentity}`, now);
    }
  }

  return {
    success: anySuccess,
    message: statusParts.join(' · ') || 'Notification failed',
  };

  async function sendFallbackText() {
    const company = payload.companyName || 'MY PAIN CLINIC GLOBAL';
    let message = '';

    if (payload.type === 'LOGIN') {
      message = `${company}\n` +
        `Hello ${payload.employeeName},\n` +
        `Your Check-in (Login) has been recorded for ${payload.dateStr}.\n` +
        `⏰ Login Time: ${payload.timeStr}\n` +
        `Have a productive day!`;
    } else {
      const totalWorkingMins = Math.round((payload.workingHours || 0) * 60);
      const wHours = Math.floor(totalWorkingMins / 60);
      const wMins = totalWorkingMins % 60;
      const hrsVal = `${wHours}.${String(wMins).padStart(2, '0')}`;
      message = `${company}\n` +
        `Hello ${payload.employeeName},\n` +
        `Your Check-out (Logout) has been recorded for ${payload.dateStr}.\n` +
        `⏰ Logout Time: ${payload.timeStr}\n` +
        `⏱️ Working Hours: ${hrsVal} hrs\n` +
        `Thank you & have a great evening!`;
    }

    return sendGupshupWhatsApp(payload.mobile, message, settings);
  }
}

// ============================================================
// Leave Status (Approval / Rejection) WhatsApp Notifications
// ============================================================

export interface LeaveWhatsAppNotificationPayload {
  employeeName: string;
  mobile: string;
  email?: string | null;
  status: 'APPROVED' | 'REJECTED' | 'CANCELLED';
  leaveType: string;
  fromDateStr: string;
  toDateStr: string;
  isHalfDay?: boolean;
  halfDayTime?: string | null;
  isSuddenLeave?: boolean;
  approvedBy?: string | null;
  remarks?: string | null;
  companyName?: string;
}

export function formatLeaveWhatsAppMessage(payload: LeaveWhatsAppNotificationPayload): string {
  const company = payload.companyName || 'MY PAIN CLINIC GLOBAL';
  const typeFormatted = payload.leaveType.replace(/_/g, ' ');
  const duration = payload.isHalfDay
    ? `Half Day ${payload.halfDayTime ? `(${payload.halfDayTime})` : ''}`
    : (payload.fromDateStr === payload.toDateStr ? payload.fromDateStr : `${payload.fromDateStr} to ${payload.toDateStr}`);
  const suddenTag = payload.isSuddenLeave ? '• *Category:* 🚨 Sudden Leave (On The Spot)\n' : '';

  if (payload.status === 'APPROVED') {
    return `*${company}*\n\n` +
      `Dear *${payload.employeeName}*,\n\n` +
      `Your leave application has been *APPROVED* by Management. ✅\n\n` +
      `📋 *Leave Details:*\n` +
      `• *Leave Type:* ${typeFormatted}\n` +
      suddenTag +
      `• *Duration:* ${duration}\n` +
      (payload.fromDateStr !== payload.toDateStr ? `• *From Date:* ${payload.fromDateStr}\n• *To Date:* ${payload.toDateStr}\n` : '') +
      `• *Approved By:* Management\n\n` +
      `Thank you,\n` +
      `*Management*`;
  } else if (payload.status === 'REJECTED') {
    return `*${company}*\n\n` +
      `Dear *${payload.employeeName}*,\n\n` +
      `Your leave application has been *REJECTED* by Management. ❌\n\n` +
      `📋 *Leave Details:*\n` +
      `• *Leave Type:* ${typeFormatted}\n` +
      suddenTag +
      `• *Duration:* ${duration}\n` +
      (payload.fromDateStr !== payload.toDateStr ? `• *From Date:* ${payload.fromDateStr}\n• *To Date:* ${payload.toDateStr}\n` : '') +
      (payload.remarks ? `• *Reason:* ${payload.remarks}\n` : '') +
      `• *Status:* Rejected by Management\n\n` +
      `If you have any questions, please contact management.\n\n` +
      `Thank you,\n` +
      `*Management*`;
  } else {
    return `*${company}*\n\n` +
      `Dear *${payload.employeeName}*,\n\n` +
      `Your approved leave for *${duration}* has been *CANCELLED* by Management.\n\n` +
      suddenTag +
      `Thank you,\n` +
      `*Management*`;
  }
}

/**
 * Format and send automated Leave Status (Approved / Rejected / Cancelled) Notification
 * via Email, WhatsApp, or Both according to global notification channel settings.
 * Also returns a direct WhatsApp Web URL for 1-click manual sharing when mobile is available.
 */
export async function sendLeaveWhatsAppNotification(
  payload: LeaveWhatsAppNotificationPayload
): Promise<{ success: boolean; message: string; whatsappUrl?: string }> {
  const cleanMobile = (payload.mobile || '').replace(/[^0-9]/g, '');
  const formattedMobile = cleanMobile.length === 10 ? '91' + cleanMobile : cleanMobile;
  const messageText = formatLeaveWhatsAppMessage(payload);
  const whatsappUrl = cleanMobile
    ? `https://api.whatsapp.com/send?phone=${formattedMobile}&text=${encodeURIComponent(messageText)}`
    : undefined;

  const [settings, channelConfig] = await Promise.all([
    getWhatsAppSettings(),
    getNotificationChannelConfig(),
  ]);

  const useEmail =
    channelUsesEmail(channelConfig.leaveStatusChannel) &&
    channelConfig.notifyLeaveStatusEmail !== false &&
    Boolean(payload.email && payload.email.trim().includes('@'));

  const useWhatsApp =
    channelUsesWhatsApp(channelConfig.leaveStatusChannel) &&
    settings.enabled &&
    settings.notifyLeaveStatus !== false &&
    Boolean(cleanMobile);

  if (!useEmail && !useWhatsApp) {
    return {
      success: false,
      message: 'No active leave notification channel enabled or recipient contact missing.',
      whatsappUrl,
    };
  }

  let anySuccess = false;
  const statusParts: string[] = [];
  const tasks: Promise<void>[] = [];

  if (useEmail && payload.email) {
    tasks.push(
      sendLeaveStatusEmail({
        to: payload.email,
        employeeName: payload.employeeName,
        status: payload.status,
        leaveType: payload.leaveType,
        fromDateStr: payload.fromDateStr,
        toDateStr: payload.toDateStr,
        isHalfDay: payload.isHalfDay,
        halfDayTime: payload.halfDayTime,
        isSuddenLeave: payload.isSuddenLeave,
        remarks: payload.remarks,
        companyName: payload.companyName,
      }).then((emailRes) => {
        if (emailRes.success) {
          anySuccess = true;
          statusParts.push(`Email sent (${maskEmail(payload.email!)})`);
        } else {
          statusParts.push(`Email failed: ${emailRes.message}`);
        }
      })
    );
  }

  if (useWhatsApp) {
    tasks.push(
      (async () => {
        if (settings.useTemplate && settings.templateIdLeave) {
          const duration = payload.isHalfDay
            ? `Half Day ${payload.halfDayTime ? `(${payload.halfDayTime})` : ''}`
            : (payload.fromDateStr === payload.toDateStr ? payload.fromDateStr : `${payload.fromDateStr} to ${payload.toDateStr}`);

          const paramsList = [
            payload.employeeName,
            payload.status,
            payload.leaveType.replace(/_/g, ' '),
            duration,
            payload.status === 'APPROVED'
              ? 'Approved by Management'
              : payload.status === 'CANCELLED'
              ? (payload.remarks || 'Cancelled by Management')
              : (payload.remarks || 'Rejected by Management'),
          ];

          const tmplRes = await sendGupshupTemplate(cleanMobile, settings.templateIdLeave, paramsList, undefined, settings);
          if (tmplRes.success) {
            anySuccess = true;
            statusParts.push('WhatsApp sent');
            return;
          }
          console.warn('Gupshup template delivery failed, falling back to raw message:', tmplRes.message);
        }

        const sendRes = await sendGupshupWhatsApp(cleanMobile, messageText, settings);
        if (sendRes.success) {
          anySuccess = true;
          statusParts.push('WhatsApp sent');
        } else {
          statusParts.push(`WhatsApp failed: ${sendRes.message}`);
        }
      })()
    );
  }

  await Promise.all(tasks);

  return {
    success: anySuccess,
    message: statusParts.join(' · ') || 'Notification failed',
    whatsappUrl,
  };
}


