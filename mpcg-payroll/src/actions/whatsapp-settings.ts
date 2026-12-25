'use server';

import { prisma } from '@/lib/prisma';
import { revalidatePath } from 'next/cache';
import { invalidatePayrollSettingCache } from '@/lib/settings-cache';
import { getWhatsAppSettings, WhatsAppSettings } from '@/lib/whatsapp';
import {
  getNotificationChannelConfig,
  invalidateNotificationChannelCache,
  NOTIFICATION_CHANNEL_KEY,
  type NotificationChannelConfig,
} from '@/lib/notification-channels';
import { sendAttendanceAlertEmail, sendLeaveStatusEmail, sendOtpEmail } from '@/lib/email';

export async function fetchWhatsAppConfig(): Promise<WhatsAppSettings> {
  return getWhatsAppSettings();
}

export async function fetchNotificationChannelConfig(): Promise<NotificationChannelConfig> {
  return getNotificationChannelConfig();
}

export async function saveNotificationChannelConfig(channelConfig: NotificationChannelConfig) {
  try {
    await prisma.payrollSetting.upsert({
      where: { key: NOTIFICATION_CHANNEL_KEY },
      update: {
        value: JSON.stringify(channelConfig),
        category: 'notifications',
      },
      create: {
        key: NOTIFICATION_CHANNEL_KEY,
        value: JSON.stringify(channelConfig),
        category: 'notifications',
        description: 'Notification delivery channel preferences (Email / WhatsApp / Both)',
      },
    });

    invalidateNotificationChannelCache();
    revalidatePath('/dashboard/settings/whatsapp');
    revalidatePath('/portal');
    revalidatePath('/apply-leave');
    return { success: true, message: 'Notification channel preferences saved successfully!' };
  } catch (error: any) {
    console.error('Failed to save notification channel config:', error);
    return { success: false, message: error.message || 'Failed to save notification channel preferences' };
  }
}

export async function saveWhatsAppConfig(
  config: WhatsAppSettings,
  channelConfig?: NotificationChannelConfig
) {
  try {
    await prisma.payrollSetting.upsert({
      where: { key: 'whatsapp_gupshup_config' },
      update: {
        value: JSON.stringify(config),
        category: 'whatsapp',
      },
      create: {
        key: 'whatsapp_gupshup_config',
        value: JSON.stringify(config),
        category: 'whatsapp',
        description: 'Gupshup WhatsApp API Credentials & Attendance Alert Preferences',
      },
    });

    invalidatePayrollSettingCache('whatsapp_gupshup_config');

    if (channelConfig) {
      await prisma.payrollSetting.upsert({
        where: { key: NOTIFICATION_CHANNEL_KEY },
        update: {
          value: JSON.stringify(channelConfig),
          category: 'notifications',
        },
        create: {
          key: NOTIFICATION_CHANNEL_KEY,
          value: JSON.stringify(channelConfig),
          category: 'notifications',
          description: 'Notification delivery channel preferences (Email / WhatsApp / Both)',
        },
      });
      invalidateNotificationChannelCache();
      revalidatePath('/portal');
      revalidatePath('/apply-leave');
    }

    revalidatePath('/dashboard/settings/whatsapp');
    return { success: true, message: 'Notification & channel settings saved successfully!' };
  } catch (error: any) {
    console.error('Failed to save WhatsApp config:', error);
    return { success: false, message: error.message || 'Failed to save WhatsApp settings' };
  }
}

export async function testEmailAlertMessage(
  targetEmail: string,
  type: 'LOGIN' | 'LOGOUT' | 'LEAVE' | 'OTP' = 'LOGIN'
) {
  const email = (targetEmail || '').trim();
  if (!email || !email.includes('@')) {
    return { success: false, message: 'Please enter a valid recipient email address for testing.' };
  }

  const todayStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  if (type === 'OTP') {
    return sendOtpEmail({
      to: email,
      recipientName: 'Test Employee',
      otpCode: '123456',
      purpose: 'PORTAL_LOGIN',
      details: 'This is a test OTP email from your MPCG Payroll system.',
    });
  }

  if (type === 'LEAVE') {
    return sendLeaveStatusEmail({
      to: email,
      employeeName: 'Test Employee',
      status: 'APPROVED',
      leaveType: 'PAID_LEAVE',
      fromDateStr: todayStr,
      toDateStr: todayStr,
      companyName: 'MY PAIN CLINIC GLOBAL',
    });
  }

  return sendAttendanceAlertEmail({
    to: email,
    employeeName: 'Test Employee',
    type,
    dateStr: todayStr,
    timeStr: type === 'LOGIN' ? '09:30 AM' : '06:30 PM',
    workingHours: 9.0,
    lateMinutes: 0,
    companyName: 'MY PAIN CLINIC GLOBAL',
  });
}

export async function testWhatsAppMessage(targetMobile: string, type: 'LOGIN' | 'LOGOUT' | 'LEAVE' | 'SALARY_SLIP' = 'LOGIN') {
  if (!targetMobile) {
    return { success: false, message: 'Please enter a target mobile number to send test message' };
  }

  const todayStr = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });

  if (type === 'SALARY_SLIP') {
    const { sendSalarySlipWhatsAppAPI } = await import('@/actions/salary-slip-whatsapp');
    const samplePayroll = await prisma.monthlyPayroll.findFirst({
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    if (!samplePayroll) {
      return { success: false, message: 'No payroll records found to test with. Generate at least one payroll first.' };
    }
    return sendSalarySlipWhatsAppAPI(samplePayroll.id);
  }

  if (type === 'LEAVE') {
    const { sendLeaveWhatsAppNotification } = await import('@/lib/whatsapp');
    return sendLeaveWhatsAppNotification({
      employeeName: 'Test Employee',
      mobile: targetMobile,
      status: 'APPROVED',
      leaveType: 'PAID_LEAVE',
      fromDateStr: todayStr,
      toDateStr: todayStr,
      approvedBy: 'HR Admin',
      companyName: 'MY PAIN CLINIC GLOBAL',
    });
  }

  const { sendAttendanceWhatsAppNotification } = await import('@/lib/whatsapp');

  return sendAttendanceWhatsAppNotification({
    employeeName: 'Test Employee',
    mobile: targetMobile,
    type,
    dateStr: todayStr,
    timeStr: type === 'LOGIN' ? '09:30 AM' : '06:30 PM',
    workingHours: 9.00,
    lateMinutes: 0,
    companyName: 'MY PAIN CLINIC GLOBAL',
    force: true,
  });
}
