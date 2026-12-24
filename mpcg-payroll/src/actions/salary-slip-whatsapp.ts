'use server';

import { prisma } from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';

async function requireWhatsAppSlipAccess() {
  const session = await auth();
  if (!session?.user) return { ok: false as const, message: 'Unauthorized' };
  if (
    session.user.role !== 'SUPER_ADMIN' &&
    !hasPermission(session.user, 'salary_slips.view') &&
    !hasPermission(session.user, 'payroll.view') &&
    !hasPermission(session.user, 'settings.notifications')
  ) {
    return { ok: false as const, message: 'Permission denied: Salary slip access required.' };
  }
  return { ok: true as const };
}
import {
  sendGupshupWhatsApp,
  sendGupshupTemplate,
  sendGupshupWhatsAppDocument,
  getWhatsAppSettings,
  WhatsAppSettings,
} from '@/lib/whatsapp';
import { generateSalarySlipToken } from '@/lib/salary-slip-token';
import { ensureDatabaseSchemaSynced } from '@/lib/db-auto-migrate';
import { revalidatePath } from 'next/cache';

function getMonthName(month: number): string {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months[month - 1] || 'Month';
}

function formatINR(amount: number): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(amount);
}

function isFatalGupshupStatus(statusCode?: number): boolean {
  return statusCode === 401 || statusCode === 402 || statusCode === 403;
}

export interface WhatsAppSlipInfo {
  success: boolean;
  message?: string;
  employeeName?: string;
  mobile?: string;
  whatsappUrl?: string;
  messageText?: string;
  slipUrl?: string;
}

interface WhatsAppSlipContext {
  info: WhatsAppSlipInfo;
  settings?: WhatsAppSettings;
  payroll?: {
    id: string;
    month: number;
    year: number;
    monthName: string;
    yearStr: string;
    netFormatted: string;
    paidDaysStr: string;
    filename: string;
    employeeName: string;
    employeeId: string;
    mobile: string;
  };
}

/**
 * Load payroll + WhatsApp settings in a single parallel roundtrip.
 */
async function loadWhatsAppSlipContext(payrollId: string, baseUrl?: string): Promise<WhatsAppSlipContext> {
  try {
    const [payroll, settings] = await Promise.all([
      prisma.monthlyPayroll.findUnique({
        where: { id: payrollId },
        include: {
          employee: true,
        },
      }),
      getWhatsAppSettings(),
    ]);

    if (!payroll) {
      return { info: { success: false, message: 'Payroll record not found' }, settings };
    }

    const mobile = payroll.employee.mobile;
    if (!mobile) {
      return {
        info: { success: false, message: `No mobile number found for ${payroll.employee.name}` },
        settings,
      };
    }

    const monthName = getMonthName(payroll.month);
    const yearStr = String(payroll.year);
    const paidDaysStr = String(Number(payroll.presentDays));
    const netFormatted = formatINR(Number(payroll.netSalary));

    const token = generateSalarySlipToken(payroll.id);
    const domain = (settings.publicAppUrl && settings.publicAppUrl.trim() !== '')
      ? settings.publicAppUrl.trim().replace(/\/+$/, '')
      : (baseUrl || process.env.NEXTAUTH_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const slipUrl = `${domain}/api/salary-slip/${payroll.id}?token=${token}`;

    const messageText =
`📄 *SALARY SLIP - MY PAIN CLINIC GLOBAL*

Hello *${payroll.employee.name}*,
Your salary slip for *${monthName} ${payroll.year}* is ready!

💵 *Net Salary*: ${netFormatted}
📅 *Paid Days*: ${paidDaysStr} days

View/Download your Salary Slip PDF:
${slipUrl}

Thank you!
*MPC Global Management*`;

    let cleanMobile = mobile.replace(/[^0-9]/g, '');
    if (cleanMobile.length === 10) {
      cleanMobile = '91' + cleanMobile;
    }

    const whatsappUrl = `https://wa.me/${cleanMobile}?text=${encodeURIComponent(messageText)}`;
    const safeEmpName = (payroll.employee.name || 'Employee').replace(/[^a-zA-Z0-9]/g, '_');
    const filename = `Salary_Slip_${safeEmpName}_${monthName}_${yearStr}.pdf`;

    return {
      settings,
      info: {
        success: true,
        employeeName: payroll.employee.name,
        mobile: cleanMobile,
        whatsappUrl,
        messageText,
        slipUrl,
      },
      payroll: {
        id: payroll.id,
        month: payroll.month,
        year: payroll.year,
        monthName,
        yearStr,
        netFormatted,
        paidDaysStr,
        filename,
        employeeName: payroll.employee.name,
        employeeId: payroll.employee.employeeId,
        mobile: cleanMobile,
      },
    };
  } catch (error) {
    console.error('Get WhatsApp slip info error:', error);
    return { info: { success: false, message: 'Failed to generate WhatsApp link' } };
  }
}

/**
 * Generate WhatsApp message & click URL for an employee's salary slip
 */
export async function getSalarySlipWhatsAppInfo(payrollId: string, baseUrl?: string): Promise<WhatsAppSlipInfo> {
  const check = await requireWhatsAppSlipAccess();
  if (!check.ok) {
    return { success: false, message: check.message };
  }
  const { info } = await loadWhatsAppSlipContext(payrollId, baseUrl);
  return info;
}

/**
 * Send salary slip via Gupshup WhatsApp API.
 * Supports:
 * 1. Direct PDF Media Template (attaches the .pdf document directly in chat)
 * 2. Text Template with secure download link
 * 3. Graceful fallback to raw WhatsApp API or WhatsApp Web
 */
export async function sendSalarySlipWhatsAppAPI(payrollId: string, baseUrl?: string) {
  const check = await requireWhatsAppSlipAccess();
  if (!check.ok) {
    return { success: false, sentViaApi: false, message: check.message };
  }
  const { info, settings, payroll } = await loadWhatsAppSlipContext(payrollId, baseUrl);
  if (!info.success || !info.mobile || !info.messageText || !info.slipUrl || !payroll || !settings) {
    return { success: false, sentViaApi: false, message: info.message || 'Could not retrieve employee WhatsApp information' };
  }

  if (!settings.enabled || !settings.apiKey) {
    return {
      success: true,
      sentViaApi: false,
      whatsappUrl: info.whatsappUrl,
      message: `WhatsApp API is disabled in settings. Click below to open in WhatsApp Web / App directly.`,
    };
  }

  const auditMeta = {
    employeeName: payroll.employeeName,
    employeeId: payroll.employeeId,
    month: payroll.month,
    year: payroll.year,
  };

  const mediaTemplateId = settings.templateIdSalarySlipMedia?.trim();
  const textTemplateId = settings.templateIdSalarySlip?.trim();

  // 1. Direct PDF Document Attachment via Gupshup Media Template (if configured)
  if (settings.useTemplate && mediaTemplateId) {
    const mediaParams = [
      payroll.employeeName,
      `${payroll.monthName} ${payroll.yearStr}`,
      payroll.netFormatted,
      payroll.paidDaysStr,
    ];

    const mediaRes = await sendGupshupTemplate(
      info.mobile,
      mediaTemplateId,
      mediaParams,
      {
        type: 'document',
        url: info.slipUrl,
        filename: payroll.filename,
      },
      settings
    );

    if (mediaRes.success) {
      await recordSalarySlipWhatsAppSentInternal(payrollId, info.mobile, auditMeta);
      return {
        success: true,
        sentViaApi: true,
        whatsappUrl: info.whatsappUrl,
        message: `Successfully sent Salary Slip PDF document directly via WhatsApp to ${payroll.employeeName} (${info.mobile})! 📎📄`,
      };
    }
    if (isFatalGupshupStatus(mediaRes.statusCode)) {
      return {
        success: false,
        sentViaApi: false,
        whatsappUrl: info.whatsappUrl,
        message: `WhatsApp API error (${mediaRes.statusCode}): ${mediaRes.message}. Click below to open in WhatsApp Web / Desktop directly.`,
      };
    }
    console.warn('Gupshup Media Document template delivery failed, trying text template fallback:', mediaRes.message);
  }

  // 2. Text Template with Download Link (5 parameters: Name, Month, Net, Days, Link)
  if (settings.useTemplate && textTemplateId) {
    const textTemplateParams = [
      payroll.employeeName,
      `${payroll.monthName} ${payroll.yearStr}`,
      payroll.netFormatted,
      payroll.paidDaysStr,
      info.slipUrl,
    ];

    const tmplRes = await sendGupshupTemplate(info.mobile, textTemplateId, textTemplateParams, undefined, settings);
    if (tmplRes.success) {
      await recordSalarySlipWhatsAppSentInternal(payrollId, info.mobile, auditMeta);
      return {
        success: true,
        sentViaApi: true,
        whatsappUrl: info.whatsappUrl,
        message: `Successfully sent Salary Slip via WhatsApp Template API to ${payroll.employeeName} (${info.mobile}).`,
      };
    }
    if (isFatalGupshupStatus(tmplRes.statusCode)) {
      return {
        success: false,
        sentViaApi: false,
        whatsappUrl: info.whatsappUrl,
        message: `WhatsApp API error (${tmplRes.statusCode}): ${tmplRes.message}. Click below to open in WhatsApp Web / Desktop directly.`,
      };
    }
    console.warn('Gupshup Text Template delivery failed:', tmplRes.message);
  }

  // 3. Raw Document API (if media mode is active and domain is reachable)
  if (settings.salarySlipMode === 'MEDIA_DOCUMENT' || Boolean(mediaTemplateId)) {
    const directDocRes = await sendGupshupWhatsAppDocument(
      info.mobile,
      info.slipUrl,
      payroll.filename,
      `Salary Slip for ${payroll.monthName} ${payroll.yearStr}`,
      settings
    );
    if (directDocRes.success) {
      await recordSalarySlipWhatsAppSentInternal(payrollId, info.mobile, auditMeta);
      return {
        success: true,
        sentViaApi: true,
        whatsappUrl: info.whatsappUrl,
        message: `Successfully delivered Salary Slip PDF directly to ${payroll.employeeName} (${info.mobile})! 📎`,
      };
    }
    if (isFatalGupshupStatus(directDocRes.statusCode)) {
      return {
        success: false,
        sentViaApi: false,
        whatsappUrl: info.whatsappUrl,
        message: `WhatsApp API error (${directDocRes.statusCode}): ${directDocRes.message}. Click below to open in WhatsApp Web / Desktop directly.`,
      };
    }
  }

  // 4. Raw Text API fallback
  const res = await sendGupshupWhatsApp(info.mobile, info.messageText, settings);
  if (res.success) {
    await recordSalarySlipWhatsAppSentInternal(payrollId, info.mobile, auditMeta);
    return {
      success: true,
      sentViaApi: true,
      whatsappUrl: info.whatsappUrl,
      message: `Successfully sent Salary Slip notification via WhatsApp API to ${payroll.employeeName} (${info.mobile}).`,
    };
  }

  return {
    success: false,
    sentViaApi: false,
    whatsappUrl: info.whatsappUrl,
    message: `WhatsApp API requires an approved Meta Template for automated delivery. Click below to open in WhatsApp Web / Desktop directly.`,
  };
}

interface WhatsAppAuditMeta {
  employeeName: string;
  employeeId: string;
  month: number;
  year: number;
}

async function recordSalarySlipWhatsAppSentInternal(
  payrollId: string,
  mobile?: string,
  preloadedMeta?: WhatsAppAuditMeta
) {
  try {
    await ensureDatabaseSchemaSynced();
    await prisma.$executeRaw`
      UPDATE salary_slips
      SET whatsappSentAt = NOW(),
          whatsappSentTo = ${mobile || null},
          whatsappSendCount = COALESCE(whatsappSendCount, 0) + 1
      WHERE payrollId = ${payrollId}
    `;

    try {
      const { auth } = await import('@/lib/auth');
      const { createAuditLog, formatUserIdentity } = await import('@/lib/audit-logger');
      const session = await auth();

      let meta = preloadedMeta;
      let targetMobile = mobile;
      if (!meta) {
        const payroll = await prisma.monthlyPayroll.findUnique({
          where: { id: payrollId },
          include: { employee: true },
        });
        if (payroll) {
          meta = {
            employeeName: payroll.employee.name,
            employeeId: payroll.employee.employeeId,
            month: payroll.month,
            year: payroll.year,
          };
          targetMobile = targetMobile || payroll.employee.mobile || undefined;
        }
      }

      if (meta) {
        await createAuditLog({
          userId: session?.user?.id || 'system',
          userName: formatUserIdentity(session?.user),
          action: 'WHATSAPP_SENT',
          entity: 'SalarySlip',
          entityId: payrollId,
          newValue: {
            employee: meta.employeeName,
            employeeId: meta.employeeId,
            mobile: targetMobile,
            month: meta.month,
            year: meta.year,
          },
          reason: `Salary slip dispatched via WhatsApp to ${meta.employeeName} (${targetMobile}) for ${meta.month}/${meta.year}`,
        });
      }
    } catch (auditErr) {
      console.warn('Audit log error on WhatsApp sent:', auditErr);
    }

    try {
      revalidatePath('/dashboard/salary-slips');
    } catch (_) {}

    return { success: true };
  } catch (err: any) {
    console.warn('Could not record WhatsApp sent status:', err);
    return { success: false, error: err?.message };
  }
}

/**
 * Record that a salary slip was sent/shared via WhatsApp
 */
export async function recordSalarySlipWhatsAppSent(payrollId: string, mobile?: string) {
  const check = await requireWhatsAppSlipAccess();
  if (!check.ok) {
    return { success: false, error: check.message };
  }
  return recordSalarySlipWhatsAppSentInternal(payrollId, mobile);
}
