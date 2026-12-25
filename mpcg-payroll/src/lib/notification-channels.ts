import { getCachedPayrollSetting, invalidatePayrollSettingCache } from '@/lib/settings-cache';

export type NotificationChannel = 'EMAIL' | 'WHATSAPP' | 'BOTH';

export interface NotificationChannelConfig {
  otpChannel: NotificationChannel;
  attendanceChannel: NotificationChannel;
  leaveStatusChannel: NotificationChannel;
  leaveApprovalOtpEmail: string;
  notifyLoginEmail: boolean;
  notifyLogoutEmail: boolean;
  notifyLeaveStatusEmail: boolean;
}

export const NOTIFICATION_CHANNEL_KEY = 'notification_channel_config';

export const DEFAULT_CHANNEL_CONFIG: NotificationChannelConfig = {
  otpChannel: 'EMAIL',
  attendanceChannel: 'EMAIL',
  leaveStatusChannel: 'EMAIL',
  leaveApprovalOtpEmail: '',
  notifyLoginEmail: true,
  notifyLogoutEmail: true,
  notifyLeaveStatusEmail: true,
};

function normalizeChannel(val: unknown, fallback: NotificationChannel): NotificationChannel {
  const upper = String(val || '').toUpperCase();
  if (upper === 'EMAIL' || upper === 'WHATSAPP' || upper === 'BOTH') {
    return upper;
  }
  return fallback;
}

export async function getNotificationChannelConfig(): Promise<NotificationChannelConfig> {
  try {
    const raw = await getCachedPayrollSetting(NOTIFICATION_CHANNEL_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        otpChannel: normalizeChannel(parsed.otpChannel, DEFAULT_CHANNEL_CONFIG.otpChannel),
        attendanceChannel: normalizeChannel(parsed.attendanceChannel, DEFAULT_CHANNEL_CONFIG.attendanceChannel),
        leaveStatusChannel: normalizeChannel(parsed.leaveStatusChannel, DEFAULT_CHANNEL_CONFIG.leaveStatusChannel),
        leaveApprovalOtpEmail: typeof parsed.leaveApprovalOtpEmail === 'string' ? parsed.leaveApprovalOtpEmail.trim() : '',
        notifyLoginEmail: parsed.notifyLoginEmail !== false,
        notifyLogoutEmail: parsed.notifyLogoutEmail !== false,
        notifyLeaveStatusEmail: parsed.notifyLeaveStatusEmail !== false,
      };
    }
  } catch (error) {
    console.error('Failed to load notification channel config:', error);
  }
  return { ...DEFAULT_CHANNEL_CONFIG };
}

export function invalidateNotificationChannelCache(): void {
  invalidatePayrollSettingCache(NOTIFICATION_CHANNEL_KEY);
}

export function channelUsesEmail(channel: NotificationChannel): boolean {
  return channel === 'EMAIL' || channel === 'BOTH';
}

export function channelUsesWhatsApp(channel: NotificationChannel): boolean {
  return channel === 'WHATSAPP' || channel === 'BOTH';
}

export function maskEmail(email: string): string {
  const trimmed = (email || '').trim();
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 0) return trimmed;
  const local = trimmed.slice(0, atIdx);
  const domain = trimmed.slice(atIdx);
  if (local.length <= 2) {
    return `${local[0]}***${domain}`;
  }
  return `${local.slice(0, 2)}***${domain}`;
}
