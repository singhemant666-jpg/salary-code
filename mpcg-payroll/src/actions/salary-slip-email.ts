'use server';

import { prisma } from '@/lib/prisma';
import { renderToBuffer } from '@react-pdf/renderer';
import { SalarySlipDocument } from '@/lib/salary-slip-template';
import { formatDateDDMMYYYY } from '@/lib/currency-utils';
import { getSalarySlipLayoutConfig, SalarySlipLayoutConfig } from '@/actions/salary-slip-config';
import { getCustomDeductionAmount, isProfessionalTax } from '@/lib/pt-calculator';
import { isDefaultTdsDesignation, isDoctorProfession } from '@/lib/salary-calculator';
import {
  sendSalarySlipEmail,
  getSMTPSettings,
  createEmailTransporter,
  resetEmailTransporter,
  SMTPSettings,
} from '@/lib/email';
import { getSalaryStructureForPayrollPeriod } from '@/actions/payroll';
import { ensureDatabaseSchemaSynced } from '@/lib/db-auto-migrate';
import { getLetterheadDataUri, getLetterheadVersionTag } from '@/lib/letterhead';
import { enqueuePdfRender } from '@/lib/pdf-queue';
import { isS3Configured, getSalarySlipBufferFromS3, uploadSalarySlipToS3 } from '@/lib/s3';
import { logSystemError } from '@/lib/error-logger';
import {
  buildSalarySlipFileName,
  buildSalarySlipStorageKey,
  computeSalarySlipVersionHash,
  extractS3KeyFromLocation,
} from '@/lib/salary-slip-version';
import { revalidatePath } from 'next/cache';
import { invalidatePayrollSettingCache } from '@/lib/settings-cache';
import { auth } from '@/lib/auth';
import { hasPermission } from '@/lib/permissions';
import { isMaskedOrBlank } from '@/lib/secret-utils';
import type nodemailer from 'nodemailer';
import fs from 'fs/promises';
import path from 'path';

const BULK_EMAIL_CONCURRENCY = 3;

function getMonthName(month: number): string {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months[month - 1] || 'Month';
}

type StructureLite = {
  initialSalary: any;
  isActive: boolean;
  effectiveDate: Date;
  createdAt: Date;
};

/**
 * Resolve initialSalary using the exact same precedence as getSalaryStructureForPayrollPeriod,
 * allowing bulk sends to load all structures in a single query.
 */
function resolveInitialSalaryFromStructures(
  structures: StructureLite[],
  month: number,
  year: number
): number | undefined {
  if (!structures || structures.length === 0) return undefined;

  const periodEnd = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)).getTime();

  const activeEligible = structures
    .filter((s) => s.isActive && s.effectiveDate.getTime() <= periodEnd)
    .sort((a, b) => (b.effectiveDate.getTime() - a.effectiveDate.getTime()) || (b.createdAt.getTime() - a.createdAt.getTime()));

  let chosen = activeEligible[0];

  if (!chosen) {
    const anyEligible = structures
      .filter((s) => s.effectiveDate.getTime() <= periodEnd)
      .sort((a, b) =>
        (b.effectiveDate.getTime() - a.effectiveDate.getTime()) ||
        (Number(b.isActive) - Number(a.isActive)) ||
        (b.createdAt.getTime() - a.createdAt.getTime())
      );
    chosen = anyEligible[0];
  }

  if (!chosen) {
    const earliest = [...structures].sort((a, b) =>
      (a.effectiveDate.getTime() - b.effectiveDate.getTime()) ||
      (Number(b.isActive) - Number(a.isActive))
    );
    chosen = earliest[0];
  }

  if (chosen?.initialSalary && Number(chosen.initialSalary) > 0) {
    return Number(chosen.initialSalary);
  }

  const latestWithInitial = [...structures]
    .filter((s) => s.initialSalary !== null && Number(s.initialSalary) > 0)
    .sort((a, b) => b.effectiveDate.getTime() - a.effectiveDate.getTime())[0];

  return latestWithInitial?.initialSalary ? Number(latestWithInitial.initialSalary) : undefined;
}

interface SlipRenderContext {
  payroll?: any;
  savedConfig?: SalarySlipLayoutConfig;
  letterheadTag?: string;
  initialSalaryVal?: number;
  hasPreloadedInitialSalary?: boolean;
}

/**
 * Persist a newly rendered PDF to private S3 (when configured) or local disk,
 * and upsert the salary_slips row so subsequent sends/downloads/WhatsApp fetches hit cache.
 */
async function persistRenderedSalarySlip(params: {
  payroll: any;
  pdfBuffer: Buffer;
  fileName: string;
  s3Key: string;
  localFilePath: string;
  operatorName: string;
}): Promise<string | null> {
  const { payroll, pdfBuffer, fileName, s3Key, localFilePath, operatorName } = params;
  let savedLocation: string | null = null;

  if (isS3Configured()) {
    const s3Res = await uploadSalarySlipToS3(s3Key, pdfBuffer);
    if (s3Res.success) {
      savedLocation = s3Res.key;
    } else {
      logSystemError('salary-slip-storage', s3Res.error || 'Failed to upload salary slip PDF to AWS S3', {
        payrollId: payroll.id,
        s3Key,
        mode: 's3',
      });
    }
  } else {
    try {
      await fs.mkdir(path.dirname(localFilePath), { recursive: true });
      await fs.writeFile(localFilePath, pdfBuffer);
      savedLocation = localFilePath;
    } catch (diskErr: any) {
      logSystemError('salary-slip-storage', diskErr, {
        payrollId: payroll.id,
        localFilePath,
        mode: 'disk',
      });
    }
  }

  if (!savedLocation) return null;

  try {
    await prisma.salarySlip.upsert({
      where: { payrollId: payroll.id },
      update: {
        filePath: savedLocation,
        fileName,
        generatedAt: new Date(),
        generatedBy: operatorName,
      },
      create: {
        payrollId: payroll.id,
        employeeId: payroll.employeeId,
        month: payroll.month,
        year: payroll.year,
        filePath: savedLocation,
        fileName,
        generatedBy: operatorName,
      },
    });

    if (payroll.status === 'FINALIZED') {
      await prisma.monthlyPayroll.update({
        where: { id: payroll.id },
        data: { status: 'SALARY_SLIP_GENERATED' },
      });
    }
  } catch (dbErr) {
    logSystemError('salary-slip-db', dbErr, { payrollId: payroll.id, savedLocation });
  }

  return savedLocation;
}

/**
 * Generate or reuse cached PDF buffer for a specific monthly payroll record
 */
async function generateSalarySlipBuffer(payroll: any, context: SlipRenderContext = {}) {
  const savedConfig = context.savedConfig ?? await getSalarySlipLayoutConfig();
  const monthName = getMonthName(payroll.month);
  const rawEmpId = (payroll.employee.employeeId || '').trim();
  const cleanEmpId = rawEmpId.startsWith('MPC-') ? rawEmpId : `MPC-${rawEmpId}`;
  const fileName = buildSalarySlipFileName(
    payroll.employee.employeeId,
    payroll.employee.name,
    monthName,
    payroll.year
  );

  let initialSalaryVal = context.initialSalaryVal;
  if (!context.hasPreloadedInitialSalary) {
    const activeSalary = await getSalaryStructureForPayrollPeriod(payroll.employeeId, payroll.month, payroll.year);
    initialSalaryVal = (activeSalary?.initialSalary && Number(activeSalary.initialSalary) > 0)
      ? Number(activeSalary.initialSalary)
      : undefined;

    if (!initialSalaryVal) {
      const anyWithInitial = await prisma.employeeSalaryStructure.findFirst({
        where: { employeeId: payroll.employeeId, initialSalary: { not: null, gt: 0 } },
        orderBy: { effectiveDate: 'desc' },
        select: { initialSalary: true },
      });
      if (anyWithInitial?.initialSalary && Number(anyWithInitial.initialSalary) > 0) {
        initialSalaryVal = Number(anyWithInitial.initialSalary);
      }
    }
  }

  let tdsDeductionVal = Number((payroll as any).tdsDeduction || 0);

  if (
    tdsDeductionVal === 0 &&
    !(payroll as any).isTdsCustomized &&
    (Boolean((payroll.employee as any).tdsEnabled) || isDefaultTdsDesignation(payroll.employee.designation))
  ) {
    const deductionsBeforeTds =
      Number(payroll.lopDeduction) +
      Number((payroll as any).shortHoursDeduction || 0) +
      Number((payroll as any).holdSalaryDeduction || 0) +
      Number(payroll.advanceDeduction) +
      Number(payroll.loanDeduction) +
      Number(payroll.otherDeduction) +
      Number(payroll.pfDeduction) +
      Number((payroll as any).ptDeduction || 0);
    const netBeforeTds = Math.max(0, Number(payroll.grossSalary) - deductionsBeforeTds);
    if ((payroll.employee as any).tdsMode === 'FIXED') {
      tdsDeductionVal = Math.max(0, Math.round(Number((payroll.employee as any).tdsAmount || 0)));
    } else {
      const pct = Number((payroll.employee as any).tdsPercentage ?? 10);
      tdsDeductionVal = Math.round(netBeforeTds * (pct / 100));
    }
  }

  // On the salary slip, Total Deduction and Net Salary are displayed without TDS deduction.
  // TDS is displayed separately below Net Salary Payable.
  const rawTotal = Number(payroll.totalDeduction);
  const savedTds = Number((payroll as any).tdsDeduction || 0);
  const totalDeductionVal = Math.max(0, Math.round((rawTotal - savedTds) * 100) / 100);
  const netSalaryVal = Math.max(0, Math.round(Number(payroll.grossSalary) - totalDeductionVal));

  const perDayRate = (Number(payroll.basicSalary || payroll.grossSalary || 0)) / 30;
  const suddenPenalty = Number((payroll as any).suddenLeavePenaltyDeduction || 0);
  const latePenalty = Number((payroll as any).latePenaltyDeduction || 0);
  const combinedLop = Math.max(0, Math.round((Number(payroll.lopDeduction || 0) - suddenPenalty - latePenalty) * 100) / 100);
  const actualLopDays = perDayRate > 0 && combinedLop > 0 ? Math.round((combinedLop / perDayRate) * 10) / 10 : 0;

  const customEarnings = (savedConfig.customEarnings || [])
    .filter((e) => e.enabled && Number(e.defaultValue || 0) > 0)
    .map((e) => ({ name: e.name, amount: Number(e.defaultValue || 0) }));

  const customDeductions = (savedConfig.customDeductions || [])
    .map((d) => {
      let amount = 0;
      if (isProfessionalTax(d.name)) {
        const isDoctor = isDoctorProfession(payroll.employee.designation);
        const isPtWaived = Boolean((payroll as any).waivePtDeduction);
        const isPtApplicable = (payroll.employee as any).ptApplicable !== false;
        if (!isPtApplicable || isPtWaived || (isDoctor && tdsDeductionVal > 0)) {
          amount = 0;
        } else if ((payroll as any).ptDeduction !== undefined && (payroll as any).ptDeduction !== null) {
          amount = Number((payroll as any).ptDeduction);
        } else {
          amount = getCustomDeductionAmount(
            d,
            payroll.employee.gender,
            Number(payroll.basicSalary) + Number(payroll.hra) + Number(payroll.conveyance) + Number(payroll.otherAllowance),
            payroll.month,
            {
              designation: payroll.employee.designation,
              isTdsDeducted: tdsDeductionVal > 0,
              isPtWaived,
              ptApplicable: isPtApplicable,
            }
          );
        }
      } else {
        amount = getCustomDeductionAmount(
          d,
          payroll.employee.gender,
          Number(payroll.basicSalary) + Number(payroll.hra) + Number(payroll.conveyance) + Number(payroll.otherAllowance),
          payroll.month
        );
      }
      return { name: d.name, amount };
    })
    .filter((d) => d.amount > 0);

  const unusedLeaveAmount = Number((payroll as any).paidLeaveAdjustment || 0) > 0
    ? Math.round(Number((payroll as any).paidLeaveAdjustment) * (Number(payroll.basicSalary || 0) / 30) * 100) / 100
    : 0;
  const joiningDateStr = formatDateDDMMYYYY(payroll.employee.joiningDate);
  const exitDateStr = (payroll.employee as any).exitDate
    ? formatDateDDMMYYYY((payroll.employee as any).exitDate)
    : undefined;

  const letterheadTag = context.letterheadTag ?? await getLetterheadVersionTag(savedConfig.showHeaderLogo);
  const versionHash = computeSalarySlipVersionHash({
    templateVersion: 2,
    payrollId: payroll.id,
    employeeName: payroll.employee.name,
    employeeId: payroll.employee.employeeId,
    panNumber: payroll.employee.panNumber || '',
    joiningDate: joiningDateStr,
    exitDate: exitDateStr || '',
    initialSalary: initialSalaryVal || 0,
    bankName: payroll.employee.bankName || '',
    accountNumber: payroll.employee.accountNumber || '',
    ifscCode: payroll.employee.ifscCode || '',
    designation: payroll.employee.designation || '',
    department: payroll.employee.department || '',
    month: payroll.month,
    year: payroll.year,
    paidDays: Number(payroll.presentDays),
    lopDays: actualLopDays,
    leaveDays: Number(payroll.paidLeaveDays),
    basicSalary: Number(payroll.basicSalary),
    hra: Number(payroll.hra),
    conveyance: Number(payroll.conveyance),
    otherAllowance: Number(payroll.otherAllowance),
    incentive: Number(payroll.incentiveAmount),
    overtime: Number(payroll.overtimeAmount),
    bonus: Number(payroll.bonusAmount),
    bonusReason: (payroll as any).bonusReason || '',
    additionalEarningAmount: Number((payroll as any).additionalEarningAmount || (payroll as any).bonusAmount || 0),
    additionalEarningName: (payroll as any).additionalEarningName || (payroll as any).bonusReason || '',
    unusedLeaveAmount,
    grossSalary: Number(payroll.grossSalary),
    lopDeduction: Number(payroll.lopDeduction),
    latePenaltyDeduction: latePenalty,
    suddenLeavePenaltyDeduction: suddenPenalty,
    suddenLeavePenaltyDays: Number((payroll as any).suddenLeavePenaltyDays || 0),
    shortHoursDeduction: Number((payroll as any).shortHoursDeduction || 0),
    shortWorkingHours: Number((payroll as any).shortWorkingHours || 0),
    holdSalaryDeduction: Number((payroll as any).holdSalaryDeduction || 0),
    holdSalaryReleaseAmount: Number((payroll as any).holdSalaryReleaseAmount || 0),
    advanceDeduction: Number(payroll.advanceDeduction),
    loanDeduction: Number(payroll.loanDeduction),
    otherDeduction: Number(payroll.otherDeduction),
    otherDeductionNote: payroll.otherDeductionNote || '',
    pfDeduction: Number(payroll.pfDeduction),
    tdsDeduction: tdsDeductionVal,
    totalDeduction: totalDeductionVal,
    netSalary: netSalaryVal,
    companyName: savedConfig.companyName,
    slipTitle: savedConfig.slipTitle,
    noteText: savedConfig.noteText,
    showHeaderLogo: savedConfig.showHeaderLogo,
    letterheadTag,
    showSignatures: savedConfig.showSignatures,
    showHra: savedConfig.showHra ?? true,
    showConveyance: savedConfig.showConveyance ?? true,
    showIncentive: savedConfig.showIncentive,
    showOvertime: savedConfig.showOvertime,
    sig1Label: savedConfig.sig1Label,
    sig2Label: savedConfig.sig2Label,
    sig3Label: savedConfig.sig3Label,
    sig4Label: savedConfig.sig4Label,
    customEarnings,
    customDeductions,
  });

  const s3Key = buildSalarySlipStorageKey(payroll.year, monthName, fileName, versionHash);
  const uploadsRoot = path.resolve(process.cwd(), 'salary-slips');
  const localFilePath = path.resolve(uploadsRoot, String(payroll.year), monthName, path.basename(s3Key));
  const versionSuffix = `_v${versionHash}.pdf`;
  let pdfBuffer: Buffer | null = null;
  let fromCache = false;

  if (payroll.salarySlip?.filePath?.endsWith(versionSuffix)) {
    if (isS3Configured()) {
      const storedKey = extractS3KeyFromLocation(payroll.salarySlip.filePath) || s3Key;
      pdfBuffer = await getSalarySlipBufferFromS3(storedKey);
      if (pdfBuffer && pdfBuffer.length > 0) fromCache = true;
    } else if (localFilePath.startsWith(uploadsRoot)) {
      try {
        pdfBuffer = await fs.readFile(localFilePath);
        if (pdfBuffer && pdfBuffer.length > 0) fromCache = true;
      } catch {}
    }
  }

  if (!pdfBuffer) {
    pdfBuffer = await enqueuePdfRender(`slip:${payroll.id}:${versionHash}`, async () => {
      const headerImageBase64 = await getLetterheadDataUri(savedConfig.showHeaderLogo);
      return renderToBuffer(
        SalarySlipDocument({
          employeeName: payroll.employee.name,
          employeeId: payroll.employee.employeeId,
          panNumber: payroll.employee.panNumber || '—',
          joiningDate: joiningDateStr,
          exitDate: exitDateStr,
          initialSalary: initialSalaryVal,
          bankName: payroll.employee.bankName || '—',
          accountNumber: payroll.employee.accountNumber || '—',
          ifscCode: payroll.employee.ifscCode || '—',
          designation: payroll.employee.designation || '',
          department: payroll.employee.department || '',
          month: payroll.month,
          year: payroll.year,
          payDate: formatDateDDMMYYYY(new Date()),
          paidDays: Number(payroll.presentDays),
          lopDays: actualLopDays,
          leaveDays: Number(payroll.paidLeaveDays),
          basicSalary: Number(payroll.basicSalary),
          hra: Number(payroll.hra),
          conveyance: Number(payroll.conveyance),
          otherAllowance: Number(payroll.otherAllowance),
          incentive: Number(payroll.incentiveAmount),
          overtime: Number(payroll.overtimeAmount),
          bonus: Number(payroll.bonusAmount),
          bonusReason: (payroll as any).bonusReason || undefined,
          additionalEarningAmount: Number((payroll as any).additionalEarningAmount || (payroll as any).bonusAmount || 0),
          additionalEarningName: (payroll as any).additionalEarningName || (payroll as any).bonusReason || undefined,
          unusedLeaveAmount,
          grossSalary: Number(payroll.grossSalary),
          lopDeduction: Number(payroll.lopDeduction),
          latePenaltyDeduction: latePenalty,
          suddenLeavePenaltyDeduction: suddenPenalty,
          suddenLeavePenaltyDays: Number((payroll as any).suddenLeavePenaltyDays || 0),
          shortHoursDeduction: Number((payroll as any).shortHoursDeduction || 0),
          shortWorkingHours: Number((payroll as any).shortWorkingHours || 0),
          holdSalaryDeduction: Number((payroll as any).holdSalaryDeduction || 0),
          holdSalaryReleaseAmount: Number((payroll as any).holdSalaryReleaseAmount || 0),
          advanceDeduction: Number(payroll.advanceDeduction),
          loanDeduction: Number(payroll.loanDeduction),
          otherDeduction: Number(payroll.otherDeduction),
          otherDeductionNote: payroll.otherDeductionNote || undefined,
          pfDeduction: Number(payroll.pfDeduction),
          tdsDeduction: tdsDeductionVal,
          totalDeduction: totalDeductionVal,
          netSalary: netSalaryVal,
          headerImageBase64,
          companyName: savedConfig.companyName,
          slipTitle: savedConfig.slipTitle,
          noteText: savedConfig.noteText,
          showHeaderLogo: savedConfig.showHeaderLogo,
          showSignatures: savedConfig.showSignatures,
          showHra: savedConfig.showHra,
          showConveyance: savedConfig.showConveyance,
          showIncentive: savedConfig.showIncentive,
          showOvertime: savedConfig.showOvertime,
          sig1Label: savedConfig.sig1Label,
          sig2Label: savedConfig.sig2Label,
          sig3Label: savedConfig.sig3Label,
          sig4Label: savedConfig.sig4Label,
          customEarnings,
          customDeductions,
        })
      );
    });
  }

  return {
    payroll,
    pdfBuffer: Buffer.from(pdfBuffer),
    fileName,
    monthName,
    cleanEmpId,
    actualLopDays,
    s3Key,
    localFilePath,
    fromCache,
  };
}

interface InternalEmailOptions extends SlipRenderContext {
  smtpSettings?: SMTPSettings;
  transporter?: nodemailer.Transporter;
  session?: any;
  hasPreloadedSession?: boolean;
  skipSchemaSync?: boolean;
  skipRevalidate?: boolean;
}

async function sendSingleSalarySlipEmailInternal(
  payrollId: string,
  options: InternalEmailOptions = {}
): Promise<{ success: boolean; message: string; skipped?: boolean }> {
  try {
    const payroll = options.payroll ?? await prisma.monthlyPayroll.findUnique({
      where: { id: payrollId },
      include: {
        salarySlip: true,
        employee: true,
      },
    });

    if (!payroll) {
      return { success: false, message: 'Payroll record not found' };
    }

    // Check email BEFORE hitting S3 or rendering PDF
    if (!payroll.employee.email || payroll.employee.email.trim() === '') {
      return {
        success: false,
        skipped: true,
        message: `Employee "${payroll.employee.name}" does not have an email address configured.`,
      };
    }

    const smtpSettings = options.smtpSettings ?? await getSMTPSettings();
    const transporter = options.transporter ?? await createEmailTransporter(smtpSettings);

    const { pdfBuffer, fileName, monthName, cleanEmpId, actualLopDays, s3Key, localFilePath, fromCache } =
      await generateSalarySlipBuffer(payroll, options);

    const sessionPromise = options.hasPreloadedSession
      ? Promise.resolve(options.session)
      : import('@/lib/auth').then((m) => m.auth()).catch(() => null);

    // Overlap SMTP send with S3/disk persistence on cache miss so caching adds zero latency
    const sendPromise = sendSalarySlipEmail(
      {
        employeeName: payroll.employee.name,
        employeeEmail: payroll.employee.email,
        employeeId: cleanEmpId,
        designation: payroll.employee.designation || undefined,
        department: payroll.employee.department || undefined,
        monthName,
        year: payroll.year,
        paidDays: Number(payroll.presentDays),
        lopDays: actualLopDays,
        grossSalary: Number(payroll.grossSalary),
        totalDeduction: Number(payroll.totalDeduction),
        netSalary: Number(payroll.netSalary),
        pdfBuffer,
        fileName,
      },
      { settings: smtpSettings, transporter }
    );

    const persistPromise = fromCache
      ? Promise.resolve(payroll.salarySlip?.filePath || null)
      : sessionPromise.then((sess) =>
          persistRenderedSalarySlip({
            payroll,
            pdfBuffer,
            fileName,
            s3Key,
            localFilePath,
            operatorName: sess?.user?.name || 'Email Dispatch',
          })
        );

    const [res, , session] = await Promise.all([sendPromise, persistPromise, sessionPromise]);

    if (res.success) {
      try {
        if (!options.skipSchemaSync) {
          await ensureDatabaseSchemaSynced();
        }
        await prisma.$executeRaw`
          UPDATE salary_slips
          SET emailSentAt = NOW(),
              emailSentTo = ${payroll.employee.email},
              emailSendCount = COALESCE(emailSendCount, 0) + 1
          WHERE payrollId = ${payrollId}
        `;
      } catch (dbErr) {
        console.warn('Could not update salary_slips email delivery record:', dbErr);
      }

      try {
        const { createAuditLog, formatUserIdentity } = await import('@/lib/audit-logger');
        await createAuditLog({
          userId: session?.user?.id || 'system',
          userName: formatUserIdentity(session?.user),
          action: 'EMAIL_SENT',
          entity: 'SalarySlip',
          entityId: payrollId,
          newValue: {
            employee: payroll.employee.name,
            employeeId: payroll.employee.employeeId,
            email: payroll.employee.email,
            month: payroll.month,
            year: payroll.year,
            fileName,
          },
          reason: `Salary slip emailed successfully to ${payroll.employee.name} (${payroll.employee.email}) for ${monthName} ${payroll.year}`,
        });
      } catch (auditErr) {
        console.warn('Audit log error on email sent:', auditErr);
      }

      if (!options.skipRevalidate) {
        try {
          revalidatePath('/dashboard/salary-slips');
        } catch (_) {}
      }
    }

    return res;
  } catch (error: any) {
    console.error('Send single salary slip error:', error);
    return { success: false, message: error.message || 'Failed to email salary slip' };
  }
}

async function requireSlipDispatchAccess() {
  const session = await auth();
  if (!session?.user) return { ok: false as const, message: 'Unauthorized', session: null };
  if (
    session.user.role !== 'SUPER_ADMIN' &&
    !hasPermission(session.user, 'salary_slips.view') &&
    !hasPermission(session.user, 'payroll.view')
  ) {
    return { ok: false as const, message: 'Permission denied: Salary slip access required.', session };
  }
  return { ok: true as const, session };
}

async function requireNotificationSettingsAccess() {
  const session = await auth();
  if (!session?.user) return { ok: false as const, message: 'Unauthorized' };
  if (session.user.role !== 'SUPER_ADMIN' && !hasPermission(session.user, 'settings.notifications')) {
    return { ok: false as const, message: 'Permission denied: Notification settings access required.' };
  }
  return { ok: true as const };
}

/**
 * Send Salary Slip email to a single employee by payroll ID
 */
export async function sendSingleSalarySlipEmail(payrollId: string) {
  const check = await requireSlipDispatchAccess();
  if (!check.ok) {
    return { success: false, message: check.message };
  }
  return sendSingleSalarySlipEmailInternal(payrollId, {
    session: check.session,
    hasPreloadedSession: true,
  });
}

/**
 * Bulk email salary slips to selected or all payroll IDs
 * - Preloads SMTP transporter (pooled), layout config, letterhead tag, session, payrolls, and salary structures once
 * - Processes up to 3 emails concurrently while PDF rendering remains strictly single-concurrency via pdf-queue
 */
export async function sendBulkSalarySlipEmails(payrollIds: string[]) {
  const check = await requireSlipDispatchAccess();
  if (!check.ok) {
    return { success: false, sentCount: 0, sentIds: [] as string[], failCount: 0, skippedCount: 0, message: check.message, errors: [check.message] };
  }

  const uniqueIds = Array.from(new Set((payrollIds || []).filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { success: false, sentCount: 0, sentIds: [] as string[], failCount: 0, skippedCount: 0, message: 'No salary slips selected for emailing.', errors: [] as string[] };
  }

  // Validate SMTP credentials upfront before touching payrolls or rendering PDFs
  const smtpSettings = await getSMTPSettings();
  let transporter: nodemailer.Transporter;
  try {
    transporter = await createEmailTransporter(smtpSettings);
  } catch (err: any) {
    return {
      success: false,
      sentCount: 0,
      sentIds: [] as string[],
      failCount: uniqueIds.length,
      skippedCount: 0,
      message: err?.message || 'SMTP credentials are not configured.',
      errors: [err?.message || 'SMTP credentials are not configured.'],
    };
  }

  // Batch-load shared config, auth session, schema sync, and all payroll records in parallel
  const [savedConfig, session, payrolls] = await Promise.all([
    getSalarySlipLayoutConfig(),
    import('@/lib/auth').then((m) => m.auth()).catch(() => null),
    prisma.monthlyPayroll.findMany({
      where: { id: { in: uniqueIds } },
      include: {
        salarySlip: true,
        employee: true,
      },
    }),
    ensureDatabaseSchemaSynced(),
  ]);

  const payrollMap = new Map(payrolls.map((p) => [p.id, p]));
  const employeeIds = Array.from(new Set(payrolls.map((p) => p.employeeId)));

  const [letterheadTag, allStructures] = await Promise.all([
    getLetterheadVersionTag(savedConfig.showHeaderLogo),
    employeeIds.length > 0
      ? prisma.employeeSalaryStructure.findMany({
          where: { employeeId: { in: employeeIds } },
          select: {
            employeeId: true,
            initialSalary: true,
            isActive: true,
            effectiveDate: true,
            createdAt: true,
          },
        })
      : Promise.resolve([]),
  ]);

  const structuresByEmployee = new Map<string, StructureLite[]>();
  for (const s of allStructures) {
    const list = structuresByEmployee.get(s.employeeId);
    if (list) {
      list.push(s);
    } else {
      structuresByEmployee.set(s.employeeId, [s]);
    }
  }

  let sentCount = 0;
  let failCount = 0;
  let skippedCount = 0;
  const sentIds: string[] = [];
  const errors: string[] = [];
  let cursor = 0;

  const workerCount = Math.min(BULK_EMAIL_CONCURRENCY, uniqueIds.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= uniqueIds.length) return;
      const id = uniqueIds[idx];

      try {
        const payroll = payrollMap.get(id);
        if (!payroll) {
          failCount++;
          errors.push(`Payroll record not found: ${id}`);
          continue;
        }

        const initialSalaryVal = resolveInitialSalaryFromStructures(
          structuresByEmployee.get(payroll.employeeId) || [],
          payroll.month,
          payroll.year
        );

        const res = await sendSingleSalarySlipEmailInternal(id, {
          payroll,
          savedConfig,
          letterheadTag,
          initialSalaryVal,
          hasPreloadedInitialSalary: true,
          smtpSettings,
          transporter,
          session,
          hasPreloadedSession: true,
          skipSchemaSync: true,
          skipRevalidate: true,
        });

        if (res.success) {
          sentCount++;
          sentIds.push(id);
        } else if (res.skipped) {
          skippedCount++;
          errors.push(res.message);
        } else {
          failCount++;
          errors.push(res.message);
        }
      } catch (err: any) {
        failCount++;
        errors.push(err.message || 'Unknown error');
      }
    }
  });

  await Promise.all(workers);

  try {
    revalidatePath('/dashboard/salary-slips');
  } catch (_) {}

  const summaryParts = [`${sentCount} sent successfully`];
  if (skippedCount > 0) summaryParts.push(`${skippedCount} skipped (no email)`);
  summaryParts.push(`${failCount} failed`);

  return {
    success: sentCount > 0,
    sentCount,
    sentIds,
    failCount,
    skippedCount,
    message: `Batch email completed: ${summaryParts.join(', ')}.`,
    errors,
  };
}

/**
 * SMTP Configuration actions
 */
export async function fetchSMTPSettings(): Promise<SMTPSettings & { hasPass?: boolean }> {
  const check = await requireNotificationSettingsAccess();
  if (!check.ok) {
    throw new Error(check.message);
  }
  const settings = await getSMTPSettings();
  return {
    ...settings,
    pass: '',
    hasPass: Boolean(settings.pass && settings.pass.trim() !== ''),
  };
}

export async function saveSMTPSettings(config: SMTPSettings) {
  const check = await requireNotificationSettingsAccess();
  if (!check.ok) {
    return { success: false, message: check.message };
  }

  try {
    // Preserve existing stored DB password when left blank or masked
    let nextPass = (config.pass || '').trim();
    if (isMaskedOrBlank(nextPass)) {
      const existing = await prisma.payrollSetting.findUnique({
        where: { key: 'smtp_email_config' },
        select: { value: true },
      });
      if (existing?.value) {
        try {
          const parsed = JSON.parse(existing.value);
          nextPass = String(parsed.pass || '');
        } catch {
          nextPass = '';
        }
      } else {
        nextPass = '';
      }
    }

    const sanitizedConfig: SMTPSettings = { ...config, pass: nextPass };

    await prisma.payrollSetting.upsert({
      where: { key: 'smtp_email_config' },
      update: {
        value: JSON.stringify(sanitizedConfig),
        category: 'email',
      },
      create: {
        key: 'smtp_email_config',
        value: JSON.stringify(sanitizedConfig),
        category: 'email',
        description: 'SMTP Server Settings for Automated Email Notifications',
      },
    });

    invalidatePayrollSettingCache('smtp_email_config');
    resetEmailTransporter();
    revalidatePath('/dashboard/settings/email');
    return { success: true, message: 'SMTP email settings saved successfully!' };
  } catch (error: any) {
    console.error('Failed to save SMTP settings:', error);
    return { success: false, message: 'Failed to save SMTP settings' };
  }
}

export async function testSMTPConnection(targetEmail: string) {
  const check = await requireNotificationSettingsAccess();
  if (!check.ok) {
    return { success: false, message: check.message };
  }
  if (!targetEmail) return { success: false, message: 'Please enter a recipient email for testing' };

  try {
    const settings = await getSMTPSettings();
    const transporter = await createEmailTransporter(settings);
    const senderEmail = settings.user.toLowerCase().endsWith('@gmail.com')
      ? settings.user
      : (settings.fromEmail || settings.user);

    await transporter.sendMail({
      from: `"${settings.fromName}" <${senderEmail}>`,
      to: targetEmail,
      subject: 'Test Email — MPCG Payroll System',
      html: `
        <div style="font-family: Arial, sans-serif; padding: 20px;">
          <h2 style="color: #123B6D;">MY PAIN CLINIC GLOBAL</h2>
          <p style="color: #22c55e; font-weight: bold;">✅ SMTP Connection Successful!</p>
          <p>This is a test email sent from your MPCG Payroll Management System.</p>
        </div>
      `,
    });

    return { success: true, message: `Test email sent successfully to ${targetEmail}!` };
  } catch (error: any) {
    console.error('SMTP test error:', error);
    return { success: false, message: error.message || 'Failed to connect to SMTP server' };
  }
}
