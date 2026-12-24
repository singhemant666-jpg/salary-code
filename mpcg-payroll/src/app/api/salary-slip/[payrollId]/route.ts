import { isS3Configured, uploadSalarySlipToS3, getSalarySlipBufferFromS3 } from '@/lib/s3';
import { getLetterheadDataUri, getLetterheadVersionTag } from '@/lib/letterhead';
import { enqueuePdfRender, PdfQueueFullError } from '@/lib/pdf-queue';
import {
  buildSalarySlipFileName,
  buildSalarySlipStorageKey,
  computeSalarySlipVersionHash,
  extractS3KeyFromLocation,
  sanitizeHeaderMessage,
} from '@/lib/salary-slip-version';
import { logSystemError } from '@/lib/error-logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { renderToBuffer } from '@react-pdf/renderer';
import { SalarySlipDocument } from '@/lib/salary-slip-template';
import { getSalarySlipLayoutConfig } from '@/actions/salary-slip-config';
import { getCustomDeductionAmount, isProfessionalTax } from '@/lib/pt-calculator';
import { getMonthName, formatDateDDMMYYYY } from '@/lib/currency-utils';
import { isDefaultTdsDesignation, isDoctorProfession } from '@/lib/salary-calculator';
import { auth } from '@/lib/auth';
import { sanitizeDownloadFilename } from '@/lib/secret-utils';
import { getSalaryStructureForPayrollPeriod } from '@/actions/payroll';
import { createAuditLog, formatUserIdentity } from '@/lib/audit-logger';
import { verifySalarySlipToken } from '@/lib/salary-slip-token';
import path from 'path';
import fs from 'fs/promises';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ payrollId: string }> }
) {
  let payrollId = '';
  try {
    const resolvedParams = await params;
    payrollId = resolvedParams.payrollId;
    const searchParams = request.nextUrl.searchParams;
    const token = searchParams.get('token');
    const isValidToken = verifySalarySlipToken(payrollId, token);

    let session = null;
    try {
      session = await auth();
    } catch (authErr) {
      console.warn('Auth check warning in salary slip API:', authErr);
    }

    if (!session?.user && !isValidToken) {
      return NextResponse.json(
        { error: 'Unauthorized. Please login or provide a valid access token.' },
        { status: 401 }
      );
    }

    if (session?.user && session.user.role === 'EMPLOYEE' && !isValidToken) {
      return NextResponse.json(
        { error: 'Forbidden. Employees must access their own published salary slip link.' },
        { status: 403 }
      );
    }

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

    if (!payroll) {
      return NextResponse.json({ error: `Payroll record not found for ID: ${payrollId}` }, { status: 404 });
    }

    // Portal employees can only download if the slip has been explicitly published to the portal
    if (!session?.user && !payroll.isPublishedToPortal) {
      return NextResponse.json(
        { error: 'This salary slip has not been published to the Employee Portal yet.' },
        { status: 403 }
      );
    }

    const savedConfig = await getSalarySlipLayoutConfig();

    const showHeaderLogo = searchParams.has('showHeaderLogo')
      ? searchParams.get('showHeaderLogo') === 'true'
      : savedConfig.showHeaderLogo;

    const showSignatures = searchParams.has('showSignatures')
      ? searchParams.get('showSignatures') === 'true'
      : savedConfig.showSignatures;

    const showHra = searchParams.has('showHra')
      ? searchParams.get('showHra') !== 'false'
      : (savedConfig.showHra ?? true);

    const showConveyance = searchParams.has('showConveyance')
      ? searchParams.get('showConveyance') !== 'false'
      : (savedConfig.showConveyance ?? true);

    const showIncentive = searchParams.has('showIncentive')
      ? searchParams.get('showIncentive') === 'true'
      : savedConfig.showIncentive;

    const showOvertime = searchParams.has('showOvertime')
      ? searchParams.get('showOvertime') === 'true'
      : savedConfig.showOvertime;

    let initialSalaryVal: number | undefined;
    try {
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
    } catch (err) {
      console.warn('Could not fetch initial salary:', err);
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

    const monthName = getMonthName(payroll.month);
    const fileName = sanitizeDownloadFilename(buildSalarySlipFileName(
      payroll.employee.employeeId,
      payroll.employee.name,
      monthName,
      payroll.year
    ));

    const letterheadTag = await getLetterheadVersionTag(showHeaderLogo);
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
      showHeaderLogo,
      letterheadTag,
      showSignatures,
      showHra,
      showConveyance,
      showIncentive,
      showOvertime,
      sig1Label: savedConfig.sig1Label,
      sig2Label: savedConfig.sig2Label,
      sig3Label: savedConfig.sig3Label,
      sig4Label: savedConfig.sig4Label,
      customEarnings,
      customDeductions,
    });

    const s3Key = buildSalarySlipStorageKey(payroll.year, monthName, fileName, versionHash);
    const localStorageRoot = path.resolve(process.cwd(), 'salary-slips');
    const localFilePath = path.resolve(localStorageRoot, String(payroll.year), monthName, path.basename(s3Key));
    const versionSuffix = `_v${versionHash}.pdf`;
    const forceRegenerate = searchParams.get('refresh') === '1' && Boolean(session?.user);

    // 1. Reuse private saved PDF copy when the saved record matches this exact content version
    if (!forceRegenerate && payroll.salarySlip?.filePath?.endsWith(versionSuffix)) {
      if (isS3Configured()) {
        const storedKey = extractS3KeyFromLocation(payroll.salarySlip.filePath) || s3Key;
        const cachedS3 = await getSalarySlipBufferFromS3(storedKey);
        if (cachedS3 && cachedS3.length > 0) {
          return new NextResponse(new Uint8Array(cachedS3), {
            headers: {
              'Content-Type': 'application/pdf',
              'Content-Disposition': `inline; filename="${fileName}"`,
              'Cache-Control': 'private, no-store',
              'X-Salary-Slip-Cache': 'HIT-S3',
              'X-Salary-Slip-Saved': 'true',
              'X-Salary-Slip-Version': versionHash,
            },
          });
        }
      } else if (localFilePath.startsWith(localStorageRoot)) {
        try {
          const cachedDisk = await fs.readFile(localFilePath);
          if (cachedDisk && cachedDisk.length > 0) {
            return new NextResponse(new Uint8Array(cachedDisk), {
              headers: {
                'Content-Type': 'application/pdf',
                'Content-Disposition': `inline; filename="${fileName}"`,
                'Cache-Control': 'private, no-store',
                'X-Salary-Slip-Cache': 'HIT-DISK',
                'X-Salary-Slip-Saved': 'true',
                'X-Salary-Slip-Version': versionHash,
              },
            });
          }
        } catch {
          // Cache file missing on disk; fall through to render
        }
      }
    }

    // 2. Render through the single-concurrency queue (dedupes simultaneous identical requests)
    const pdfBuffer = await enqueuePdfRender(`slip:${payroll.id}:${versionHash}`, async () => {
      const headerImageBase64 = await getLetterheadDataUri(showHeaderLogo);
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
          showHeaderLogo,
          showSignatures,
          showHra,
          showConveyance,
          showIncentive,
          showOvertime,
          sig1Label: savedConfig.sig1Label,
          sig2Label: savedConfig.sig2Label,
          sig3Label: savedConfig.sig3Label,
          sig4Label: savedConfig.sig4Label,
          customEarnings,
          customDeductions,
        })
      );
    });

    // 3. Persist strictly: private S3 when configured, otherwise writable local disk.
    //    Never silently swallow storage errors or mark an unsaved slip as generated.
    let savedLocation: string | null = null;
    let storageError: string | null = null;

    if (isS3Configured()) {
      const s3Res = await uploadSalarySlipToS3(s3Key, pdfBuffer);
      if (s3Res.success) {
        savedLocation = s3Res.key;
      } else {
        storageError = s3Res.error || 'Failed to upload salary slip PDF to AWS S3';
        logSystemError('salary-slip-storage', storageError, { payrollId, s3Key, mode: 's3' });
      }
    } else {
      try {
        await fs.mkdir(path.dirname(localFilePath), { recursive: true });
        await fs.writeFile(localFilePath, pdfBuffer);
        savedLocation = localFilePath;
      } catch (diskErr: any) {
        storageError = diskErr?.message || String(diskErr);
        logSystemError('salary-slip-storage', diskErr, { payrollId, localFilePath, mode: 'disk' });
      }
    }

    if (savedLocation) {
      try {
        const operatorName = session?.user?.name || 'Automated / WhatsApp';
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

        if (session?.user) {
          await createAuditLog({
            userId: session.user.id,
            userName: formatUserIdentity(session.user),
            action: 'GENERATE',
            entity: 'SalarySlip',
            entityId: payroll.id,
            newValue: {
              fileName,
              versionHash,
              storage: isS3Configured() ? 's3' : 'disk',
              month: payroll.month,
              year: payroll.year,
              employee: payroll.employee.name,
              employeeId: payroll.employee.employeeId,
              department: payroll.employee.department,
              netSalary: Number(payroll.netSalary),
              grossSalary: Number(payroll.grossSalary),
              totalDeduction: Number(payroll.totalDeduction),
            },
            reason: `Generated official salary slip PDF for ${payroll.employee.name} (${payroll.employee.employeeId}) for ${payroll.month}/${payroll.year} · Net Pay: ₹${Number(payroll.netSalary).toLocaleString('en-IN')}`,
          });
        }
      } catch (dbErr) {
        logSystemError('salary-slip-db', dbErr, { payrollId, savedLocation });
      }
    }

    const responseHeaders: Record<string, string> = {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${fileName}"`,
      'Cache-Control': 'private, no-store',
      'X-Salary-Slip-Cache': 'MISS',
      'X-Salary-Slip-Saved': savedLocation ? 'true' : 'false',
      'X-Salary-Slip-Version': versionHash,
    };
    if (storageError) {
      responseHeaders['X-Salary-Slip-Storage-Error'] = sanitizeHeaderMessage(storageError);
    }

    return new NextResponse(new Uint8Array(pdfBuffer), { headers: responseHeaders });
  } catch (error: any) {
    if (error instanceof PdfQueueFullError) {
      return NextResponse.json(
        { error: error.message, retryAfterSeconds: error.retryAfterSeconds },
        { status: 503, headers: { 'Retry-After': String(error.retryAfterSeconds) } }
      );
    }
    console.error('Salary slip API error for payrollId:', payrollId, error);
    return NextResponse.json(
      {
        error: 'Failed to generate salary slip PDF',
        details: error?.message || String(error),
        payrollId,
      },
      { status: 500 }
    );
  }
}
