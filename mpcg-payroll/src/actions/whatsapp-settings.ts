'use server';

import { prisma } from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import { isMaskedOrBlank } from '@/lib/secret-utils';
import { revalidatePath } from 'next/cache';
import { invalidatePayrollSettingCache } from '@/lib/settings-cache';
import { getWhatsAppSettings, WhatsAppSettings } from '@/lib/whatsapp';

async function requireNotificationAccess() {
  const session = await auth();
  if (!session?.user) return { ok: false as const, message: 'Unauthorized' };
  if (session.user.role !== 'SUPER_ADMIN' && !hasPermission(session.user, 'settings.notifications')) {
    return { ok: false as const, message: 'Permission denied: Notification settings access required.' };
  }
  return { ok: true as const, session };
}

export async function fetchWhatsAppConfig(): Promise<WhatsAppSettings & { hasApiKey?: boolean }> {
  const check = await requireNotificationAccess();
  if (!check.ok) {
    throw new Error(check.message);
  }
  const config = await getWhatsAppSettings();
  return {
    ...config,
    apiKey: '',
    hasApiKey: Boolean(config.apiKey && config.apiKey.trim() !== ''),
  };
}

export async function saveWhatsAppConfig(config: WhatsAppSettings) {
  const check = await requireNotificationAccess();
  if (!check.ok) {
    return { success: false, message: check.message };
  }

  try {
    // Preserve existing stored DB apiKey if user left the password field blank/masked
    let nextApiKey = (config.apiKey || '').trim();
    if (isMaskedOrBlank(nextApiKey)) {
      const existing = await prisma.payrollSetting.findUnique({
        where: { key: 'whatsapp_gupshup_config' },
        select: { value: true },
      });
      if (existing?.value) {
        try {
          const parsed = JSON.parse(existing.value);
          nextApiKey = String(parsed.apiKey || '');
        } catch {
          nextApiKey = '';
        }
      } else {
        nextApiKey = '';
      }
    }

    const sanitizedConfig: WhatsAppSettings = { ...config, apiKey: nextApiKey };

    await prisma.payrollSetting.upsert({
      where: { key: 'whatsapp_gupshup_config' },
      update: {
        value: JSON.stringify(sanitizedConfig),
        category: 'whatsapp',
      },
      create: {
        key: 'whatsapp_gupshup_config',
        value: JSON.stringify(sanitizedConfig),
        category: 'whatsapp',
        description: 'Gupshup WhatsApp API Credentials & Attendance Alert Preferences',
      },
    });

    invalidatePayrollSettingCache('whatsapp_gupshup_config');
    revalidatePath('/dashboard/settings/whatsapp');
    return { success: true, message: 'WhatsApp Gupshup settings saved successfully!' };
  } catch (error: any) {
    console.error('Failed to save WhatsApp config:', error);
    return { success: false, message: 'Failed to save WhatsApp settings' };
  }
}

export async function testWhatsAppMessage(targetMobile: string, type: 'LOGIN' | 'LOGOUT' | 'LEAVE' | 'SALARY_SLIP' = 'LOGIN') {
  const check = await requireNotificationAccess();
  if (!check.ok) {
    return { success: false, message: check.message };
  }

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
