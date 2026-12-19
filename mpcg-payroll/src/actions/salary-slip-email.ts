'use server';

import { prisma } from '@/lib/prisma';
import { renderToBuffer } from '@react-pdf/renderer';
import { SalarySlipDocument } from '@/lib/salary-slip-template';
import { formatDateDDMMYYYY } from '@/lib/currency-utils';
import { getSalarySlipLayoutConfig } from '@/actions/salary-slip-config';
import { getCustomDeductionAmount, isProfessionalTax } from '@/lib/pt-calculator';
import { isDefaultTdsDesignation, isDoctorProfession } from '@/lib/salary-calculator';
import { sendSalarySlipEmail, getSMTPSettings, SMTPSettings } from '@/lib/email';
import { getSalaryStructureForPayrollPeriod } from '@/actions/payroll';
import { ensureDatabaseSchemaSynced } from '@/lib/db-auto-migrate';
import { getLetterheadDataUri, getLetterheadVersionTag } from '@/lib/letterhead';
import { enqueuePdfRender } from '@/lib/pdf-queue';
import { isS3Configured, getSalarySlipBufferFromS3 } from '@/lib/s3';
import {
  buildSalarySlipFileName,
  buildSalarySlipStorageKey,
  computeSalarySlipVersionHash,
  extractS3KeyFromLocation,
} from '@/lib/salary-slip-version';
import { revalidatePath } from 'next/cache';
import fs from 'fs/promises';
import path from 'path';

function getMonthName(month: number): string {
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  return months[month - 1] || 'Month';
}

/**
 * Generate PDF buffer for a specific monthly payroll record
 */
async function generateSalarySlipBuffer(payrollId: string) {
  const payroll = await prisma.monthlyPayroll.findUnique({
    where: { id: payrollId },
    include: {
      salarySlip: true,
      employee: {
        include: {
          salaryStructures: {
            where: { isActive: true },
            take: 1,
          },
        },
      },
    },
  });

  if (!payroll) throw new Error('Payroll record not found');

  const savedConfig = await getSalarySlipLayoutConfig();
  const monthName = getMonthName(payroll.month);
  const rawEmpId = (payroll.employee.employeeId || '').trim();
  const cleanEmpId = rawEmpId.startsWith('MPC-') ? rawEmpId : `MPC-${rawEmpId}`;
  const fileName = buildSalarySlipFileName(
    payroll.employee.employeeId,
    payroll.employee.name,
    monthName,
    payroll.year
  );

  const activeSalary = await getSalaryStructureForPayrollPeriod(payroll.employeeId, payroll.month, payroll.year);
  let initialSalaryVal = (activeSalary?.initialSalary && Number(activeSalary.initialSalary) > 0)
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

  const letterheadTag = await getLetterheadVersionTag(savedConfig.showHeaderLogo);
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
  const versionSuffix = `_v${versionHash}.pdf`;
  let pdfBuffer: Buffer | null = null;

  if (payroll.salarySlip?.filePath?.endsWith(versionSuffix)) {
    if (isS3Configured()) {
      const storedKey = extractS3KeyFromLocation(payroll.salarySlip.filePath) || s3Key;
      pdfBuffer = await getSalarySlipBufferFromS3(storedKey);
    } else {
      const uploadsRoot = path.resolve(process.cwd(), 'salary-slips');
      const localPath = path.resolve(uploadsRoot, String(payroll.year), monthName, path.basename(s3Key));
      if (localPath.startsWith(uploadsRoot)) {
        try {
          pdfBuffer = await fs.readFile(localPath);
        } catch {}
      }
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
    pdfBuffer,
    fileName,
    monthName,
    cleanEmpId,
    actualLopDays,
  };
}

/**
 * Send Salary Slip email to a single employee by payroll ID
 */
export async function sendSingleSalarySlipEmail(payrollId: string) {
  try {
    const { payroll, pdfBuffer, fileName, monthName, cleanEmpId, actualLopDays } = await generateSalarySlipBuffer(payrollId);

    if (!payroll.employee.email || payroll.employee.email.trim() === '') {
      return {
        success: false,
        message: `Employee "${payroll.employee.name}" does not have an email address configured.`,
      };
    }

    const res = await sendSalarySlipEmail({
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
      pdfBuffer: Buffer.from(pdfBuffer),
      fileName,
    });

    if (res.success) {
      try {
        await ensureDatabaseSchemaSynced();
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
        const { auth } = await import('@/lib/auth');
        const { createAuditLog, formatUserIdentity } = await import('@/lib/audit-logger');
        const session = await auth();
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

      try {
        revalidatePath('/dashboard/salary-slips');
      } catch (_) {}
    }

    return res;
  } catch (error: any) {
    console.error('Send single salary slip error:', error);
    return { success: false, message: error.message || 'Failed to email salary slip' };
  }
}

/**
 * Bulk email salary slips to selected or all payroll IDs
 */
export async function sendBulkSalarySlipEmails(payrollIds: string[]) {
  if (!payrollIds || payrollIds.length === 0) {
    return { success: false, message: 'No salary slips selected for emailing.' };
  }

  let sentCount = 0;
  let failCount = 0;
  let skippedCount = 0;
  const errors: string[] = [];

  for (const id of payrollIds) {
    try {
      const res = await sendSingleSalarySlipEmail(id);
      if (res.success) {
        sentCount++;
      } else {
        failCount++;
        errors.push(res.message);
      }
    } catch (err: any) {
      failCount++;
      errors.push(err.message || 'Unknown error');
    }
  }

  revalidatePath('/dashboard/salary-slips');
  return {
    success: sentCount > 0,
    sentCount,
    failCount,
    skippedCount,
    message: `Batch email completed: ${sentCount} sent successfully, ${failCount} failed.`,
    errors,
  };
}

/**
 * SMTP Configuration actions
 */
export async function fetchSMTPSettings(): Promise<SMTPSettings> {
  return getSMTPSettings();
}

export async function saveSMTPSettings(config: SMTPSettings) {
  try {
    await prisma.payrollSetting.upsert({
      where: { key: 'smtp_email_config' },
      update: {
        value: JSON.stringify(config),
        category: 'email',
      },
      create: {
        key: 'smtp_email_config',
        value: JSON.stringify(config),
        category: 'email',
        description: 'SMTP Server Settings for Automated Email Notifications',
      },
    });

    revalidatePath('/dashboard/settings/email');
    return { success: true, message: 'SMTP email settings saved successfully!' };
  } catch (error: any) {
    console.error('Failed to save SMTP settings:', error);
    return { success: false, message: error.message || 'Failed to save SMTP settings' };
  }
}

export async function testSMTPConnection(targetEmail: string) {
  if (!targetEmail) return { success: false, message: 'Please enter a recipient email for testing' };

  try {
    const { createEmailTransporter, getSMTPSettings } = await import('@/lib/email');
    const settings = await getSMTPSettings();
    const transporter = await createEmailTransporter();

    await transporter.sendMail({
      from: `"${settings.fromName}" <${settings.fromEmail || settings.user}>`,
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
