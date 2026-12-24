'use server';
import { ensureDatabaseSchemaSynced } from '@/lib/db-auto-migrate';

import { prisma } from '@/lib/prisma';
import { auth } from '@/lib/auth';
import { createAuditLog, getChangedFields, formatUserIdentity } from '@/lib/audit-logger';
import { revalidatePath } from 'next/cache';
import { calculatePayroll, isDefaultTdsDesignation, isDoctorProfession } from '@/lib/salary-calculator';
import { getDaysInMonth, timeHHMMToMinutes, minutesToDecimalHours, getMonthName, excelRound } from '@/lib/currency-utils';
import { minutesToHHMM, parseTimeToMinutes, computeOtEligibleDayMinutes, evaluateLateArrival, type LateRuleMode } from '@/lib/attendance-processor';
import { getSalarySlipLayoutConfig } from '@/actions/salary-slip-config';
import { getCustomDeductionAmount, isProfessionalTax } from '@/lib/pt-calculator';
import { isEmployeeSandwichRuleEnabled, isEmployeeMissingPunchPenaltyEnabled, getEmployeeOpeningPaidLeavesUsed, getSalaryStructureOtAfterShiftEnd } from '@/actions/employees';
import path from 'path';
import type { ActionResult, PayrollSettings, DEFAULT_SETTINGS } from '@/types';
import { hasPermission } from '@/lib/permissions';
import { getCachedAllPayrollSettings, invalidatePayrollSettingCache } from '@/lib/settings-cache';
import { isMaskedOrBlank } from '@/lib/secret-utils';

// ============================================================
// Get Payroll Settings
// ============================================================

export async function getPayrollSettings(): Promise<PayrollSettings> {
  const settings = await getCachedAllPayrollSettings();
  const defaults = {
    standard_working_hours: 8,
    half_day_threshold: 5,
    late_threshold_minutes: 10,
    late_allowed_grace_count: 5,
    late_rule_mode: 'WITH_THRESHOLD' as 'WITH_THRESHOLD' | 'COUNT_ONLY',
    sudden_leave_allowed_count: 3,
    overtime_after_hours: 8,
    shift_start_time: '09:00',
    shift_end_time: '18:00',
    weekly_off_days: [0],
    lop_calculation_method: 'fixed30' as const,
    lop_based_on: 'gross' as const,
    overtime_rate_per_hour: 100,
    company_name: 'MY PAIN CLINIC GLOBAL',
    company_address: '',
  };

  for (const setting of settings) {
    try {
      if (setting.key in defaults) {
        const key = setting.key as keyof typeof defaults;
        if (typeof defaults[key] === 'number') {
          (defaults as Record<string, unknown>)[key] = parseFloat(setting.value);
        } else if (Array.isArray(defaults[key])) {
          (defaults as Record<string, unknown>)[key] = JSON.parse(setting.value);
        } else {
          (defaults as Record<string, unknown>)[key] = setting.value;
        }
      }
    } catch {
      // Use default if parse fails
    }
  }

  defaults.late_rule_mode = defaults.late_rule_mode === 'COUNT_ONLY' ? 'COUNT_ONLY' : 'WITH_THRESHOLD';
  return defaults;
}

// ============================================================
// Save Payroll Settings
// ============================================================

const ALLOWED_PAYROLL_SETTING_KEYS = new Set([
  'standard_working_hours',
  'half_day_threshold',
  'late_threshold_minutes',
  'late_allowed_grace_count',
  'late_rule_mode',
  'sudden_leave_allowed_count',
  'overtime_after_hours',
  'shift_start_time',
  'shift_end_time',
  'weekly_off_days',
  'lop_calculation_method',
  'lop_based_on',
  'overtime_rate_per_hour',
  'company_name',
  'company_address',
  'leave_approval_otp_phone',
  'realtime_cloud_url',
  'realtime_company_code',
  'realtime_username',
  'realtime_password',
]);

export async function savePayrollSettings(formData: FormData): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'settings.payroll')) {
    return { success: false, message: 'Permission denied: Payroll settings access required.' };
  }

  const entries = Object.fromEntries(formData.entries());
  const sanitizedEntries: Record<string, string> = {};

  try {
    for (const [key, value] of Object.entries(entries)) {
      if (!ALLOWED_PAYROLL_SETTING_KEYS.has(key)) continue;
      const strVal = String(value);
      // Preserve existing stored realtime_password when left blank or masked
      if (key === 'realtime_password' && isMaskedOrBlank(strVal)) continue;
      sanitizedEntries[key] = strVal;
      await prisma.payrollSetting.upsert({
        where: { key },
        update: { value: strVal },
        create: { key, value: strVal, category: 'payroll' },
      });
    }

    invalidatePayrollSettingCache();
    // Redact password from audit log
    const auditPayload = { ...sanitizedEntries };
    if ('realtime_password' in auditPayload) {
      auditPayload.realtime_password = '[REDACTED]';
    }
    await createAuditLog({
      userId: session.user.id,
      userName: session.user.name,
      action: 'UPDATE',
      entity: 'PayrollSettings',
      newValue: auditPayload,
    });

    revalidatePath('/dashboard/settings');
    revalidatePath('/dashboard/attendance');
    revalidatePath('/dashboard/payroll', 'layout');
    revalidatePath('/dashboard/reports');
    revalidatePath('/dashboard/employees');
    return { success: true, message: 'Settings saved successfully' };
  } catch (error) {
    console.error('Save settings error:', error);
    return { success: false, message: 'Failed to save settings' };
  }
}

// ============================================================
// Salary Versioning: Get Structure for Period
// ============================================================

/**
 * Retrieves the effective salary structure for an employee for a specific payroll period (month, year).
 * Versioning rule: picks the latest structure with effectiveDate <= end of month.
 * If none found before month end, falls back to the earliest structure, then to any active structure.
 */
export async function getSalaryStructureForPayrollPeriod(
  employeeId: string,
  month: number,
  year: number
) {
  const periodEnd = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

  // 1. First preference: the currently active structure (isActive: true) if its effectiveDate <= periodEnd.
  // When an admin updates an employee's salary or reverts a hike/correction, the active structure is the authoritative current salary.
  const activeStructure = await prisma.employeeSalaryStructure.findFirst({
    where: {
      employeeId,
      isActive: true,
      effectiveDate: { lte: periodEnd },
    },
    orderBy: [
      { effectiveDate: 'desc' },
      { createdAt: 'desc' },
    ],
  });

  let structure = activeStructure;

  // 2. If the active structure took effect after this period (historical month before a subsequent hike),
  // find the latest structure effective on or before periodEnd.
  if (!structure) {
    structure = await prisma.employeeSalaryStructure.findFirst({
      where: {
        employeeId,
        effectiveDate: { lte: periodEnd },
      },
      orderBy: [
        { effectiveDate: 'desc' },
        { isActive: 'desc' },
        { createdAt: 'desc' },
      ],
    });
  }

  // 3. Fallback: earliest structure
  if (!structure) {
    structure = await prisma.employeeSalaryStructure.findFirst({
      where: { employeeId },
      orderBy: [
        { effectiveDate: 'asc' },
        { isActive: 'desc' },
        { createdAt: 'desc' },
      ],
    });
  }

  // 4. Fallback: any active structure regardless of date
  if (!structure) {
    structure = await prisma.employeeSalaryStructure.findFirst({
      where: { employeeId, isActive: true },
      orderBy: [
        { effectiveDate: 'desc' },
        { createdAt: 'desc' },
      ],
    });
  }

  if (structure && (!structure.initialSalary || Number(structure.initialSalary) <= 0)) {
    const withInitial = await prisma.employeeSalaryStructure.findFirst({
      where: { employeeId, initialSalary: { not: null, gt: 0 } },
      orderBy: { effectiveDate: 'desc' },
      select: { initialSalary: true },
    });
    if (withInitial?.initialSalary && Number(withInitial.initialSalary) > 0) {
      (structure as any).initialSalary = withInitial.initialSalary;
    }
  }

  return structure;
}

// ============================================================
// Create Payroll Period
// ============================================================

export async function createPayrollPeriod(month: number, year: number): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'payroll.calculate')) {
    return { success: false, message: 'Permission denied: Payroll calculation access required.' };
  }

  try {
    const activeEmployees = await prisma.employee.findMany({
      where: {
        status: 'ACTIVE',
      },
    });

    // Preserve month-wide bulk waivers if already active for this period
    let inheritLateWaive = false;
    let inheritSuddenWaive = false;
    let inheritLateReason: string | null = null;
    let inheritSuddenReason: string | null = null;
    try {
      const existingWaiveRows: any[] = await prisma.$queryRaw`
        SELECT waiveLatePenaltyDeduction, waiveLatePenaltyReason, waiveSuddenLeaveDeduction, waiveSuddenLeaveReason
        FROM monthly_payroll
        WHERE month = ${month} AND year = ${year}
      `;
      if (existingWaiveRows.length > 0) {
        if (existingWaiveRows.every((r) => Boolean(r.waiveLatePenaltyDeduction))) {
          inheritLateWaive = true;
          inheritLateReason = existingWaiveRows.find((r) => r.waiveLatePenaltyReason)?.waiveLatePenaltyReason || null;
        }
        if (existingWaiveRows.every((r) => Boolean(r.waiveSuddenLeaveDeduction))) {
          inheritSuddenWaive = true;
          inheritSuddenReason = existingWaiveRows.find((r) => r.waiveSuddenLeaveReason)?.waiveSuddenLeaveReason || null;
        }
      }
    } catch {}

    let created = 0;
    let skipped = 0;

    for (const employee of activeEmployees) {
      const existing = await prisma.monthlyPayroll.findUnique({
        where: {
          employeeId_month_year: {
            employeeId: employee.id,
            month,
            year,
          },
        },
      });

      if (existing) {
        skipped++;
        continue;
      }

      const salary = await getSalaryStructureForPayrollPeriod(employee.id, month, year);
      if (!salary) {
        skipped++;
        continue;
      }

      const createdPayroll = await prisma.monthlyPayroll.create({
        data: {
          employeeId: employee.id,
          month,
          year,
          totalDays: getDaysInMonth(month, year),
          basicSalary: salary.basicSalary,
          hra: salary.hra,
          conveyance: salary.conveyance,
          otherAllowance: salary.otherAllowance,
          status: 'DRAFT',
        },
      });

      if (inheritLateWaive || inheritSuddenWaive) {
        try {
          await prisma.$executeRawUnsafe(
            'UPDATE monthly_payroll SET waiveLatePenaltyDeduction = ?, waiveLatePenaltyReason = ?, waiveSuddenLeaveDeduction = ?, waiveSuddenLeaveReason = ? WHERE id = ?',
            inheritLateWaive ? 1 : 0,
            inheritLateReason,
            inheritSuddenWaive ? 1 : 0,
            inheritSuddenReason,
            createdPayroll.id
          );
        } catch {}
      }

      created++;
    }

    await createAuditLog({
      userId: session.user.id,
      userName: session.user.name,
      action: 'CREATE',
      entity: 'PayrollPeriod',
      newValue: { month, year, created, skipped },
    });

    revalidatePath('/dashboard/payroll');
    return {
      success: true,
      message: `Payroll period created: ${created} employees added, ${skipped} skipped`,
    };
  } catch (error) {
    console.error('Create payroll period error:', error);
    return { success: false, message: 'Failed to create payroll period' };
  }
}

// ============================================================
// Calculate Employee Payroll
// ============================================================

function safeRevalidatePath(path: string) {
  try {
    revalidatePath(path);
  } catch {
    // Ignore outside request scope
  }
}

export async function calculateEmployeePayrollInternal(
  payrollId: string,
  overrides?: {
    advanceDeduction?: number;
    loanDeduction?: number;
    holdSalaryDeduction?: number;
    tdsDeduction?: number;
    isTdsCustomized?: boolean;
    allowInactive?: boolean;
    waiveLatePenaltyDeduction?: boolean;
    waiveSuddenLeaveDeduction?: boolean;
    waiveLopDeduction?: boolean;
    waivePtDeduction?: boolean;
    waiveMissingPunchDeduction?: boolean;
    isLopCustomized?: boolean;
    manualLopDays?: number;
    manualLopAmount?: number;
    additionalEarningAmount?: number;
    additionalEarningName?: string;
    waiveMissingPunchReason?: string;
    waiveLatePenaltyReason?: string;
    waiveSuddenLeaveReason?: string;
    waiveShortHoursReason?: string;
    waiveLopReason?: string;
    waivePtReason?: string;
    isHoldSalaryCustomized?: boolean;
  }
): Promise<ActionResult> {
  try {
    const payroll = await prisma.monthlyPayroll.findUnique({
      where: { id: payrollId },
      include: {
        employee: {
          include: {
            salaryStructures: {
              where: { isActive: true },
              take: 1,
            },
            advances: {
              where: { status: 'ACTIVE' },
            },
          },
        },
      },
    });

    if (!payroll) return { success: false, message: 'Payroll record not found' };
    if (payroll.employee.status !== 'ACTIVE' && !overrides?.allowInactive) {
      return { success: false, message: 'Cannot calculate payroll for inactive employee' };
    }

    const rawWaiveQuery: any[] = await prisma.$queryRaw`
      SELECT waiveLatePenaltyDeduction, waiveSuddenLeaveDeduction, waiveLopDeduction, waivePtDeduction, waiveMissingPunchDeduction,
             isLopCustomized, manualLopDays, manualLopAmount, additionalEarningAmount, additionalEarningName,
             isHoldSalaryCustomized, holdSalaryDeduction
      FROM monthly_payroll
      WHERE id = ${payrollId}
    `;
    const dbIsLopCustomized = rawWaiveQuery?.[0] ? Boolean(rawWaiveQuery[0].isLopCustomized) : false;
    const dbIsHoldSalaryCustomized = rawWaiveQuery?.[0] ? Boolean(rawWaiveQuery[0].isHoldSalaryCustomized) : false;
    const dbHoldSalaryDeduction = rawWaiveQuery?.[0]?.holdSalaryDeduction !== null && rawWaiveQuery?.[0]?.holdSalaryDeduction !== undefined ? Number(rawWaiveQuery[0].holdSalaryDeduction) : undefined;
    const isHoldSalaryCustomized = overrides?.isHoldSalaryCustomized !== undefined ? Boolean(overrides.isHoldSalaryCustomized) : dbIsHoldSalaryCustomized;
    const dbManualLopDays = rawWaiveQuery?.[0]?.manualLopDays !== null && rawWaiveQuery?.[0]?.manualLopDays !== undefined ? Number(rawWaiveQuery[0].manualLopDays) : undefined;
    const dbManualLopAmount = rawWaiveQuery?.[0]?.manualLopAmount !== null && rawWaiveQuery?.[0]?.manualLopAmount !== undefined ? Number(rawWaiveQuery[0].manualLopAmount) : undefined;
    const dbAdditionalEarningAmount = rawWaiveQuery?.[0] ? Number(rawWaiveQuery[0].additionalEarningAmount || 0) : 0;
    const dbAdditionalEarningName = rawWaiveQuery?.[0]?.additionalEarningName || null;

    const isLopCustomized = overrides?.isLopCustomized !== undefined
      ? Boolean(overrides.isLopCustomized)
      : dbIsLopCustomized;
    const manualLopDays = overrides?.manualLopDays !== undefined
      ? Number(overrides.manualLopDays)
      : dbManualLopDays;
    const manualLopAmount = overrides?.manualLopAmount !== undefined
      ? Number(overrides.manualLopAmount)
      : dbManualLopAmount;
    const additionalEarningAmount = overrides?.additionalEarningAmount !== undefined
      ? Number(overrides.additionalEarningAmount)
      : dbAdditionalEarningAmount;
    const additionalEarningName = overrides?.additionalEarningName !== undefined
      ? overrides.additionalEarningName
      : dbAdditionalEarningName;
    const dbWaiveLate = rawWaiveQuery?.[0] ? Boolean(rawWaiveQuery[0].waiveLatePenaltyDeduction) : false;
    const dbWaiveSudden = rawWaiveQuery?.[0] ? Boolean(rawWaiveQuery[0].waiveSuddenLeaveDeduction) : false;
    const dbWaiveLop = rawWaiveQuery?.[0] ? Boolean(rawWaiveQuery[0].waiveLopDeduction) : false;
    const dbWaivePt = rawWaiveQuery?.[0] ? Boolean(rawWaiveQuery[0].waivePtDeduction) : false;
    const dbWaiveMissingPunch = rawWaiveQuery?.[0] ? Boolean(rawWaiveQuery[0].waiveMissingPunchDeduction) : false;
    const dbWaiveMissingPunchReason = rawWaiveQuery?.[0]?.waiveMissingPunchReason || null;
    const dbWaiveLatePenaltyReason = rawWaiveQuery?.[0]?.waiveLatePenaltyReason || null;
    const dbWaiveSuddenLeaveReason = rawWaiveQuery?.[0]?.waiveSuddenLeaveReason || null;
    const dbWaiveShortHoursReason = rawWaiveQuery?.[0]?.waiveShortHoursReason || null;
    const dbWaiveLopReason = rawWaiveQuery?.[0]?.waiveLopReason || null;
    const dbWaivePtReason = rawWaiveQuery?.[0]?.waivePtReason || null;

    const waiveMissingPunchReason = overrides?.waiveMissingPunchReason !== undefined ? overrides.waiveMissingPunchReason : dbWaiveMissingPunchReason;
    const waiveLatePenaltyReason = overrides?.waiveLatePenaltyReason !== undefined ? overrides.waiveLatePenaltyReason : dbWaiveLatePenaltyReason;
    const waiveSuddenLeaveReason = overrides?.waiveSuddenLeaveReason !== undefined ? overrides.waiveSuddenLeaveReason : dbWaiveSuddenLeaveReason;
    const waiveShortHoursReason = overrides?.waiveShortHoursReason !== undefined ? overrides.waiveShortHoursReason : dbWaiveShortHoursReason;
    const waiveLopReason = overrides?.waiveLopReason !== undefined ? overrides.waiveLopReason : dbWaiveLopReason;
    const waivePtReason = overrides?.waivePtReason !== undefined ? overrides.waivePtReason : dbWaivePtReason;

    const isLateWaived = overrides?.waiveLatePenaltyDeduction !== undefined
      ? Boolean(overrides.waiveLatePenaltyDeduction)
      : dbWaiveLate;

    const isSuddenWaived = overrides?.waiveSuddenLeaveDeduction !== undefined
      ? Boolean(overrides.waiveSuddenLeaveDeduction)
      : dbWaiveSudden;

    const isLopWaived = overrides?.waiveLopDeduction !== undefined
      ? Boolean(overrides.waiveLopDeduction)
      : dbWaiveLop;

    const isPtWaived = overrides?.waivePtDeduction !== undefined
      ? Boolean(overrides.waivePtDeduction)
      : dbWaivePt;

    const isMissingPunchWaived = overrides?.waiveMissingPunchDeduction !== undefined
      ? Boolean(overrides.waiveMissingPunchDeduction)
      : dbWaiveMissingPunch;

    const isProfileMissingPunchEnabled = await isEmployeeMissingPunchPenaltyEnabled(payroll.employeeId);
    const isMissingPunchPenaltyActive = isProfileMissingPunchEnabled && !isMissingPunchWaived;

    // If payroll is finalized or salary slips are generated, delete existing salary slip record and file on disk
    if (payroll.status === 'FINALIZED' || payroll.status === 'SALARY_SLIP_GENERATED') {
      try {
        const existingSlip = await prisma.salarySlip.findUnique({
          where: { payrollId: payroll.id },
        });
        if (existingSlip) {
          try {
            const fs = await import('fs/promises');
            await fs.unlink(existingSlip.filePath);
          } catch {
            // File might not exist on disk yet, safely ignore
          }
          await prisma.salarySlip.delete({
            where: { id: existingSlip.id },
          });
        }
      } catch (slipCleanupErr) {
        console.warn('Failed to cleanup existing salary slip:', slipCleanupErr);
      }
    }

    const settings = await getPayrollSettings();
    const salary = await getSalaryStructureForPayrollPeriod(payroll.employeeId, payroll.month, payroll.year);
    if (!salary) return { success: false, message: 'No salary structure found for this period' };

    // Overtime is enabled by default for every employee unless explicitly disabled (false).
    // Post-shift-only OT activates only when BOTH overtimeEligible and otOnlyAfterShiftEnd are enabled.
    const isOvertimeEligible = salary.overtimeEligible !== false;
    const salaryOtOnlyAfterShiftEnd = Boolean(
      (salary as any).otOnlyAfterShiftEnd ?? await getSalaryStructureOtAfterShiftEnd(salary.id)
    );
    const isPostShiftOtOnly = isOvertimeEligible && salaryOtOnlyAfterShiftEnd;

    // Get attendance summary for this month
    const startDate = new Date(Date.UTC(payroll.year, payroll.month - 1, 1, 0, 0, 0));
    const endDate = new Date(Date.UTC(payroll.year, payroll.month, 0, 23, 59, 59, 999));

    const attendanceRecords = await prisma.attendanceDaily.findMany({
      where: {
        employeeId: payroll.employeeId,
        date: { gte: startDate, lte: endDate },
      },
      orderBy: { date: 'asc' },
    });

    // Get holidays for the month
    const monthHolidays = await prisma.holiday.findMany({
      where: { date: { gte: startDate, lte: endDate } },
      select: { date: true, name: true },
    });
    const holidayDateSet = new Set(
      monthHolidays.map(h => new Date(h.date).toISOString().split('T')[0])
    );
    const weeklyOffSet = new Set(settings.weekly_off_days || [0]);

    const attByDate = new Map<string, (typeof attendanceRecords)[0]>();
    for (const rec of attendanceRecords) {
      attByDate.set(new Date(rec.date).toISOString().split('T')[0], rec);
    }

    // Count unpaid leaves with letters (from Leave Management)
    // Only count approved non-sudden leaves on dates where the employee was actually absent/on unpaid leave
    const approvedUnpaidLeaves = await prisma.leave.findMany({
      where: {
        employeeId: payroll.employeeId,
        status: 'APPROVED',
        leaveType: 'UNPAID_LEAVE',
        OR: [
          { fromDate: { lte: endDate }, toDate: { gte: startDate } }
        ]
      }
    });

    let unpaidLeaveDaysWithLetter = 0;
    for (const leave of approvedUnpaidLeaves) {
      if ((leave as any).isSuddenLeave) continue;
      const start = new Date(Math.max(leave.fromDate.getTime(), startDate.getTime()));
      const end = new Date(Math.min(leave.toDate.getTime(), endDate.getTime()));
      for (let curr = new Date(start); curr <= end; curr.setUTCDate(curr.getUTCDate() + 1)) {
        const currStr = curr.toISOString().split('T')[0];
        const currDow = curr.getUTCDay();
        // Exclude holidays and weekly offs from unpaid leave letter days
        if (holidayDateSet.has(currStr) || weeklyOffSet.has(currDow)) continue;
        // Only count if the employee was actually ABSENT / UNPAID_LEAVE / HALF_DAY (not PRESENT)
        const att = attByDate.get(currStr);
        if (att && (att.status === 'ABSENT' || att.status === 'UNPAID_LEAVE')) {
          unpaidLeaveDaysWithLetter += (leave as any).isHalfDay ? 0.5 : 1;
        } else if (att && att.status === 'HALF_DAY') {
          unpaidLeaveDaysWithLetter += 0.5;
        }
      }
    }

    // Count attendance and hours
    // FIX: Use minute-based accumulation instead of broken HH.MM decimal addition.
    // workingHours is stored in HH.MM format (e.g., 8.59 = 8h 59m, NOT 8.59 decimal hours).
    // Directly adding these gives wrong results (8.59 + 8.59 = 17.18, but correct is 17h58m).
    // Solution: convert each day's HH.MM to minutes, sum minutes, then convert to true decimal hours.
    let presentDays = 0;
    let paidLeaveDays = 0;
    let unpaidLeaveDays = 0;
    let weeklyOffs = 0;
    let holidays = 0;
    let missingPunchDays = 0;
    let totalOvertimeMinutes = 0;
    let totalWorkingMinutes = 0;       // Accumulated in MINUTES (correct base-60 math)
    let totalOtEligibleMinutes = 0;    // Respects post-shift OT rule when both OT flags are enabled
    let totalFullWorkingMinutes = 0;   // Only full-present days (excludes half days)
    let totalHalfDayMinutes = 0;       // Only half-day hours

    let fullPresentDays = 0;
    let halfDayDays = 0;

    const isStrictLateEnabled = Boolean((payroll.employee as any).strictLateRule === true);
    const lateGraceLimit = Number(settings.late_allowed_grace_count ?? 5);
    const empLateThreshold = Number((payroll.employee as any).lateThresholdMinutes ?? settings.late_threshold_minutes ?? 10);
    const lateRuleMode: LateRuleMode = settings.late_rule_mode === 'COUNT_ONLY' ? 'COUNT_ONLY' : 'WITH_THRESHOLD';

    let totalLateOccurrences = 0;
    let graceLateCount = 0;
    let penalizedLateDays = 0;
    let mildLateCount = 0;

    const joiningDate = (payroll.employee as any).joiningDate ? new Date((payroll.employee as any).joiningDate) : null;
    const joiningDateStr = joiningDate ? joiningDate.toISOString().split('T')[0] : null;

    const exitDate = (payroll.employee as any).exitDate ? new Date((payroll.employee as any).exitDate) : null;
    const exitDateStr = exitDate ? exitDate.toISOString().split('T')[0] : null;

    let notJoinedDays = 0;
    let postExitDays = 0;

    // Load approved shift overrides for this employee in the month so late penalty respects custom shifts
    let empShiftOverrides: any[] = [];
    try {
      empShiftOverrides = await prisma.shiftOverride.findMany({
        where: {
          employeeId: payroll.employeeId,
          status: { in: ['APPROVED', 'approved'] },
          fromDate: { lte: endDate },
          toDate: { gte: startDate },
        },
      });
    } catch (e) {}

    const payrollOverrideMap = new Map<string, { shiftStartTime: string; shiftEndTime: string }>();
    for (const ov of empShiftOverrides) {
      const from = new Date(Math.max(new Date(ov.fromDate).getTime(), startDate.getTime()));
      const to = new Date(Math.min(new Date(ov.toDate).getTime(), endDate.getTime()));
      for (let d = new Date(from); d <= to; d.setUTCDate(d.getUTCDate() + 1)) {
        payrollOverrideMap.set(d.toISOString().split('T')[0], {
          shiftStartTime: ov.shiftStartTime,
          shiftEndTime: ov.shiftEndTime,
        });
      }
    }

    const empStdShiftMins = Math.round(Number(payroll.employee.standardWorkingHours || 9) * 60);

    for (const rec of attendanceRecords) {
      let lateMins = Number(rec.lateMinutes || 0);
      const recDate = new Date(rec.date);
      const recDateStr = recDate.toISOString().split('T')[0];

      // If shift override exists for this date and employee, calculate late minutes against the override shift
      const overrideForDate = payrollOverrideMap.get(recDateStr);
      const recShiftStart = overrideForDate?.shiftStartTime || (payroll.employee as any).shiftStartTime || '09:00';
      const recShiftEnd = overrideForDate?.shiftEndTime || (payroll.employee as any).shiftEndTime || '18:00';
      if (overrideForDate?.shiftStartTime && rec.firstIn) {
        const inM = parseTimeToMinutes(rec.firstIn);
        const ovStartM = parseTimeToMinutes(overrideForDate.shiftStartTime);
        if (inM !== null && ovStartM !== null) {
          lateMins = Math.max(0, inM - ovStartM);
        }
      }
      const isBeforeJoining = joiningDateStr ? recDateStr < joiningDateStr : false;
      const isAfterExit = exitDateStr ? recDateStr > exitDateStr : false;
      const recDayOfWeek = recDate.getUTCDay();
      const isHolidayDate = holidayDateSet.has(recDateStr);
      const isWeeklyOffDate = weeklyOffSet.has(recDayOfWeek);

      let effectiveStatus = isBeforeJoining ? 'NOT_JOINED' : (isAfterExit ? 'EXITED' : rec.status);
      if (isBeforeJoining) {
        notJoinedDays++;
      } else if (isAfterExit) {
        postExitDays++;
      }

      // If approved Paid Leave is present, guarantee status is PAID_LEAVE and waive all late minutes
      if (!isBeforeJoining && !isAfterExit) {
        if (rec.status === 'PAID_LEAVE' || (rec.remarks && rec.remarks.toLowerCase().includes('approved paid leave') && !rec.remarks.toLowerCase().includes('half'))) {
          effectiveStatus = 'PAID_LEAVE';
          lateMins = 0;
        }
      }

      // Convert HH.MM to minutes for this record (do not consider paid leave as 9h working hours; treat as present like missing punch)
      const recMinutes = (isBeforeJoining || isAfterExit || effectiveStatus === 'PAID_LEAVE') 
        ? 0 
        : timeHHMMToMinutes(Number(rec.workingHours || 0));

      const otEligibleRecMinutes = computeOtEligibleDayMinutes({
        recMinutes,
        firstIn: rec.firstIn,
        lastOut: rec.lastOut,
        shiftStartTime: recShiftStart,
        shiftEndTime: recShiftEnd,
        stdMins: empStdShiftMins,
        isPostShiftOtOnly,
        isOffDay: isHolidayDate || isWeeklyOffDate,
      });

      // CRITICAL FIX: Weekly Offs (e.g. Sunday) and Company Holidays are non-working days.
      // If employee has 0 working minutes on these days, they must NEVER be penalized as UNPAID_LEAVE or ABSENT!
      if (!isBeforeJoining && !isAfterExit && recMinutes === 0) {
        if (isHolidayDate && (effectiveStatus === 'UNPAID_LEAVE' || effectiveStatus === 'ABSENT')) {
          effectiveStatus = 'HOLIDAY';
        } else if (isWeeklyOffDate && (effectiveStatus === 'UNPAID_LEAVE' || effectiveStatus === 'ABSENT')) {
          effectiveStatus = 'WEEKLY_OFF';
        }
      }

      switch (effectiveStatus) {
        case 'NOT_JOINED':
        case 'EXITED':
          // Day strictly before employee joined or strictly after exit — not counted as absent, not counted as leave
          break;
        case 'PRESENT':
        case 'WORK_FROM_HOME':
        case 'ON_DUTY':
          fullPresentDays++;
          presentDays++;
          totalFullWorkingMinutes += recMinutes;
          totalWorkingMinutes += recMinutes;
          totalOtEligibleMinutes += otEligibleRecMinutes;
          break;
        case 'HALF_DAY':
          halfDayDays++;
          presentDays++;
          totalHalfDayMinutes += recMinutes;
          totalWorkingMinutes += recMinutes;
          totalOtEligibleMinutes += otEligibleRecMinutes;
          break;
        case 'PAID_LEAVE':
          paidLeaveDays++;
          presentDays++;
          break;
        case 'UNPAID_LEAVE':
        case 'ABSENT':
          unpaidLeaveDays++;
          break;
        case 'WEEKLY_OFF':
          weeklyOffs++;
          break;
        case 'HOLIDAY':
          holidays++;
          break;
        case 'MISSING_PUNCH':
          missingPunchDays++;
          presentDays += 1; // Employee was physically present at work (don't touch/reduce present days)
          if (isMissingPunchPenaltyActive) {
            unpaidLeaveDays += 0.5; // Half-day missing punch deduction charged as LOP
          }
          totalWorkingMinutes += recMinutes;
          break;
      }

      // Evaluate late arrival using the active payroll late policy (WITH_THRESHOLD vs COUNT_ONLY)
      if (['PRESENT', 'WORK_FROM_HOME', 'ON_DUTY', 'HALF_DAY', 'MISSING_PUNCH'].includes(effectiveStatus)) {
        if (isStrictLateEnabled && lateMins > 0) {
          const lateEval = evaluateLateArrival({
            lateMins,
            graceUsed: graceLateCount,
            graceLimit: lateGraceLimit,
            thresholdMins: empLateThreshold,
            mode: lateRuleMode,
          });
          graceLateCount = lateEval.nextGraceUsed;
          if (lateEval.isPenalized) {
            penalizedLateDays += 0.5;
            mildLateCount++;
          }
        }
      }

      totalOvertimeMinutes += timeHHMMToMinutes(Number(rec.overtimeHours));
    }

    // Convert accumulated minutes to TRUE decimal hours for salary calculator
    // e.g., 11998 minutes = 199.967 decimal hours (NOT 199.58 HH.MM format)
    const totalFullHoursWorked = Math.round((totalFullWorkingMinutes / 60) * 100) / 100;
    const totalHalfDayHours = Math.round((totalHalfDayMinutes / 60) * 100) / 100;
    const totalWorkingHours = Math.round((totalWorkingMinutes / 60) * 100) / 100;

    // Also compute HH.MM display value for the stored field (for display purposes)
    const totalWorkingHoursHHMM = minutesToHHMM(totalWorkingMinutes);

    // Apply Late Threshold Rule:
    // First 5 late arrivals past 10 min threshold are allowed as grace.
    // Once grace is over (6th late onwards), 5 min grace applies.
    // If arrival is not within 5 min (lateMins > 5), half-day salary (0.5 day LOP) is deducted per excess occurrence.
    const rawLatePenaltyDays = isStrictLateEnabled ? penalizedLateDays : 0;
    const perDaySalaryRate = Number(salary.basicSalary) / 30;
    const rawLatePenaltyDeduction = Math.round(rawLatePenaltyDays * perDaySalaryRate * 100) / 100;

    const latePenaltyDays = isLateWaived ? 0 : rawLatePenaltyDays;
    const latePenaltyDeduction = isLateWaived ? 0 : rawLatePenaltyDeduction;

    if (latePenaltyDays > 0) {
      unpaidLeaveDays += latePenaltyDays;
    }
    
    const empStandardWorkingHours = Number(payroll.employee.standardWorkingHours || 9);
    // Total physical present days with punch duration (matches Daily Attendance Log Expected Hours)
    const totalPhysicalPresentDays = fullPresentDays + halfDayDays;
    const payablePresentDays = fullPresentDays + halfDayDays + missingPunchDays + weeklyOffs + holidays + (paidLeaveDays || 0);
    const expectedPresentHours = totalPhysicalPresentDays * empStandardWorkingHours;
    const expectedPresentMinutes = totalPhysicalPresentDays * empStandardWorkingHours * 60;
    
    const avgWorkingHours = presentDays > 0 ? (totalWorkingHours / presentDays) : 0;
    // Method 1: Net Overtime in exact minutes: OT-eligible working minutes minus expected present minutes
    const netOvertimeMinutes = totalOtEligibleMinutes > expectedPresentMinutes 
      ? totalOtEligibleMinutes - expectedPresentMinutes 
      : 0;
    const totalOvertimeHoursDecimal = Math.round((netOvertimeMinutes / 60) * 100) / 100;

    // ============================================================
    // Sandwich Rule:
    // If an employee takes unapproved leave (ABSENT / UNPAID_LEAVE) immediately
    // before and after a contiguous block of non-working days (WEEKLY_OFF and/or HOLIDAY),
    // all intervening off days are converted into unpaid sandwich leave (LOP).
    // E.g.: Saturday ABSENT + Sunday WEEKLY_OFF + Monday HOLIDAY + Tuesday ABSENT:
    // Both Sunday and Monday are sandwiched and converted to LOP.
    // IMPORTANT: MISSING_PUNCH, HALF_DAY, and approved leaves are NOT unapproved leaves.
    // ============================================================
    const EXPLICIT_LEAVE_STATUSES = new Set(['ABSENT', 'UNPAID_LEAVE']);
    const OFF_STATUSES = new Set(['WEEKLY_OFF', 'HOLIDAY']);

    // Build status map including boundary context (+/- 10 days) so month-edge off days are accurately evaluated
    const statusByDate = new Map<string, string>();
    for (const rec of attendanceRecords) {
      const recDate = new Date(rec.date);
      const key = recDate.toISOString().split('T')[0];
      const isBeforeJoining = joiningDateStr ? key < joiningDateStr : false;
      const isAfterExit = exitDateStr ? key > exitDateStr : false;
      const recDow = recDate.getUTCDay();
      let effStatus = isBeforeJoining ? 'NOT_JOINED' : (isAfterExit ? 'EXITED' : rec.status);
      if (!isBeforeJoining && !isAfterExit && Number(rec.workingHours || 0) === 0) {
        if (holidayDateSet.has(key)) effStatus = 'HOLIDAY';
        else if (weeklyOffSet.has(recDow)) effStatus = 'WEEKLY_OFF';
      }
      statusByDate.set(key, effStatus);
    }

    try {
      const boundaryStart = new Date(startDate.getTime() - 10 * 86400000);
      const boundaryEnd = new Date(endDate.getTime() + 10 * 86400000);
      const boundaryAttendance = await prisma.attendanceDaily.findMany({
        where: {
          employeeId: payroll.employeeId,
          date: { gte: boundaryStart, lte: boundaryEnd },
        },
        select: { date: true, status: true },
      });
      for (const rec of boundaryAttendance) {
        const key = new Date(rec.date).toISOString().split('T')[0];
        const isBeforeJoining = joiningDateStr ? key < joiningDateStr : false;
        const isAfterExit = exitDateStr ? key > exitDateStr : false;
        if (!statusByDate.has(key)) {
          statusByDate.set(key, isBeforeJoining ? 'NOT_JOINED' : (isAfterExit ? 'EXITED' : rec.status));
        }
      }
    } catch (bErr) {
      console.warn('Could not fetch boundary attendance for sandwich rule:', bErr);
    }

    const isSandwichRuleEnabled = await isEmployeeSandwichRuleEnabled(payroll.employeeId);

    let sandwichedDays = 0;
    if (isSandwichRuleEnabled) {
      for (const rec of attendanceRecords) {
        // ONLY weekly off is considered as sandwich (holidays are always paid holidays and never converted)
        if (rec.status !== 'WEEKLY_OFF') continue;

        const date = new Date(rec.date);
        const recDateStr = date.toISOString().split('T')[0];
        if (joiningDateStr && recDateStr < joiningDateStr) continue;
        if (exitDateStr && recDateStr > exitDateStr) continue;

        // Scan backward skipping consecutive OFF_STATUSES (WEEKLY_OFF or HOLIDAY)
        let prevDate = new Date(date);
        let prevStatus: string | undefined;
        while (true) {
          prevDate.setUTCDate(prevDate.getUTCDate() - 1);
          const prevKey = prevDate.toISOString().split('T')[0];
          prevStatus = statusByDate.get(prevKey);
          if (!prevStatus || !OFF_STATUSES.has(prevStatus)) {
            break;
          }
        }

        // Scan forward skipping consecutive OFF_STATUSES (WEEKLY_OFF or HOLIDAY)
        let nextDate = new Date(date);
        let nextStatus: string | undefined;
        while (true) {
          nextDate.setUTCDate(nextDate.getUTCDate() + 1);
          const nextKey = nextDate.toISOString().split('T')[0];
          nextStatus = statusByDate.get(nextKey);
          if (!nextStatus || !OFF_STATUSES.has(nextStatus)) {
            break;
          }
        }

        // If both the preceding working day and the succeeding working day are explicit leaves
        if (prevStatus && nextStatus && EXPLICIT_LEAVE_STATUSES.has(prevStatus) && EXPLICIT_LEAVE_STATUSES.has(nextStatus)) {
          sandwichedDays++;
          weeklyOffs = Math.max(0, weeklyOffs - 1);
          unpaidLeaveDays++; // Sandwiched weekly off is treated as LOP — must be charged
        }
      }
    }

    // Calculate advance deductions
    let autoAdvanceDeduction = 0;
    let autoLoanDeduction = 0;
    for (const advance of payroll.employee.advances) {
      const remaining = Number(advance.remainingAmount);
      const installment = Math.min(Number(advance.monthlyInstallment), remaining);
      if (advance.type === 'ADVANCE') autoAdvanceDeduction += installment;
      else autoLoanDeduction += installment;
    }

    const advanceDeduction = overrides?.advanceDeduction !== undefined
      ? Math.max(0, Number(overrides.advanceDeduction))
      : (payroll.advanceDeduction !== null && Number(payroll.advanceDeduction) > 0
          ? Number(payroll.advanceDeduction)
          : autoAdvanceDeduction);

    const loanDeduction = overrides?.loanDeduction !== undefined
      ? Math.max(0, Number(overrides.loanDeduction))
      : (payroll.loanDeduction !== null && Number(payroll.loanDeduction) > 0
          ? Number(payroll.loanDeduction)
          : autoLoanDeduction);

    const isTdsCustomized = overrides?.isTdsCustomized !== undefined
      ? Boolean(overrides.isTdsCustomized)
      : Boolean((payroll as any).isTdsCustomized);

    const tdsDeduction = (overrides?.tdsDeduction !== undefined && isTdsCustomized)
      ? Math.max(0, Number(overrides.tdsDeduction))
      : Math.max(0, Number((payroll as any).tdsDeduction || 0));

    // Check if employee is in a Doctor profession (Doctor, Physiotherapy Doctor, Consulting Doctor, etc.)
    const empDesignation = (payroll.employee as any).designation;
    const isDoctor = isDoctorProfession(empDesignation);

    // Determine if TDS will be deducted for this employee
    let willDeductTds = false;
    if (overrides?.tdsDeduction !== undefined && isTdsCustomized) {
      willDeductTds = Number(overrides.tdsDeduction) > 0;
    } else if (isTdsCustomized) {
      willDeductTds = Number((payroll as any).tdsDeduction || 0) > 0;
    } else if (
      Boolean((payroll.employee as any).tdsEnabled) ||
      isDefaultTdsDesignation(empDesignation)
    ) {
      if ((payroll.employee as any).tdsMode === 'FIXED') {
        willDeductTds = Number((payroll.employee as any).tdsAmount || 0) > 0;
      } else {
        const pct = Number((payroll.employee as any).tdsPercentage ?? 10);
        willDeductTds = pct > 0;
      }
    }

    // Rule: Those who are doctor in profession where TDS is deducted, PT will NOT deduct (PT = 0)
    // Also check employee profile setting: ptApplicable (if false, PT is not applicable)
    const isPtApplicable = (payroll.employee as any).ptApplicable !== false;
    const isDoctorPtExempt = isDoctor && willDeductTds;
    const isPtExempt = !isPtApplicable || isDoctorPtExempt;

    // Use salary calculator
    // Fetch salary slip layout config to include custom deductions (e.g. Professional Tax)
    // so that the stored netSalary exactly matches what appears on the salary slip PDF.
    const layoutConfig = await getSalarySlipLayoutConfig();
    const grossSalaryBase = Number(salary.basicSalary) + Number(salary.hra) + Number(salary.conveyance) + Number(salary.otherAllowance);
    const calculatedPt = (layoutConfig.customDeductions || [])
      .reduce((sum: number, d: any) => sum + getCustomDeductionAmount(d, payroll.employee.gender, grossSalaryBase, payroll.month, {
        designation: empDesignation,
        isTdsDeducted: willDeductTds,
        isPtWaived,
        ptApplicable: isPtApplicable,
      }), 0);
    const customDeductionsTotal = isPtWaived || isPtExempt ? 0 : calculatedPt;

    // Calculate joining salary hold (Option 2: Cap to Days Worked / Split Hold)
    // Rule:
    // 1. Total target hold = 15 days of basic salary across tenure.
    // 2. Only applies if holdSalaryOnJoining is enabled on employee profile.
    // 3. Month 1 (Joining Month): Hold is capped to actual payable/worked days in that month:
    //    min(15, payablePresentDays).
    // 4. Month 2 (Next Month): If less than 15 days were held in Month 1, hold the remaining days:
    //    min(15 - priorHeldDays, payablePresentDays).
    // 5. Month 3 onwards: 0 hold (target 15 days completed).
    // 6. Employees who joined > 1 month prior to this payroll period are NEVER penalized.
    let holdSalaryDeduction = 0;
    if (overrides?.holdSalaryDeduction !== undefined) {
      holdSalaryDeduction = Math.max(0, Number(overrides.holdSalaryDeduction));
    } else if (isHoldSalaryCustomized && dbHoldSalaryDeduction !== undefined) {
      holdSalaryDeduction = Math.max(0, Number(dbHoldSalaryDeduction));
    } else {
      const empHoldSetting = Boolean((payroll.employee as any).holdSalaryOnJoining);

      if (empHoldSetting && payroll.employee.joiningDate) {
        const empJoiningDate = new Date(payroll.employee.joiningDate);
        const joiningYear = empJoiningDate.getFullYear();
        const joiningMonth = empJoiningDate.getMonth() + 1;

        const monthsSinceJoining = (payroll.year - joiningYear) * 12 + (payroll.month - joiningMonth);

        // Option 2 applies strictly within Month 1 (joining month) and Month 2 (immediate next month)
        if (monthsSinceJoining === 0 || monthsSinceJoining === 1) {
          // Query prior hold deductions applied in earlier payroll records for this employee
          const priorHolds = await prisma.monthlyPayroll.findMany({
            where: {
              employeeId: payroll.employeeId,
              holdSalaryDeduction: { gt: 0 },
              id: { not: payrollId },
              OR: [
                { year: { lt: payroll.year } },
                { year: payroll.year, month: { lt: payroll.month } },
              ],
            },
            select: { id: true, month: true, year: true, holdSalaryDeduction: true },
          });

          const totalPriorHoldAmount = priorHolds.reduce(
            (sum, p) => sum + Number(p.holdSalaryDeduction),
            0
          );

          const perDaySalary = Number(salary.basicSalary) / 30;
          const priorHeldDays = perDaySalary > 0 ? (totalPriorHoldAmount / perDaySalary) : 0;
          const remainingDaysToHold = Math.max(0, 15 - priorHeldDays);

          if (remainingDaysToHold > 0.01) {
            const daysWorked = Math.max(0, payablePresentDays);
            const daysToHoldThisMonth = Math.min(remainingDaysToHold, daysWorked);
            holdSalaryDeduction = Math.round(daysToHoldThisMonth * perDaySalary * 100) / 100;

            // Persist held balance and status in DB
            const totalHeldBalance = Math.round((totalPriorHoldAmount + holdSalaryDeduction) * 100) / 100;
            await (prisma.employee.update as any)({
              where: { id: payroll.employeeId },
              data: {
                heldSalaryBalance: totalHeldBalance,
                holdSalaryStatus: totalHeldBalance > 0 ? 'HELD' : 'NONE',
              },
            });
          } else {
            holdSalaryDeduction = 0;
          }
        } else {
          holdSalaryDeduction = 0;
        }
      } else {
        holdSalaryDeduction = 0;
      }
    }

    const holdSalaryReleaseAmount = Number((payroll as any).holdSalaryReleaseAmount || 0);

    const result = calculatePayroll({
      salaryStructure: {
        basicSalary: Number(salary.basicSalary),
        hra: Number(salary.hra),
        conveyance: Number(salary.conveyance),
        otherAllowance: Number(salary.otherAllowance),
      },
      month: payroll.month,
      year: payroll.year,
      totalDays: getDaysInMonth(payroll.month, payroll.year),
      presentDays,
      actualPresentDays: totalPhysicalPresentDays,
      paidLeaveDays,
      unpaidLeaveDays,
      weeklyOffs,
      holidays,
      overtimeHours: isOvertimeEligible ? totalOvertimeHoursDecimal : 0,
      overtimeMinutes: isOvertimeEligible ? netOvertimeMinutes : 0,
      totalWorkingHours: totalWorkingHours,
      standardWorkingHours: empStandardWorkingHours,
      incentiveAmount: Number(payroll.incentiveAmount),
      bonusAmount: (additionalEarningAmount !== undefined && additionalEarningAmount > 0 && Number(payroll.bonusAmount) === additionalEarningAmount) ? 0 : Number(payroll.bonusAmount),
      commissionAmount: Number(payroll.commissionAmount),
      advanceDeduction,
      loanDeduction,
      holdSalaryDeduction,
      otherDeduction: Number(payroll.otherDeduction || 0),
      pfDeduction: Number(payroll.pfDeduction),
      tdsDeduction,
      missingPunchDays: !isMissingPunchPenaltyActive ? 0 : missingPunchDays,
      lopCalculationMethod: settings.lop_calculation_method,
      overtimeRatePerHour: settings.overtime_rate_per_hour,
      lopBasedOn: settings.lop_based_on,
      suddenLeavePenalty: !isSuddenWaived && Boolean((payroll.employee as any).suddenLeavePenalty),
      unpaidLeaveDaysWithLetter: Math.min(unpaidLeaveDays, unpaidLeaveDaysWithLetter),
      paidLeaveAdjustment: Number((payroll as any).paidLeaveAdjustment || 0),
      holdSalaryReleaseAmount,
      isLopCustomized,
      manualLopDays,
      manualLopAmount,
      additionalEarningAmount,
      additionalEarningName: additionalEarningName || undefined,
      notJoinedDays,
      postExitDays,
      latePenaltyDays,
      suddenLeaveAllowedCount: Number(settings.sudden_leave_allowed_count ?? 3),
    });

    const effectiveShortHours = (payroll as any).isShortHoursCustomized
      ? Number((payroll as any).shortHoursDeduction || 0)
      : ((payroll as any).waiveShortHoursDeduction ? 0 : result.shortHoursDeduction);

    const effectiveLopDeduction = isLopWaived ? 0 : result.lopDeduction;

    // Calculate deductions before TDS to establish net salary basis for TDS
    const deductionsWithoutTds = Math.round(
      (effectiveLopDeduction +
       effectiveShortHours +
       result.holdSalaryDeduction +
       advanceDeduction +
       loanDeduction +
       Number(payroll.otherDeduction || 0) +
       Number(payroll.pfDeduction || 0) +
       customDeductionsTotal) * 100
    ) / 100;

    const netBeforeTds = Math.max(0, result.grossSalary - deductionsWithoutTds);

    let effectiveTdsDeduction = 0;
    if (overrides?.tdsDeduction !== undefined && isTdsCustomized) {
      effectiveTdsDeduction = Math.max(0, Number(overrides.tdsDeduction));
    } else if (isTdsCustomized) {
      effectiveTdsDeduction = Math.max(0, Number((payroll as any).tdsDeduction || 0));
    } else if (
      Boolean((payroll.employee as any).tdsEnabled) ||
      isDefaultTdsDesignation((payroll.employee as any).designation)
    ) {
      if ((payroll.employee as any).tdsMode === 'FIXED') {
        effectiveTdsDeduction = Math.max(0, Math.round(Number((payroll.employee as any).tdsAmount || 0)));
      } else {
        const pct = Number((payroll.employee as any).tdsPercentage ?? 10);
        effectiveTdsDeduction = Math.round(netBeforeTds * (pct / 100));
      }
    } else {
      effectiveTdsDeduction = 0;
    }

    // Re-verify PT deduction: If PT is not applicable, waived, or employee is a Doctor with TDS (> 0),
    // then PT is strictly 0.
    const finalPtDeduction = (isPtWaived || isPtExempt || (isDoctor && effectiveTdsDeduction > 0)) ? 0 : customDeductionsTotal;

    // In payroll registers/table, deduction includes TDS and Net Salary is after TDS.
    // (In salary slips, Net Salary is displayed without TDS deduction, with TDS shown separately below)
    const finalTotalDeduction = Math.round(
      (deductionsWithoutTds + effectiveTdsDeduction) * 100
    ) / 100;

    // Net Salary: =ROUND(grossSalary - totalDeduction, 0) (Excel standard rounding)
    const finalNetSalary = Math.max(0, excelRound(result.grossSalary - finalTotalDeduction, 0));

    // Update payroll record
    try {
      await (prisma.monthlyPayroll.update as any)({
        where: { id: payrollId },
        data: {
          presentDays: payablePresentDays,
          paidLeaveDays: result.paidLeaveDays || 0,
          unpaidLeaveDays: result.unpaidLeaveDays || 0,
          lopDays: result.lopDays,
          latePenaltyDays,
          latePenaltyDeduction,
          ptDeduction: finalPtDeduction,
          weeklyOffs: result.weeklyOffs,
          holidays: result.holidays,
          overtimeHours: result.overtimeAmount > 0 ? totalOvertimeHoursDecimal : 0,
          shortWorkingHours: result.shortWorkingHours,
          totalWorkingHours: totalWorkingHoursHHMM,
          sandwichedDays,
          missingPunchDays,
          basicSalary: result.basicSalary,
          hra: result.hra,
          conveyance: result.conveyance,
          otherAllowance: result.otherAllowance,
          overtimeAmount: result.overtimeAmount,
          grossSalary: result.grossSalary,
          lopDeduction: effectiveLopDeduction,
          isLopCustomized,
          manualLopDays: manualLopDays ?? null,
          manualLopAmount: manualLopAmount ?? null,
          additionalEarningAmount: additionalEarningAmount || 0,
          additionalEarningName: additionalEarningName || null,
          shortHoursDeduction: effectiveShortHours,
          holdSalaryDeduction: result.holdSalaryDeduction,
          isHoldSalaryCustomized: isHoldSalaryCustomized,
          holdSalaryReleaseAmount: result.holdSalaryReleaseAmount || 0,
          advanceDeduction: result.advanceDeduction,
          loanDeduction: result.loanDeduction,
          otherDeduction: Number(payroll.otherDeduction || 0),
          tdsDeduction: effectiveTdsDeduction,
          isTdsCustomized: isTdsCustomized,
          totalDeduction: finalTotalDeduction,
          netSalary: finalNetSalary,
          status: 'CALCULATED',
        },
      });
    } catch (updateErr) {
      await (prisma.monthlyPayroll.update as any)({
        where: { id: payrollId },
        data: {
          presentDays: payablePresentDays,
          paidLeaveDays: result.paidLeaveDays,
          unpaidLeaveDays: result.unpaidLeaveDays,
          lopDays: result.lopDays,
          latePenaltyDays,
          latePenaltyDeduction,
          ptDeduction: finalPtDeduction,
          weeklyOffs: result.weeklyOffs,
          holidays: result.holidays,
          overtimeHours: result.overtimeAmount > 0 ? totalOvertimeHoursDecimal : 0,
          shortWorkingHours: result.shortWorkingHours,
          totalWorkingHours: totalWorkingHoursHHMM,
          sandwichedDays,
          missingPunchDays,
          basicSalary: result.basicSalary,
          hra: result.hra,
          conveyance: result.conveyance,
          otherAllowance: result.otherAllowance,
          overtimeAmount: result.overtimeAmount,
          grossSalary: result.grossSalary,
          lopDeduction: effectiveLopDeduction,
          shortHoursDeduction: effectiveShortHours,
          holdSalaryDeduction: result.holdSalaryDeduction,
          isHoldSalaryCustomized: isHoldSalaryCustomized,
          holdSalaryReleaseAmount: (result.holdSalaryReleaseAmount || 0) as any,
          advanceDeduction: result.advanceDeduction,
          loanDeduction: result.loanDeduction,
          otherDeduction: Number(payroll.otherDeduction || 0),
          tdsDeduction: effectiveTdsDeduction,
          totalDeduction: finalTotalDeduction,
          netSalary: finalNetSalary,
          status: 'CALCULATED',
        },
      });
    }

    await prisma.$executeRawUnsafe(
      'UPDATE monthly_payroll SET suddenLeavePenaltyDays = ?, suddenLeavePenaltyDeduction = ?, waiveLatePenaltyDeduction = ?, waiveSuddenLeaveDeduction = ?, waiveLopDeduction = ?, waivePtDeduction = ?, waiveMissingPunchDeduction = ?, isTdsCustomized = ?, isHoldSalaryCustomized = ?, holdSalaryDeduction = ? WHERE id = ?',
      isSuddenWaived ? 0 : (result.suddenLeavePenaltyDays || 0),
      isSuddenWaived ? 0 : (result.suddenLeavePenaltyDeduction || 0),
      isLateWaived ? 1 : 0,
      isSuddenWaived ? 1 : 0,
      isLopWaived ? 1 : 0,
      isPtWaived ? 1 : 0,
      isMissingPunchWaived ? 1 : 0,
      isTdsCustomized ? 1 : 0,
      isHoldSalaryCustomized ? 1 : 0,
      result.holdSalaryDeduction,
      payrollId
    );

    // Update advance deductions
    for (const advance of payroll.employee.advances) {
      const installment = Math.min(
        Number(advance.monthlyInstallment),
        Number(advance.remainingAmount)
      );
      const newDeducted = Number(advance.deductedAmount) + installment;
      const newRemaining = Number(advance.totalAmount) - newDeducted;

      await prisma.employeeAdvance.update({
        where: { id: advance.id },
        data: {
          deductedAmount: newDeducted,
          remainingAmount: Math.max(0, newRemaining),
          status: newRemaining <= 0 ? 'COMPLETED' : 'ACTIVE',
        },
      });
    }

    safeRevalidatePath('/dashboard/payroll');
    return { success: true, message: 'Payroll calculated successfully' };
  } catch (error) {
    console.error('Calculate payroll error:', error);
    const msg = error instanceof Error ? error.message : String(error);
    return { success: false, message: `Failed to calculate payroll: ${msg}` };
  }
}

export async function calculateEmployeePayroll(payrollId: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'payroll.calculate')) {
    return { success: false, message: 'Permission denied: Payroll calculation access required.' };
  }
  return calculateEmployeePayrollInternal(payrollId);
}

// ============================================================
// Calculate All Payrolls for a Month
// ============================================================

export async function calculateAllPayrollsInternal(month: number, year: number): Promise<ActionResult> {
  try {
    await ensureDatabaseSchemaSynced();
    const payrolls = await prisma.monthlyPayroll.findMany({
      where: {
        month,
        year,
        employee: {
          status: 'ACTIVE',
        },
      },
    });

    let calculated = 0;
    let errors = 0;

    const BATCH_SIZE = 10;
    for (let i = 0; i < payrolls.length; i += BATCH_SIZE) {
      const chunk = payrolls.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        chunk.map((payroll) => calculateEmployeePayrollInternal(payroll.id))
      );
      for (const result of results) {
        if (result.success) calculated++;
        else errors++;
      }
    }

    return {
      success: true,
      message: `${calculated} payrolls calculated, ${errors} errors`,
    };
  } catch (error) {
    console.error('Calculate all payrolls error:', error);
    return { success: false, message: 'Failed to calculate payrolls' };
  }
}

export async function calculateAllPayrolls(month: number, year: number): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  return calculateAllPayrollsInternal(month, year);
}

// ============================================================
// Approve / Finalize Payroll
// ============================================================

export async function approvePayroll(payrollId: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'payroll.finalize')) {
    return { success: false, message: 'Permission denied: Payroll approval access required.' };
  }

  try {
    const payroll = await prisma.monthlyPayroll.findUnique({
      where: { id: payrollId },
      include: { employee: true },
    });
    if (!payroll) return { success: false, message: 'Payroll not found' };

    await prisma.monthlyPayroll.update({
      where: { id: payrollId },
      data: {
        status: 'APPROVED',
        approvedBy: session.user.name,
        approvedAt: new Date(),
      },
    });

    await createAuditLog({
      userId: session.user.id,
      userName: formatUserIdentity(session.user),
      action: 'APPROVE',
      entity: 'Payroll',
      entityId: payrollId,
      oldValue: { status: payroll.status },
      newValue: {
        status: 'APPROVED',
        employee: payroll.employee.name,
        employeeId: payroll.employee.employeeId,
        month: payroll.month,
        year: payroll.year,
        netSalary: Number(payroll.netSalary),
      },
      reason: `Approved payroll for ${payroll.employee.name} (${payroll.employee.employeeId}) for ${payroll.month}/${payroll.year} · Net: ₹${Number(payroll.netSalary).toLocaleString('en-IN')}`,
    });

    revalidatePath('/dashboard/payroll');
    return { success: true, message: 'Payroll approved' };
  } catch (error) {
    console.error('Approve payroll error:', error);
    return { success: false, message: 'Failed to approve payroll' };
  }
}

export async function finalizePayroll(payrollId: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'payroll.finalize')) {
    return { success: false, message: 'Permission denied: Payroll finalization access required.' };
  }

  try {
    const payroll = await prisma.monthlyPayroll.findUnique({
      where: { id: payrollId },
      include: { employee: true },
    });
    if (!payroll) return { success: false, message: 'Payroll not found' };

    await prisma.monthlyPayroll.update({
      where: { id: payrollId },
      data: {
        status: 'FINALIZED',
        finalizedBy: session.user.name,
        finalizedAt: new Date(),
      },
    });

    await createAuditLog({
      userId: session.user.id,
      userName: formatUserIdentity(session.user),
      action: 'FINALIZE',
      entity: 'Payroll',
      entityId: payrollId,
      oldValue: { status: payroll.status },
      newValue: {
        status: 'FINALIZED',
        employee: payroll.employee.name,
        employeeId: payroll.employee.employeeId,
        month: payroll.month,
        year: payroll.year,
        netSalary: Number(payroll.netSalary),
      },
      reason: `Finalized payroll lock for ${payroll.employee.name} (${payroll.employee.employeeId}) for ${payroll.month}/${payroll.year} · Net: ₹${Number(payroll.netSalary).toLocaleString('en-IN')}`,
    });

    revalidatePath('/dashboard/payroll');
    return { success: true, message: 'Payroll finalized' };
  } catch (error) {
    console.error('Finalize payroll error:', error);
    return { success: false, message: 'Failed to finalize payroll' };
  }
}

export async function reopenPayroll(payrollId: string, reason: string): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
    return { success: false, message: 'Only Super Admin can reopen finalized payroll' };
  }

  if (!reason) return { success: false, message: 'Reason is required to reopen payroll' };

  try {
    const payroll = await prisma.monthlyPayroll.findUnique({
      where: { id: payrollId },
      include: { employee: true },
    });
    if (!payroll) return { success: false, message: 'Payroll not found' };

    await prisma.monthlyPayroll.update({
      where: { id: payrollId },
      data: { status: 'DRAFT' },
    });

    await createAuditLog({
      userId: session.user.id,
      userName: formatUserIdentity(session.user),
      action: 'REOPEN',
      entity: 'Payroll',
      entityId: payrollId,
      oldValue: {
        status: payroll.status,
        employee: payroll.employee.name,
        month: payroll.month,
        year: payroll.year,
      },
      newValue: { status: 'DRAFT' },
      reason: `Reopened finalized payroll for ${payroll.employee.name} (${payroll.month}/${payroll.year}) · Reason: ${reason}`,
    });

    revalidatePath('/dashboard/payroll');
    return { success: true, message: 'Payroll reopened' };
  } catch (error) {
    console.error('Reopen payroll error:', error);
    return { success: false, message: 'Failed to reopen payroll' };
  }
}

// ============================================================
// Update Payroll Extras (incentive, deductions)
// ============================================================

export async function updatePayrollExtras(
  payrollId: string,
  formData: FormData
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    const payroll = await prisma.monthlyPayroll.findUnique({ where: { id: payrollId } });
    if (!payroll) return { success: false, message: 'Payroll not found' };
    if (payroll.status === 'FINALIZED' || payroll.status === 'SALARY_SLIP_GENERATED') {
      return { success: false, message: 'Cannot modify finalized payroll' };
    }

    const raw = Object.fromEntries(formData.entries());

    await prisma.monthlyPayroll.update({
      where: { id: payrollId },
      data: {
        incentiveAmount: parseFloat(raw.incentiveAmount as string) || 0,
        incentiveReason: raw.incentiveReason as string || null,
        bonusAmount: parseFloat(raw.bonusAmount as string) || 0,
        bonusReason: raw.bonusReason as string || null,
        otherDeduction: parseFloat(raw.otherDeduction as string) || 0,
        otherDeductionNote: raw.otherDeductionNote as string || null,
        commissionAmount: parseFloat(raw.commissionAmount as string) || 0,
      },
    });

    await createAuditLog({
      userId: session.user.id,
      userName: session.user.name,
      action: 'UPDATE',
      entity: 'PayrollExtras',
      entityId: payrollId,
      newValue: raw,
    });

    revalidatePath('/dashboard/payroll');
    return { success: true, message: 'Payroll extras updated. Recalculate to apply changes.' };
  } catch (error) {
    console.error('Update payroll extras error:', error);
    return { success: false, message: 'Failed to update payroll extras' };
  }
}

// ============================================================
// Update Payroll Deductions
// ============================================================

export async function updatePayrollDeductions(
  payrollId: string,
  data: {
    otherDeduction: number;
    otherDeductionNote?: string;
    advanceDeduction: number;
    pfDeduction: number;
    tdsDeduction?: number;
    paidLeaveAdjustment?: number;
    holdSalaryDeduction?: number;
    holdSalaryReleaseAmount?: number;
    holdSalaryReleaseReason?: string;
    encashRemainingLeaves?: boolean;
    waiveShortHoursDeduction?: boolean;
    shortHoursDeduction?: number;
    isShortHoursCustomized?: boolean;
    isTdsCustomized?: boolean;
    waiveLatePenaltyDeduction?: boolean;
    waiveSuddenLeaveDeduction?: boolean;
    waiveLopDeduction?: boolean;
    waivePtDeduction?: boolean;
    waiveMissingPunchDeduction?: boolean;
    isLopCustomized?: boolean;
    manualLopDays?: number;
    manualLopAmount?: number;
    additionalEarningAmount?: number;
    additionalEarningName?: string;
    waiveMissingPunchReason?: string;
    waiveLatePenaltyReason?: string;
    waiveSuddenLeaveReason?: string;
    waiveShortHoursReason?: string;
    waiveLopReason?: string;
    waivePtReason?: string;
    isHoldSalaryCustomized?: boolean;
  }
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    const payroll = await prisma.monthlyPayroll.findUnique({
      where: { id: payrollId },
      include: { employee: true },
    });
    if (!payroll) return { success: false, message: 'Payroll record not found' };

    const paidLeaveAdjustment = Math.max(0, Number(data.paidLeaveAdjustment || 0));
    const holdSalaryDeduction = data.holdSalaryDeduction !== undefined ? Math.max(0, Number(data.holdSalaryDeduction)) : Number((payroll as any).holdSalaryDeduction || 0);
    const isHoldSalaryCustomized = data.isHoldSalaryCustomized !== undefined
      ? Boolean(data.isHoldSalaryCustomized)
      : (data.holdSalaryDeduction !== undefined ? true : Boolean((payroll as any).isHoldSalaryCustomized));
    const holdSalaryReleaseAmount = data.holdSalaryReleaseAmount !== undefined ? Math.max(0, Number(data.holdSalaryReleaseAmount)) : Number((payroll as any).holdSalaryReleaseAmount || 0);
    const holdSalaryReleaseReason = data.holdSalaryReleaseReason !== undefined ? data.holdSalaryReleaseReason : (payroll as any).holdSalaryReleaseReason;
    const waiveShortHoursDeduction = data.waiveShortHoursDeduction !== undefined ? Boolean(data.waiveShortHoursDeduction) : Boolean((payroll as any).waiveShortHoursDeduction || false);
    const isShortHoursCustomized = data.isShortHoursCustomized !== undefined ? Boolean(data.isShortHoursCustomized) : Boolean((payroll as any).isShortHoursCustomized || false);
    const shortHoursDeduction = data.shortHoursDeduction !== undefined ? Math.max(0, Number(data.shortHoursDeduction)) : Number((payroll as any).shortHoursDeduction || 0);
    const waiveLatePenaltyDeduction = data.waiveLatePenaltyDeduction !== undefined ? Boolean(data.waiveLatePenaltyDeduction) : undefined;
    const waiveSuddenLeaveDeduction = data.waiveSuddenLeaveDeduction !== undefined ? Boolean(data.waiveSuddenLeaveDeduction) : undefined;
    const waiveLopDeduction = data.waiveLopDeduction !== undefined ? Boolean(data.waiveLopDeduction) : undefined;
    const waivePtDeduction = data.waivePtDeduction !== undefined ? Boolean(data.waivePtDeduction) : undefined;
    const waiveMissingPunchDeduction = data.waiveMissingPunchDeduction !== undefined ? Boolean(data.waiveMissingPunchDeduction) : undefined;
    const isLopCustomized = data.isLopCustomized !== undefined ? Boolean(data.isLopCustomized) : undefined;
    const manualLopDays = data.manualLopDays !== undefined ? Math.max(0, Number(data.manualLopDays)) : undefined;
    const manualLopAmount = data.manualLopAmount !== undefined ? Math.max(0, Number(data.manualLopAmount)) : undefined;
    const additionalEarningAmount = data.additionalEarningAmount !== undefined ? Math.max(0, Number(data.additionalEarningAmount)) : undefined;
    const additionalEarningName = data.additionalEarningName !== undefined ? data.additionalEarningName : undefined;
    const waiveMissingPunchReason = data.waiveMissingPunchReason !== undefined ? data.waiveMissingPunchReason : undefined;
    const waiveLatePenaltyReason = data.waiveLatePenaltyReason !== undefined ? data.waiveLatePenaltyReason : undefined;
    const waiveSuddenLeaveReason = data.waiveSuddenLeaveReason !== undefined ? data.waiveSuddenLeaveReason : undefined;
    const waiveShortHoursReason = data.waiveShortHoursReason !== undefined ? data.waiveShortHoursReason : undefined;
    const waiveLopReason = data.waiveLopReason !== undefined ? data.waiveLopReason : undefined;
    const waivePtReason = data.waivePtReason !== undefined ? data.waivePtReason : undefined;
    const loanDeduction = Number(payroll.loanDeduction || 0);
    const otherDeduction = Math.max(0, Number(data.otherDeduction || 0));
    const advanceDeduction = Math.max(0, Number(data.advanceDeduction || 0));
    const pfDeduction = Math.max(0, Number(data.pfDeduction || 0));
    const tdsDeduction = Math.max(0, Number(data.tdsDeduction || 0));

    // Handle 1-Year Paid Leave Encashment if requested
    if (data.encashRemainingLeaves) {
      const leaveInfo = await getPaidLeaveBalance(payroll.employeeId, payroll.year, payroll.month, payrollId);
      if (leaveInfo.is1YearCompleted && leaveInfo.encashmentAmount > 0) {
        await prisma.monthlyPayroll.update({
          where: { id: payrollId },
          data: {
            bonusAmount: leaveInfo.encashmentAmount,
            bonusReason: `1-Year Paid Leave Encashment (${leaveInfo.remainingAnnual} days)`,
          },
        });
      }
    }

    // Save paidLeaveAdjustment, holdSalaryDeduction & other deduction edits
    try {
      await (prisma.monthlyPayroll.update as any)({
        where: { id: payrollId },
        data: {
          paidLeaveAdjustment,
          holdSalaryDeduction,
          isHoldSalaryCustomized,
          holdSalaryReleaseAmount,
          holdSalaryReleaseReason,
          waiveShortHoursDeduction,
          shortHoursDeduction,
          isShortHoursCustomized,
          otherDeduction,
          otherDeductionNote: data.otherDeductionNote || null,
          advanceDeduction,
          pfDeduction,
          tdsDeduction,
          isTdsCustomized: data.isTdsCustomized !== undefined ? Boolean(data.isTdsCustomized) : false,
          ...(isLopCustomized !== undefined ? { isLopCustomized } : {}),
          ...(manualLopDays !== undefined ? { manualLopDays } : {}),
          ...(manualLopAmount !== undefined ? { manualLopAmount } : {}),
          ...(additionalEarningAmount !== undefined ? {
            additionalEarningAmount,
            additionalEarningName: additionalEarningName || null,
            bonusAmount: 0,
            bonusReason: null,
          } : {}),
        },
      });
    } catch (e) {
      console.warn('Prisma update fallback to raw SQL in updatePayrollDeductions:', e);
      await prisma.$executeRawUnsafe(
        `UPDATE monthly_payroll SET 
          paidLeaveAdjustment = ?,
          holdSalaryDeduction = ?,
          isHoldSalaryCustomized = ?,
          holdSalaryReleaseAmount = ?,
          holdSalaryReleaseReason = ?,
          waiveShortHoursDeduction = ?,
          shortHoursDeduction = ?,
          isShortHoursCustomized = ?,
          otherDeduction = ?,
          otherDeductionNote = ?,
          advanceDeduction = ?,
          pfDeduction = ?,
          tdsDeduction = ?,
          isTdsCustomized = ?
         WHERE id = ?`,
        paidLeaveAdjustment,
        holdSalaryDeduction,
        isHoldSalaryCustomized ? 1 : 0,
        holdSalaryReleaseAmount,
        holdSalaryReleaseReason || null,
        waiveShortHoursDeduction ? 1 : 0,
        shortHoursDeduction,
        isShortHoursCustomized ? 1 : 0,
        otherDeduction,
        data.otherDeductionNote || null,
        advanceDeduction,
        pfDeduction,
        tdsDeduction,
        (data.isTdsCustomized !== undefined ? Boolean(data.isTdsCustomized) : false) ? 1 : 0,
        payrollId
      );
    }

    if (waiveLatePenaltyDeduction !== undefined || waiveSuddenLeaveDeduction !== undefined || waiveLopDeduction !== undefined || waivePtDeduction !== undefined || waiveMissingPunchDeduction !== undefined || isLopCustomized !== undefined || manualLopDays !== undefined || manualLopAmount !== undefined || additionalEarningAmount !== undefined) {
      await prisma.$executeRawUnsafe(
        `UPDATE monthly_payroll SET 
          waiveLatePenaltyDeduction = COALESCE(?, waiveLatePenaltyDeduction),
          waiveSuddenLeaveDeduction = COALESCE(?, waiveSuddenLeaveDeduction),
          waiveLopDeduction = COALESCE(?, waiveLopDeduction),
          waivePtDeduction = COALESCE(?, waivePtDeduction),
          waiveMissingPunchDeduction = COALESCE(?, waiveMissingPunchDeduction),
          isLopCustomized = COALESCE(?, isLopCustomized),
          manualLopDays = COALESCE(?, manualLopDays),
          manualLopAmount = COALESCE(?, manualLopAmount),
          additionalEarningAmount = COALESCE(?, additionalEarningAmount),
          additionalEarningName = COALESCE(?, additionalEarningName),
          bonusAmount = CASE WHEN ? IS NOT NULL THEN 0 ELSE bonusAmount END,
          bonusReason = CASE WHEN ? IS NOT NULL THEN NULL ELSE bonusReason END
         WHERE id = ?`,
        waiveLatePenaltyDeduction !== undefined ? (waiveLatePenaltyDeduction ? 1 : 0) : null,
        waiveSuddenLeaveDeduction !== undefined ? (waiveSuddenLeaveDeduction ? 1 : 0) : null,
        waiveLopDeduction !== undefined ? (waiveLopDeduction ? 1 : 0) : null,
        waivePtDeduction !== undefined ? (waivePtDeduction ? 1 : 0) : null,
        waiveMissingPunchDeduction !== undefined ? (waiveMissingPunchDeduction ? 1 : 0) : null,
        isLopCustomized !== undefined ? (isLopCustomized ? 1 : 0) : null,
        manualLopDays !== undefined ? manualLopDays : null,
        manualLopAmount !== undefined ? manualLopAmount : null,
        additionalEarningAmount !== undefined ? additionalEarningAmount : null,
        additionalEarningName !== undefined ? additionalEarningName : null,
        additionalEarningAmount !== undefined ? additionalEarningAmount : null,
        additionalEarningName !== undefined ? additionalEarningName : null,
        payrollId
      );
    } else if (false) {
      await prisma.$executeRawUnsafe(
        `UPDATE monthly_payroll SET `,
        waiveLatePenaltyDeduction !== undefined ? (waiveLatePenaltyDeduction ? 1 : 0) : null,
        waiveSuddenLeaveDeduction !== undefined ? (waiveSuddenLeaveDeduction ? 1 : 0) : null,
        waiveLopDeduction !== undefined ? (waiveLopDeduction ? 1 : 0) : null,
        waivePtDeduction !== undefined ? (waivePtDeduction ? 1 : 0) : null,
        waiveMissingPunchDeduction !== undefined ? (waiveMissingPunchDeduction ? 1 : 0) : null,
        payrollId
      );
    }

    // If hold salary is released in this payroll, update Employee balance and status
    if (holdSalaryReleaseAmount > 0) {
      await (prisma.employee.update as any)({
        where: { id: payroll.employeeId },
        data: {
          heldSalaryBalance: 0,
          holdSalaryStatus: 'RELEASED',
          holdSalaryReleasedAt: new Date(),
          holdSalaryReleaseNotes: holdSalaryReleaseReason || 'Released in monthly payroll',
        },
      });
    }

    // Trigger recalculation so the new adjustments are reflected in lopDeduction/grossSalary/totalDeduction/netSalary
    const isTdsCustomized = data.isTdsCustomized !== undefined ? Boolean(data.isTdsCustomized) : false;
    const recalcResult = await calculateEmployeePayrollInternal(payrollId, {
      advanceDeduction,
      loanDeduction,
      holdSalaryDeduction,
      isHoldSalaryCustomized,
      tdsDeduction: isTdsCustomized ? tdsDeduction : undefined,
      isTdsCustomized,
      waiveLatePenaltyDeduction,
      waiveSuddenLeaveDeduction,
      waiveLopDeduction,
      waivePtDeduction,
      waiveMissingPunchDeduction,
      isLopCustomized,
      manualLopDays,
      manualLopAmount,
      additionalEarningAmount,
      additionalEarningName,
    });
    if (!recalcResult.success) {
      return { success: false, message: 'Saved but recalculation failed: ' + recalcResult.message };
    }

    const oldValues = {
      employee: payroll.employee.name,
      paidLeaveAdjustment: Number(payroll.paidLeaveAdjustment || 0),
      otherDeduction: Number(payroll.otherDeduction || 0),
      advanceDeduction: Number(payroll.advanceDeduction || 0),
      loanDeduction: Number((payroll as any).loanDeduction || 0),
      pfDeduction: Number(payroll.pfDeduction || 0),
      tdsDeduction: Number((payroll as any).tdsDeduction || 0),
      holdSalaryDeduction: Number((payroll as any).holdSalaryDeduction || 0),
      holdSalaryReleaseAmount: Number((payroll as any).holdSalaryReleaseAmount || 0),
      shortHoursDeduction: Number((payroll as any).shortHoursDeduction || 0),
      waiveLatePenaltyDeduction: Boolean((payroll as any).waiveLatePenaltyDeduction),
      waiveSuddenLeaveDeduction: Boolean((payroll as any).waiveSuddenLeaveDeduction),
      waiveLopDeduction: Boolean((payroll as any).waiveLopDeduction),
      waivePtDeduction: Boolean((payroll as any).waivePtDeduction),
      waiveMissingPunchDeduction: Boolean((payroll as any).waiveMissingPunchDeduction),
    };

    const newValues = {
      employee: payroll.employee.name,
      paidLeaveAdjustment: Number(paidLeaveAdjustment || 0),
      otherDeduction: Number(otherDeduction || 0),
      advanceDeduction: Number(advanceDeduction || 0),
      loanDeduction: Number(loanDeduction || 0),
      pfDeduction: Number(pfDeduction || 0),
      tdsDeduction: Number(tdsDeduction || 0),
      holdSalaryDeduction: Number(holdSalaryDeduction || 0),
      holdSalaryReleaseAmount: Number(holdSalaryReleaseAmount || 0),
      shortHoursDeduction: Number(shortHoursDeduction || 0),
      waiveLatePenaltyDeduction: Boolean(waiveLatePenaltyDeduction),
      waiveSuddenLeaveDeduction: Boolean(waiveSuddenLeaveDeduction),
      waiveLopDeduction: Boolean(waiveLopDeduction),
      waivePtDeduction: Boolean(waivePtDeduction),
      waiveMissingPunchDeduction: Boolean(waiveMissingPunchDeduction),
    };

    const { oldValue, newValue, changedKeys } = getChangedFields(oldValues, newValues);
    const summaryText = changedKeys.length > 0
      ? `Modified ${changedKeys.slice(0, 4).join(', ')}${changedKeys.length > 4 ? ` +${changedKeys.length - 4} more` : ''}`
      : 'Deductions saved';

    await createAuditLog({
      userId: session.user.id,
      userName: formatUserIdentity(session.user),
      action: 'UPDATE',
      entity: 'PayrollDeductions',
      entityId: payrollId,
      oldValue: Object.keys(oldValue).length > 0 ? oldValue : { employee: payroll.employee.name, month: `${payroll.month}/${payroll.year}` },
      newValue: Object.keys(newValue).length > 0 ? newValue : { employee: payroll.employee.name, month: `${payroll.month}/${payroll.year}` },
      reason: `Updated deductions for ${payroll.employee.name} (${payroll.month}/${payroll.year}): ${summaryText}`,
    });

    revalidatePath('/dashboard/payroll');
    return { success: true, message: 'Deductions and adjustments updated, payroll recalculated' };
  } catch (error) {
    console.error('Update payroll deductions error:', error);
    const msg = error instanceof Error ? error.message : String(error);
    return { success: false, message: `Failed to update deductions: ${msg}` };
  }
}

// ============================================================
// Paid Leave Balance — 6 per year, 1 per 2-month period
// ============================================================

export interface PaidLeaveBalanceInfo {
  annualTotal: number;        // Total leaves for current block (0 for M1-6, 3 for M7-12, 6 after 1 yr)
  usedThisYear: number;       // total leaves used this block/year (including opening leaves availed)
  payrollUsedThisYear?: number; // leaves adjusted specifically through this software's payrolls
  openingPaidLeavesUsed?: number; // leaves availed prior to software setup
  remainingAnnual: number;    // annualTotal - usedThisYear
  usedInPeriod: number;       // leaves used in current block
  usedInFirst6Months: number; // paid leaves used during first 6 months from joiningDate
  tenureMonths: number;       // completed months since joiningDate
  blockNumber: number;        // 0 (months 1-6), 1 (months 7-12), 2 (1+ years)
  unlocked6MonthBonus: boolean; // true if tenureMonths >= 6
  is1YearCompleted: boolean;   // true if tenureMonths >= 12
  encashmentAmount: number;    // remaining unused leaves (up to 6) * (basicSalary / 30)
  maxForThisMonth: number;    // max leaves allowed in current month (0 in M1-6, up to 3 in M7-12, up to 6 after 1 yr)
  periodLabel: string;        // e.g. "Months 1–6 (Probation)", "Months 7–12 (3 Eligible)", "12+ Months (All 6 Eligible)"
  eligible3FromLabel?: string; // e.g. "Feb 2027" (when 6 months complete)
  eligible6FromLabel?: string; // e.g. "Aug 2027" (when 12 months complete)
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function formatMonthOffsetLabel(baseYear: number, baseMonth1To12: number, addMonths: number): string {
  const totalMonths = baseYear * 12 + (baseMonth1To12 - 1) + addMonths;
  const y = Math.floor(totalMonths / 12);
  const mIdx = ((totalMonths % 12) + 12) % 12;
  return `${SHORT_MONTHS[mIdx]} ${y}`;
}

export async function getPaidLeaveBalance(
  employeeId: string,
  year: number,
  month: number,
  currentPayrollId: string
): Promise<PaidLeaveBalanceInfo> {
  // Fetch employee details (joiningDate and basicSalary)
  const employee = await prisma.employee.findUnique({
    where: { id: employeeId },
    select: {
      joiningDate: true,
      salaryStructures: {
        where: { isActive: true },
        take: 1,
        select: { basicSalary: true },
      },
    },
  });

  const basicSalary = Number(employee?.salaryStructures[0]?.basicSalary || 0);
  const joiningDate = employee?.joiningDate ? new Date(employee.joiningDate) : null;
  const openingPaidLeavesUsed = await getEmployeeOpeningPaidLeavesUsed(employeeId);

  // Fetch all payroll records for this employee across years
  const allPayrolls = await (prisma.monthlyPayroll.findMany as any)({
    where: { employeeId },
    select: { id: true, month: true, year: true, paidLeaveAdjustment: true },
  });

  let tenureMonths = 12; // default to 12 if joiningDate is missing
  let usedInFirst6Months = 0;

  if (joiningDate) {
    const jYear = joiningDate.getUTCFullYear();
    const jMonth = joiningDate.getUTCMonth() + 1; // 1-12

    // Completed tenure months up to target payroll period (year, month)
    tenureMonths = (year - jYear) * 12 + (month - jMonth);
    if (tenureMonths < 0) tenureMonths = 0;

    const startMonthAbs = jYear * 12 + jMonth;
    const first6EndAbs = startMonthAbs + 5; // 6 months inclusive (e.g. Month 1 to 6)

    usedInFirst6Months = allPayrolls
      .filter((p: any) => {
        if (p.id === currentPayrollId) return false;
        const pAbs = p.year * 12 + p.month;
        return pAbs >= startMonthAbs && pAbs <= first6EndAbs;
      })
      .reduce((sum: number, p: any) => sum + Number(p.paidLeaveAdjustment || 0), 0);
  }

  const annualTotal = 6;
  const unlocked6MonthBonus = tenureMonths >= 6;
  const is1YearCompleted = tenureMonths >= 12;

  const empYearIndex = Math.floor(tenureMonths / 12);
  const jYear = joiningDate ? joiningDate.getUTCFullYear() : year;
  const jMonth = joiningDate ? joiningDate.getUTCMonth() + 1 : 1;

  const currentEmpYearStartAbs = jYear * 12 + jMonth + empYearIndex * 12;
  const currentEmpYearEndAbs = currentEmpYearStartAbs + 11;

  const payrollUsedThisYear = allPayrolls
    .filter((p: any) => {
      if (p.id === currentPayrollId) return false;
      const pAbs = p.year * 12 + p.month;
      return pAbs >= currentEmpYearStartAbs && pAbs <= currentEmpYearEndAbs;
    })
    .reduce((sum: number, p: any) => sum + Number(p.paidLeaveAdjustment || 0), 0);

  const usedThisYear = payrollUsedThisYear + openingPaidLeavesUsed;
  const eligibleQuota = tenureMonths < 6 ? 0 : (tenureMonths < 12 ? 3 : 6);
  const remainingAnnual = Math.max(0, eligibleQuota - usedThisYear);

  let blockNumber = 0;
  let periodLabel = 'Months 1–6 (Probation)';
  let maxForThisMonth = 0;

  if (tenureMonths < 6) {
    // Block 0: Probation (Months 1–6) — 0 leaves eligible
    blockNumber = 0;
    periodLabel = 'Months 1–6 (Probation)';
    maxForThisMonth = 0;
  } else if (tenureMonths >= 6 && tenureMonths < 12) {
    // Block 1: Months 7–12 — first 3 paid leaves eligible (remaining 3 unlock after 12 months)
    blockNumber = 1;
    periodLabel = 'Months 7–12 (3 Eligible)';
    maxForThisMonth = remainingAnnual;
  } else {
    // Block 2+: 12+ Months Completed — all 6 paid leaves eligible
    blockNumber = 2;
    periodLabel = '12+ Months (All 6 Eligible)';
    maxForThisMonth = remainingAnnual;
  }

  // Rule: 1-Year Completed -> Remaining paid leave value (up to 6 days) encashed to salary
  const perDaySalary = basicSalary > 0 ? (basicSalary / 30) : 0;
  const encashmentAmount = is1YearCompleted && remainingAnnual > 0
    ? Math.round(remainingAnnual * perDaySalary * 100) / 100
    : 0;

  const eligible3FromLabel = joiningDate ? formatMonthOffsetLabel(jYear, jMonth, 6) : undefined;
  const eligible6FromLabel = joiningDate ? formatMonthOffsetLabel(jYear, jMonth, 12) : undefined;

  return {
    annualTotal,
    usedThisYear,
    payrollUsedThisYear,
    openingPaidLeavesUsed,
    remainingAnnual,
    usedInPeriod: usedThisYear,
    usedInFirst6Months,
    tenureMonths,
    blockNumber,
    unlocked6MonthBonus,
    is1YearCompleted,
    encashmentAmount,
    maxForThisMonth,
    periodLabel,
    eligible3FromLabel,
    eligible6FromLabel,
  };
}

// ============================================================
// Get Payroll Data
// ============================================================

export async function getPayrollData(month: number, year: number) {
  const payrolls = await prisma.monthlyPayroll.findMany({
    where: {
      month,
      year,
      employee: {
        status: 'ACTIVE',
      },
    },
    include: {
      employee: {
        select: {
          employeeId: true,
          name: true,
          designation: true,
          department: true,
          joiningDate: true,
          status: true,
          strictLateRule: true,
          lateThresholdMinutes: true,
          openingPaidLeavesUsed: true,
          bankName: true,
          accountNumber: true,
          ifscCode: true,
          panNumber: true,
          accountHolderName: true,
          tdsEnabled: true,
          tdsPercentage: true,
          tdsMode: true,
          tdsAmount: true,
          ptApplicable: true,
          missingPunchPenalty: true,
          sandwichRule: true,
        },
      },
      salarySlip: true,
    },
    orderBy: { employee: { name: 'asc' } },
  });

  if (payrolls.length > 0) {
    const empIds = payrolls.map((p) => p.employeeId);
    const startDate = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0));
    const endDate = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

    // Fetch settings, late records, absent counts, raw penalty/waiver flags, and leave history in ONE parallel batch
    const [settings, lateRecords, absentGroups, rawPenalties, allPayrolls] = await Promise.all([
      getPayrollSettings().catch(() => null),
      prisma.attendanceDaily.findMany({
        where: {
          employeeId: { in: empIds },
          date: { gte: startDate, lte: endDate },
          lateMinutes: { gt: 0 },
          status: { in: ['PRESENT', 'WORK_FROM_HOME', 'ON_DUTY', 'HALF_DAY', 'MISSING_PUNCH'] },
        },
        select: {
          employeeId: true,
          lateMinutes: true,
          date: true,
          remarks: true,
        },
        orderBy: { date: 'asc' },
      }).catch((err) => {
        console.warn('Could not query late attendance counts:', err);
        return [];
      }),
      prisma.attendanceDaily.groupBy({
        by: ['employeeId'],
        where: {
          employeeId: { in: empIds },
          date: { gte: startDate, lte: endDate },
          status: 'ABSENT',
        },
        _count: { _all: true },
      }).catch(() => []),
      prisma.$queryRaw<any[]>`
        SELECT id, suddenLeavePenaltyDays, suddenLeavePenaltyDeduction, waiveLatePenaltyDeduction, waiveSuddenLeaveDeduction, waiveLopDeduction, waivePtDeduction, waiveMissingPunchDeduction, isTdsCustomized, isHoldSalaryCustomized, holdSalaryDeduction
        FROM monthly_payroll
        WHERE month = ${month} AND year = ${year}
      `.catch((e) => {
        console.warn('Could not query raw sudden leave penalties and waivers:', e);
        return [];
      }),
      prisma.monthlyPayroll.findMany({
        where: { employeeId: { in: empIds } },
        select: { id: true, employeeId: true, month: true, year: true, paidLeaveAdjustment: true },
      }).catch((e) => {
        console.warn('Could not precompute leave balances in getPayrollData:', e);
        return [];
      }),
    ]);

    const defaultLateThreshold = Number(settings?.late_threshold_minutes ?? 10);
    const lateGraceLimit = Number(settings?.late_allowed_grace_count ?? 5);
    const lateRuleMode: LateRuleMode = settings?.late_rule_mode === 'COUNT_ONLY' ? 'COUNT_ONLY' : 'WITH_THRESHOLD';

    const empThresholdMap = new Map(
      payrolls.map((p) => [
        p.employeeId,
        Number((p.employee as any)?.lateThresholdMinutes ?? defaultLateThreshold),
      ])
    );

    const recordsByEmp = new Map<string, typeof lateRecords>();
    for (const rec of lateRecords) {
      const list = recordsByEmp.get(rec.employeeId) || [];
      list.push(rec);
      recordsByEmp.set(rec.employeeId, list);
    }

    const absentCountMap = new Map(absentGroups.map((g) => [g.employeeId, g._count._all]));
    const penaltyMap = new Map(rawPenalties.map((r) => [r.id, r]));

    const payrollsByEmp = new Map<string, typeof allPayrolls>();
    for (const rec of allPayrolls) {
      const list = payrollsByEmp.get(rec.employeeId) || [];
      list.push(rec);
      payrollsByEmp.set(rec.employeeId, list);
    }

    for (const p of payrolls) {
      const empRecords = recordsByEmp.get(p.employeeId) || [];
      const threshold = empThresholdMap.get(p.employeeId) ?? defaultLateThreshold;
      let graceLateCount = 0;
      let count = 0;
      let totalMinutes = 0;

      for (const rec of empRecords) {
        if (rec.remarks && rec.remarks.toLowerCase().includes('approved paid leave') && !rec.remarks.toLowerCase().includes('half')) {
          continue;
        }
        const lateMins = Number(rec.lateMinutes || 0);
        if (lateMins <= 0) continue;

        const lateEval = evaluateLateArrival({
          lateMins,
          graceUsed: graceLateCount,
          graceLimit: lateGraceLimit,
          thresholdMins: threshold,
          mode: lateRuleMode,
        });
        graceLateCount = lateEval.nextGraceUsed;
        if (lateEval.isPenalized) {
          count++;
          totalMinutes += lateMins;
        }
      }

      (p as any).lateCount = count;
      (p as any).totalLateMinutes = totalMinutes;
      (p as any).suddenLeaveCount = absentCountMap.get(p.employeeId) || 0;

      const raw = penaltyMap.get(p.id);
      if (raw) {
        (p as any).suddenLeavePenaltyDays = Number(raw.suddenLeavePenaltyDays || 0);
        (p as any).suddenLeavePenaltyDeduction = Number(raw.suddenLeavePenaltyDeduction || 0);
        (p as any).waiveLatePenaltyDeduction = Boolean(raw.waiveLatePenaltyDeduction);
        (p as any).waiveSuddenLeaveDeduction = Boolean(raw.waiveSuddenLeaveDeduction);
        (p as any).waiveLopDeduction = Boolean(raw.waiveLopDeduction);
        (p as any).waivePtDeduction = Boolean(raw.waivePtDeduction);
        (p as any).waiveMissingPunchDeduction = Boolean(raw.waiveMissingPunchDeduction);
        (p as any).isHoldSalaryCustomized = Boolean(raw.isHoldSalaryCustomized);
        (p as any).isTdsCustomized = Boolean(raw.isTdsCustomized);
        if (raw.holdSalaryDeduction !== null && raw.holdSalaryDeduction !== undefined) {
          (p as any).holdSalaryDeduction = Number(raw.holdSalaryDeduction);
          p.holdSalaryDeduction = Number(raw.holdSalaryDeduction) as any;
        }
      }

      if (p.employee) {
        const empAny = p.employee as any;
        empAny.missingPunchPenalty = empAny.missingPunchPenalty !== null && empAny.missingPunchPenalty !== undefined
          ? Boolean(empAny.missingPunchPenalty)
          : true;
        empAny.sandwichRule = Boolean(empAny.sandwichRule);
        empAny.ptApplicable = empAny.ptApplicable !== null && empAny.ptApplicable !== undefined
          ? Boolean(empAny.ptApplicable)
          : true;
      }

      const joiningDate = p.employee?.joiningDate ? new Date(p.employee.joiningDate) : null;
      const basicSalary = Number(p.basicSalary || 0);
      const openingPaidLeavesUsed = Math.min(6, Math.max(0, Number((p.employee as any)?.openingPaidLeavesUsed ?? 0)));
      const empPayrollList = payrollsByEmp.get(p.employeeId) || [];

      let tenureMonths = 12;
      let usedInFirst6Months = 0;
      if (joiningDate) {
        const jYear = joiningDate.getUTCFullYear();
        const jMonth = joiningDate.getUTCMonth() + 1;
        tenureMonths = (year - jYear) * 12 + (month - jMonth);
        if (tenureMonths < 0) tenureMonths = 0;

        const startMonthAbs = jYear * 12 + jMonth;
        const first6EndAbs = startMonthAbs + 5;
        usedInFirst6Months = empPayrollList
          .filter((item) => item.id !== p.id && (item.year * 12 + item.month) >= startMonthAbs && (item.year * 12 + item.month) <= first6EndAbs)
          .reduce((sum, item) => sum + Number(item.paidLeaveAdjustment || 0), 0);
      }

      const annualTotal = 6;
      const unlocked6MonthBonus = tenureMonths >= 6;
      const is1YearCompleted = tenureMonths >= 12;
      const empYearIndex = Math.floor(tenureMonths / 12);
      const jYear = joiningDate ? joiningDate.getUTCFullYear() : year;
      const jMonth = joiningDate ? joiningDate.getUTCMonth() + 1 : 1;
      const currentEmpYearStartAbs = jYear * 12 + jMonth + empYearIndex * 12;
      const currentEmpYearEndAbs = currentEmpYearStartAbs + 11;

      const payrollUsedThisYear = empPayrollList
        .filter((item) => item.id !== p.id && (item.year * 12 + item.month) >= currentEmpYearStartAbs && (item.year * 12 + item.month) <= currentEmpYearEndAbs)
        .reduce((sum, item) => sum + Number(item.paidLeaveAdjustment || 0), 0);

      const usedThisYear = payrollUsedThisYear + openingPaidLeavesUsed;
      const eligibleQuota = tenureMonths < 6 ? 0 : (tenureMonths < 12 ? 3 : 6);
      const remainingAnnual = Math.max(0, eligibleQuota - usedThisYear);

      let blockNumber = 0;
      let periodLabel = 'Months 1–6 (Probation)';
      let maxForThisMonth = 0;

      if (tenureMonths < 6) {
        blockNumber = 0;
        periodLabel = 'Months 1–6 (Probation)';
        maxForThisMonth = 0;
      } else if (tenureMonths >= 6 && tenureMonths < 12) {
        blockNumber = 1;
        periodLabel = 'Months 7–12 (3 Eligible)';
        maxForThisMonth = remainingAnnual;
      } else {
        blockNumber = 2;
        periodLabel = '12+ Months (All 6 Eligible)';
        maxForThisMonth = remainingAnnual;
      }

      const perDaySalary = basicSalary > 0 ? (basicSalary / 30) : 0;
      const encashmentAmount = is1YearCompleted && remainingAnnual > 0
        ? Math.round(remainingAnnual * perDaySalary * 100) / 100
        : 0;

      const eligible3FromLabel = joiningDate ? formatMonthOffsetLabel(jYear, jMonth, 6) : undefined;
      const eligible6FromLabel = joiningDate ? formatMonthOffsetLabel(jYear, jMonth, 12) : undefined;

      (p as any).leaveBalance = {
        annualTotal,
        usedThisYear,
        payrollUsedThisYear,
        openingPaidLeavesUsed,
        remainingAnnual,
        usedInPeriod: usedThisYear,
        usedInFirst6Months,
        tenureMonths,
        blockNumber,
        unlocked6MonthBonus,
        is1YearCompleted,
        encashmentAmount,
        maxForThisMonth,
        periodLabel,
        eligible3FromLabel,
        eligible6FromLabel,
      };
    }
  }

    // Dashboard stats
  const stats = {
    totalEmployees: payrolls.length,
    processedEmployees: payrolls.filter((p: { status: string }) => p.status !== 'DRAFT').length,
    pendingEmployees: payrolls.filter((p: { status: string }) => p.status === 'DRAFT').length,
    publishedCount: payrolls.filter((p: { status: string; isPublishedToPortal?: boolean }) => p.isPublishedToPortal === true).length,
    allLateWaived: payrolls.length > 0 && payrolls.every((p: any) => Boolean(p.waiveLatePenaltyDeduction)),
    allSuddenWaived: payrolls.length > 0 && payrolls.every((p: any) => Boolean(p.waiveSuddenLeaveDeduction)),
    grossSalary: payrolls.reduce((sum: number, p: { grossSalary: unknown }) => sum + Number(p.grossSalary), 0),
    totalDeductions: payrolls.reduce((sum: number, p: { totalDeduction: unknown }) => sum + Number(p.totalDeduction), 0),
    netSalary: payrolls.reduce((sum: number, p: { netSalary: unknown }) => sum + Number(p.netSalary), 0),
    totalIncentives: payrolls.reduce((sum: number, p: { incentiveAmount: unknown }) => sum + Number(p.incentiveAmount), 0),
    totalOvertime: payrolls.reduce((sum: number, p: { overtimeAmount: unknown }) => sum + Number(p.overtimeAmount), 0),
    totalLOP: payrolls.reduce((sum: number, p: { lopDeduction: unknown }) => sum + Number(p.lopDeduction), 0),
    totalLateDeductions: payrolls.reduce((sum: number, p: any) => sum + Number(p.latePenaltyDeduction || 0), 0),
    totalAdvances: payrolls.reduce((sum: number, p: { advanceDeduction: unknown; loanDeduction: unknown }) => sum + Number(p.advanceDeduction) + Number(p.loanDeduction), 0),
  };

  return { payrolls, stats };
}

export async function getPayrollById(id: string) {
  const p = await prisma.monthlyPayroll.findUnique({
    where: { id },
    include: {
      employee: {
        include: {
          salaryStructures: { where: { isActive: true }, take: 1 },
        },
      },
      salarySlip: true,
    },
  });

  if (p) {
    try {
      const rawPenalties: any[] = await prisma.$queryRaw`
        SELECT id, suddenLeavePenaltyDays, suddenLeavePenaltyDeduction, waiveLatePenaltyDeduction, waiveSuddenLeaveDeduction, waiveLopDeduction, waivePtDeduction, waiveMissingPunchDeduction, isTdsCustomized, isHoldSalaryCustomized, holdSalaryDeduction 
        FROM monthly_payroll 
        WHERE id = ${id}
      `;
      if (rawPenalties && rawPenalties[0]) {
        (p as any).suddenLeavePenaltyDays = Number(rawPenalties[0].suddenLeavePenaltyDays || 0);
        (p as any).suddenLeavePenaltyDeduction = Number(rawPenalties[0].suddenLeavePenaltyDeduction || 0);
        (p as any).waiveLatePenaltyDeduction = Boolean(rawPenalties[0].waiveLatePenaltyDeduction);
        (p as any).waiveSuddenLeaveDeduction = Boolean(rawPenalties[0].waiveSuddenLeaveDeduction);
        (p as any).waiveLopDeduction = Boolean(rawPenalties[0].waiveLopDeduction);
        (p as any).waivePtDeduction = Boolean(rawPenalties[0].waivePtDeduction);
        (p as any).waiveMissingPunchDeduction = Boolean(rawPenalties[0].waiveMissingPunchDeduction);
        (p as any).isHoldSalaryCustomized = Boolean(rawPenalties[0].isHoldSalaryCustomized);
        (p as any).isTdsCustomized = Boolean(rawPenalties[0].isTdsCustomized);
        if (rawPenalties[0].holdSalaryDeduction !== null && rawPenalties[0].holdSalaryDeduction !== undefined) {
          (p as any).holdSalaryDeduction = Number(rawPenalties[0].holdSalaryDeduction);
          p.holdSalaryDeduction = Number(rawPenalties[0].holdSalaryDeduction) as any;
        }
      }
      const empRaw: any[] = await prisma.$queryRaw`
        SELECT missingPunchPenalty, sandwichRule FROM employees WHERE id = ${p.employeeId} LIMIT 1
      `;
      if (empRaw && empRaw[0] && p.employee) {
        (p.employee as any).missingPunchPenalty = empRaw[0].missingPunchPenalty !== null && empRaw[0].missingPunchPenalty !== undefined
          ? Boolean(empRaw[0].missingPunchPenalty)
          : true;
        (p.employee as any).sandwichRule = Boolean(empRaw[0].sandwichRule);
      }
    } catch (e) {}
  }

  return p;
}

// ============================================================
// Approve All Payrolls
// ============================================================

export async function approveAllPayrolls(month: number, year: number): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    const activePayrolls = await prisma.monthlyPayroll.findMany({
      where: {
        month,
        year,
        status: { in: ['DRAFT', 'CALCULATED'] },
        employee: { status: 'ACTIVE' },
      },
      select: { id: true },
    });

    if (activePayrolls.length === 0) {
      return {
        success: true,
        message: 'All active payrolls for this month are already approved!',
      };
    }

    const result = await prisma.monthlyPayroll.updateMany({
      where: { id: { in: activePayrolls.map((p) => p.id) } },
      data: {
        status: 'APPROVED',
        approvedBy: session.user.name,
        approvedAt: new Date(),
      },
    });

    revalidatePath('/dashboard/payroll');
    return {
      success: true,
      message: result.count > 0
        ? `${result.count} payrolls approved successfully`
        : 'All active payrolls for this month are already approved!',
    };
  } catch (error) {
    console.error('Approve all error:', error);
    return { success: false, message: 'Failed to approve payrolls' };
  }
}

// ============================================================
// Generate All Salary Slips for a Month
// ============================================================

export async function generateAllSalarySlips(month: number, year: number): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    await ensureDatabaseSchemaSynced();
    // 1. Finalize all active payrolls for this month
    const activePayrolls = await prisma.monthlyPayroll.findMany({
      where: {
        month,
        year,
        status: { in: ['DRAFT', 'CALCULATED', 'APPROVED'] },
        employee: { status: 'ACTIVE' },
      },
      select: { id: true },
    });

    const activeIds = activePayrolls.map((p) => p.id);
    if (activeIds.length > 0) {
      await prisma.monthlyPayroll.updateMany({
        where: { id: { in: activeIds } },
        data: {
          status: 'FINALIZED',
          finalizedBy: session.user.name,
          finalizedAt: new Date(),
        },
      });
    }

    // 2. Fetch all active payrolls for this month
    const finalizedPayrolls = await prisma.monthlyPayroll.findMany({
      where: { month, year, employee: { status: 'ACTIVE' } },
      include: { employee: true },
    });

    let generatedCount = 0;
    const monthName = getMonthName(month);
    for (const p of finalizedPayrolls) {
      const safeName = p.employee.name
        .replace(/[/\\?%*:|"<>]/g, '')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_');
      const fileName = `${p.employee.employeeId}_${safeName}_${monthName}_${p.year}.pdf`;
      const storagePath = path.join(process.cwd(), 'salary-slips', String(p.year), monthName);
      const filePath = path.join(storagePath, fileName);

      await prisma.salarySlip.upsert({
        where: { payrollId: p.id },
        update: {
          generatedBy: session.user.name,
          generatedAt: new Date(),
          fileName,
          filePath,
        },
        create: {
          payrollId: p.id,
          employeeId: p.employeeId,
          month: p.month,
          year: p.year,
          fileName,
          filePath,
          generatedBy: session.user.name,
          generatedAt: new Date(),
        },
      });

      await prisma.monthlyPayroll.update({
        where: { id: p.id },
        data: {
          status: 'SALARY_SLIP_GENERATED',
          isPublishedToPortal: false, // Explicitly false: Generating slips does NOT publish to portal!
        },
      });

      generatedCount++;
    }

    try {
      revalidatePath('/dashboard/payroll');
      revalidatePath('/dashboard/salary-slips');
      revalidatePath('/portal');
    } catch {}
    return {
      success: true,
      message: `Successfully generated ${generatedCount} salary slips! Slips are ready. Click "Show Slips in Portal" when you want to make them visible to employees.`,
    };
  } catch (error) {
    console.error('Generate all slips error:', error);
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Failed to generate salary slips',
    };
  }
}

// ============================================================
// Publish / Show All Calculated Salary Slips in Employee Portal
// ============================================================

export async function publishSalarySlipsToPortal(month: number, year: number): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    await ensureDatabaseSchemaSynced();

    // 1. Fetch all active payroll records for this month
    const activePayrolls = await prisma.monthlyPayroll.findMany({
      where: {
        month,
        year,
        employee: { status: 'ACTIVE' },
      },
      include: { employee: true },
    });

    if (activePayrolls.length === 0) {
      return { success: false, message: `No active payroll records found for ${getMonthName(month)} ${year}. Please run "Calculate All" first.` };
    }

    let publishedCount = 0;
    const monthName = getMonthName(month);

    for (const p of activePayrolls) {
      const safeName = p.employee.name
        .replace(/[/\\?%*:|"<>]/g, '')
        .replace(/\s+/g, '_')
        .replace(/_+/g, '_');
      const fileName = `${p.employee.employeeId}_${safeName}_${monthName}_${p.year}.pdf`;
      const storagePath = path.join(process.cwd(), 'salary-slips', String(p.year), monthName);
      const filePath = path.join(storagePath, fileName);

      await prisma.salarySlip.upsert({
        where: { payrollId: p.id },
        update: {
          generatedBy: session.user.name,
          generatedAt: new Date(),
          fileName,
          filePath,
        },
        create: {
          payrollId: p.id,
          employeeId: p.employeeId,
          month: p.month,
          year: p.year,
          fileName,
          filePath,
          generatedBy: session.user.name,
          generatedAt: new Date(),
        },
      });

      await prisma.monthlyPayroll.update({
        where: { id: p.id },
        data: {
          status: 'SALARY_SLIP_GENERATED',
          isPublishedToPortal: true,
          finalizedBy: session.user.name,
          finalizedAt: new Date(),
        },
      });

      publishedCount++;
    }

    try {
      revalidatePath('/dashboard/payroll');
      revalidatePath('/dashboard/salary-slips');
      revalidatePath('/portal');
    } catch {}

    return {
      success: true,
      message: `🎉 Successfully published ${publishedCount} salary slips to Employee Portal! Employees can now view and download their verified payslips for ${monthName} ${year}.`,
    };
  } catch (error) {
    console.error('publishSalarySlipsToPortal error:', error);
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Failed to publish salary slips to Employee Portal',
    };
  }
}

// ============================================================
// Hide Salary Slips from Employee Portal (Revert to Calculated)
// ============================================================

export async function hideSalarySlipsFromPortal(month: number, year: number): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    await ensureDatabaseSchemaSynced();

    const result = await prisma.monthlyPayroll.updateMany({
      where: {
        month,
        year,
      },
      data: {
        isPublishedToPortal: false,
      },
    });

    try {
      revalidatePath('/dashboard/payroll');
      revalidatePath('/dashboard/salary-slips');
      revalidatePath('/portal');
    } catch {}

    return {
      success: true,
      message: `Hidden ${result.count} salary slips from Employee Portal. Slips remain generated in the system but are now hidden from employee accounts.`,
    };
  } catch (error) {
    console.error('hideSalarySlipsFromPortal error:', error);
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Failed to hide salary slips',
    };
  }
}

// ============================================================
// Bulk Toggle Waive Late Coming / Sudden Leave for All Employees
// ============================================================

async function bulkTogglePenaltyWaive(
  month: number,
  year: number,
  type: 'LATE' | 'SUDDEN',
  waive: boolean
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };
  if (!hasPermission(session.user, 'payroll.calculate')) {
    return { success: false, message: 'Permission denied: You do not have permission to modify payroll.' };
  }

  try {
    await ensureDatabaseSchemaSynced();

    const payrolls = await prisma.monthlyPayroll.findMany({
      where: {
        month,
        year,
        employee: { status: 'ACTIVE' },
      },
      select: { id: true, employeeId: true },
    });

    if (payrolls.length === 0) {
      return { success: false, message: 'No payroll records found for this month. Please create the period first.' };
    }

    const reasonText = waive ? `Bulk waived by ${formatUserIdentity(session.user)}` : null;

    if (type === 'LATE') {
      await prisma.$executeRawUnsafe(
        'UPDATE monthly_payroll SET waiveLatePenaltyDeduction = ?, waiveLatePenaltyReason = ? WHERE month = ? AND year = ?',
        waive ? 1 : 0,
        reasonText,
        month,
        year
      );
    } else {
      await prisma.$executeRawUnsafe(
        'UPDATE monthly_payroll SET waiveSuddenLeaveDeduction = ?, waiveSuddenLeaveReason = ? WHERE month = ? AND year = ?',
        waive ? 1 : 0,
        reasonText,
        month,
        year
      );
    }

    let updatedCount = 0;
    const BATCH_SIZE = 10;
    for (let i = 0; i < payrolls.length; i += BATCH_SIZE) {
      const chunk = payrolls.slice(i, i + BATCH_SIZE);
      const results = await Promise.all(
        chunk.map((p) =>
          calculateEmployeePayrollInternal(
            p.id,
            type === 'LATE'
              ? { waiveLatePenaltyDeduction: waive, waiveLatePenaltyReason: reasonText || undefined }
              : { waiveSuddenLeaveDeduction: waive, waiveSuddenLeaveReason: reasonText || undefined }
          )
        )
      );
      for (const res of results) {
        if (res.success) updatedCount++;
      }
    }

    const label = type === 'LATE' ? 'Late Coming Penalty' : 'Sudden Leave Penalty';
    await createAuditLog({
      userId: session.user.id,
      userName: formatUserIdentity(session.user),
      action: 'UPDATE',
      entity: 'MonthlyPayroll',
      entityId: `${year}-${month}`,
      newValue: { type: label, waived: waive, employeesAffected: updatedCount },
      reason: `${waive ? 'Waived' : 'Restored'} ${label} for all ${updatedCount} employees (${month}/${year})`,
    });

    try {
      revalidatePath('/dashboard');
      revalidatePath('/dashboard/payroll', 'layout');
      revalidatePath('/dashboard/attendance');
      revalidatePath('/dashboard/reports');
      revalidatePath('/dashboard/salary-slips');
      revalidatePath('/portal');
    } catch {}

    return {
      success: true,
      message: `${waive ? 'Waived' : 'Restored'} ${label} for ${updatedCount} employees and recalculated payroll.`,
    };
  } catch (error) {
    console.error(`bulkTogglePenaltyWaive (${type}) error:`, error);
    return {
      success: false,
      message: error instanceof Error ? error.message : 'Failed to update penalty waiver',
    };
  }
}

export async function toggleAllLatePenaltyWaive(
  month: number,
  year: number,
  waive: boolean
): Promise<ActionResult> {
  return bulkTogglePenaltyWaive(month, year, 'LATE', waive);
}

export async function toggleAllSuddenLeaveWaive(
  month: number,
  year: number,
  waive: boolean
): Promise<ActionResult> {
  return bulkTogglePenaltyWaive(month, year, 'SUDDEN', waive);
}

// ============================================================
// Release Employee Held Salary (Exit / Full & Final Settlement)
// ============================================================

export async function releaseEmployeeHeldSalary(
  employeeId: string,
  options?: {
    payrollId?: string;
    customAmount?: number;
    notes?: string;
  }
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { success: false, message: 'Unauthorized' };

  try {
    const employee = await prisma.employee.findUnique({
      where: { id: employeeId },
      select: {
        id: true,
        name: true,
        heldSalaryBalance: true,
        holdSalaryStatus: true,
      },
    });

    if (!employee) return { success: false, message: 'Employee not found' };

    const heldBalance = Number((employee as any).heldSalaryBalance || 0);
    const releaseAmount = options?.customAmount !== undefined ? Number(options.customAmount) : heldBalance;

    if (releaseAmount <= 0) {
      return { success: false, message: 'No held salary balance to release (balance is ₹0).' };
    }

    const releaseNotes = options?.notes || 'Released upon exit / full & final settlement';

    // 1. Update Employee record
    await (prisma.employee.update as any)({
      where: { id: employeeId },
      data: {
        heldSalaryBalance: Math.max(0, heldBalance - releaseAmount),
        holdSalaryStatus: 'RELEASED',
        holdSalaryReleasedAt: new Date(),
        holdSalaryReleaseNotes: releaseNotes,
      },
    });

    // 2. If target payroll ID is provided or found, credit it directly as earnings
    let targetPayrollId = options?.payrollId;
    if (!targetPayrollId) {
      // Find the latest non-finalized payroll for this employee
      const activePayroll = await prisma.monthlyPayroll.findFirst({
        where: {
          employeeId,
          status: { notIn: ['FINALIZED', 'SALARY_SLIP_GENERATED'] },
        },
        orderBy: [{ year: 'desc' }, { month: 'desc' }],
        select: { id: true },
      });
      if (activePayroll) {
        targetPayrollId = activePayroll.id;
      }
    }

    if (targetPayrollId) {
      await (prisma.monthlyPayroll.update as any)({
        where: { id: targetPayrollId },
        data: {
          holdSalaryReleaseAmount: releaseAmount,
          holdSalaryReleaseReason: releaseNotes,
        },
      });

      // Recalculate the payroll so gross and net salary immediately reflect the refund
      await calculateEmployeePayrollInternal(targetPayrollId);
    }

    await createAuditLog({
      userId: session.user.id,
      userName: session.user.name,
      action: 'UPDATE',
      entity: 'EmployeeHeldSalary',
      entityId: employeeId,
      newValue: {
        releasedAmount: releaseAmount,
        notes: releaseNotes,
        targetPayrollId: targetPayrollId || null,
      },
    });

    revalidatePath('/dashboard/employees');
    revalidatePath(`/dashboard/employees/${employeeId}`);
    revalidatePath('/dashboard/payroll');

    return {
      success: true,
      message: `Successfully released ₹${releaseAmount.toLocaleString('en-IN')} held salary for ${employee.name}.${targetPayrollId ? ' Credited to payroll record.' : ''}`,
    };
  } catch (error) {
    console.error('Release held salary error:', error);
    const msg = error instanceof Error ? error.message : String(error);
    return { success: false, message: `Failed to release held salary: ${msg}` };
  }
}

