// ============================================================
// Salary Calculator — Pure Functions
// ============================================================
// No database dependency. All inputs are passed as arguments.
// Uses standard JavaScript number arithmetic (sufficient precision
// for Indian salary calculations up to ₹99 Crore).

import { getDaysInMonth, excelRound } from './currency-utils';
import { hhmmToDecimalHours, hhmmToMinutes, minutesToHHMM } from './attendance-processor';

/**
 * Check if an employee designation defaults to 10% TDS deduction
 * (Jr. Treating Physiotherapist, Sr. Treating Physiotherapist, Doctor, CONSULTING DOCTOR, etc.)
 */
export function isDefaultTdsDesignation(designation?: string | null): boolean {
  if (!designation) return false;
  const d = designation.trim().toLowerCase();
  return (
    d.includes('doctor') ||
    d.includes('physiotherapist') ||
    d.includes('physio')
  );
}

/**
 * Check if an employee's designation / profession is Doctor or clinical medical practitioner
 * (Doctor, Consulting Doctor, Physiotherapy Doctor, Jr./Sr. Treating Physiotherapist, Physio, etc.)
 */
export function isDoctorProfession(designation?: string | null): boolean {
  if (!designation) return false;
  const d = designation.trim().toLowerCase();
  return (
    d.includes('doctor') ||
    d.includes('dr.') ||
    d.startsWith('dr ') ||
    d.includes('physician') ||
    d.includes('surgeon') ||
    d.includes('physiotherapist') ||
    d.includes('physio')
  );
}

/**
 * Rule: For those whose profession is doctor where TDS is deducted,
 * Professional Tax (PT) will NOT be deducted (PT = 0).
 */
export function shouldDeductProfessionalTax(
  designation?: string | null,
  isTdsDeducted: boolean = false
): boolean {
  if (isDoctorProfession(designation) && isTdsDeducted) {
    return false;
  }
  return true;
}

// ============================================================
// Types
// ============================================================

export interface SalaryStructure {
  basicSalary: number;
  hra: number;
  conveyance: number;
  otherAllowance: number;
}

export interface PayrollInput {
  salaryStructure: SalaryStructure;
  month: number;       // 1-12
  year: number;
  totalDays: number;   // Total days in month
  presentDays: number;
  actualPresentDays?: number; // Physical present days before late mark penalties
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  weeklyOffs: number;
  holidays: number;
  overtimeHours: number;
  overtimeMinutes?: number;
  totalWorkingHours?: number;
  standardWorkingHours?: number;

  // Additional earnings
  incentiveAmount: number;
  bonusAmount: number;
  commissionAmount: number;
  additionalEarningAmount?: number;
  additionalEarningName?: string;
  
  // Deductions
  advanceDeduction: number;
  loanDeduction: number;
  otherDeduction: number;
  pfDeduction: number;
  tdsDeduction?: number;
  
  // Settings
  lopCalculationMethod: 'calendar' | 'fixed30';
  overtimeRatePerHour: number;
  lopBasedOn: 'gross' | 'basic' | 'basic_hra'; // What salary base to use for LOP
  suddenLeavePenalty?: boolean;
  unpaidLeaveDaysWithLetter?: number;
  missingPunchDays?: number;
  paidLeaveAdjustment?: number; // Paid leave days to offset LOP (reduces LOP deduction)
  holdSalaryDeduction?: number; // Joining salary hold (15 days)
  holdSalaryReleaseAmount?: number; // Refund / release of joining salary hold (Earnings)
  notJoinedDays?: number; // Days in the month prior to employee joiningDate (exempt from sudden penalty)
  postExitDays?: number; // Days in the month strictly after employee exitDate (exempt from sudden penalty)
  latePenaltyDays?: number; // Days penalized for late arrivals (exempt from sudden leave 2x multiplier)
  suddenLeaveAllowedCount?: number; // Configurable grace limit for sudden unapproved leaves (default: 3)
  isLopCustomized?: boolean;
  manualLopDays?: number;
  manualLopAmount?: number;
}

export interface PayrollResult {
  // Rates
  perDaySalary: number;
  hourlyRate: number;

  // Attendance
  totalDays: number;
  presentDays: number;
  paidLeaveDays: number;
  unpaidLeaveDays: number;
  lopDays: number;
  suddenLeavePenaltyDays?: number;
  weeklyOffs: number;
  holidays: number;
  paidDays: number;
  shortWorkingHours: number;

  // Earnings
  basicSalary: number;
  hra: number;
  conveyance: number;
  otherAllowance: number;
  incentiveAmount: number;
  bonusAmount: number;
  overtimeAmount: number;
  overtimeHours?: number;
  overtimeMinutes?: number;
  commissionAmount: number;
  holdSalaryReleaseAmount?: number;
  additionalEarningAmount?: number;
  additionalEarningName?: string;
  unusedLeaveAmount?: number;
  grossSalary: number;

  // Deductions
  lopDeduction: number;
  suddenLeavePenaltyDeduction?: number;
  shortHoursDeduction: number;
  holdSalaryDeduction: number;
  advanceDeduction: number;
  loanDeduction: number;
  otherDeduction: number;
  pfDeduction: number;
  tdsDeduction?: number;
  totalDeduction: number;

  // Net
  netSalary: number;
}

// ============================================================
// Core Calculations
// ============================================================

/**
 * Calculate LOP (Loss of Pay) deduction
 *
 * Sudden Leave Penalty Rule:
 * - Leaves applied via Leave Management (with letter) → always 1x deduction
 * - First N unplanned/sudden absent days (default: 3) → 1x deduction (grace period)
 * - From (N + 1)th sudden absent day onwards → 2x deduction (double salary cut)
 */
export interface LOPCalculationResult {
  totalDeduction: number;
  suddenPenaltyDays: number;
  suddenPenaltyDeduction: number;
}

export function calculateLOPDetails(
  monthlySalaryBase: number,
  lopDays: number,
  method: 'calendar' | 'fixed30',
  month: number,
  year: number,
  suddenLeavePenalty: boolean = false,
  unpaidLeaveDaysWithLetter: number = 0,
  notJoinedDays: number = 0,
  latePenaltyDays: number = 0,
  postExitDays: number = 0,
  suddenLeaveAllowedCount: number = 3,
  missingPunchDays: number = 0
): LOPCalculationResult {
  if (lopDays <= 0) return { totalDeduction: 0, suddenPenaltyDays: 0, suddenPenaltyDeduction: 0 };

  const divisor = 30;
  const perDayRate = monthlySalaryBase / divisor;
  let effectiveLopDays = lopDays;
  let suddenPenaltyDays = 0;

  if (suddenLeavePenalty) {
    // Missing biometric attendance (half-day deduction) is a direct 1x deduction, exempt from sudden leave 2x multiplier
    const exemptDays = (unpaidLeaveDaysWithLetter || 0) + (notJoinedDays || 0) + (postExitDays || 0) + (latePenaltyDays || 0) + ((missingPunchDays || 0) * 0.5);
    const withLetter = Math.min(exemptDays, lopDays);
    const suddenDays = Math.max(0, lopDays - withLetter);

    const GRACE = Math.max(0, Number(suddenLeaveAllowedCount ?? 3));
    const graceSudden = Math.min(suddenDays, GRACE);
    const penalSudden = Math.max(0, suddenDays - GRACE);

    // Each sudden absent day beyond the allowed grace is charged at 2x (double deduction: 2 days LOP per sudden day)
    suddenPenaltyDays = penalSudden * 2;
    effectiveLopDays = withLetter + graceSudden + suddenPenaltyDays;
  }

  const totalDeduction = round2(perDayRate * effectiveLopDays);
  const suddenPenaltyDeduction = round2(perDayRate * suddenPenaltyDays);

  return {
    totalDeduction,
    suddenPenaltyDays,
    suddenPenaltyDeduction,
  };
}

export function calculateLOP(
  monthlySalaryBase: number,
  lopDays: number,
  method: 'calendar' | 'fixed30',
  month: number,
  year: number,
  suddenLeavePenalty: boolean = false,
  unpaidLeaveDaysWithLetter: number = 0,
  suddenLeaveAllowedCount: number = 3,
  missingPunchDays: number = 0
): number {
  return calculateLOPDetails(
    monthlySalaryBase,
    lopDays,
    method,
    month,
    year,
    suddenLeavePenalty,
    unpaidLeaveDaysWithLetter,
    0,
    0,
    0,
    suddenLeaveAllowedCount,
    missingPunchDays
  ).totalDeduction;
}

/**
 * Calculate overtime pay
 */
export function calculateOvertime(
  overtimeHours: number,
  ratePerHour: number
): number {
  if (overtimeHours <= 0 || ratePerHour <= 0) return 0;
  return round2(overtimeHours * ratePerHour);
}

/**
 * Calculate LOP days from attendance
 * LOP = Total days - (Present + Paid Leave + Weekly Off + Holiday)
 */
export function calculateLOPDays(
  totalDays: number,
  presentDays: number,
  paidLeaveDays: number,
  weeklyOffs: number,
  holidays: number,
  missingPunchDays: number = 0,
  method: 'calendar' | 'fixed30' = 'fixed30',
  unpaidLeaveDays: number = 0,
  notJoinedDays: number = 0,
  postExitDays: number = 0
): number {
  if (unpaidLeaveDays > 0 || notJoinedDays > 0 || postExitDays > 0) {
    return unpaidLeaveDays + notJoinedDays + postExitDays;
  }
  const accountedDays = presentDays + paidLeaveDays + weeklyOffs + holidays;
  const baseDays = method === 'calendar' ? totalDays : 30;
  return Math.max(0, baseDays - accountedDays);
}

/**
 * Get the salary base for LOP calculation
 */
function getLOPBase(
  structure: SalaryStructure,
  basedOn: 'gross' | 'basic' | 'basic_hra'
): number {
  switch (basedOn) {
    case 'basic':
      return structure.basicSalary;
    case 'basic_hra':
      return structure.basicSalary + structure.hra;
    case 'gross':
    default:
      return structure.basicSalary + structure.hra + structure.conveyance + structure.otherAllowance;
  }
}

/**
 * Main payroll calculation function
 */
export function calculatePayroll(input: PayrollInput): PayrollResult {
  const { salaryStructure } = input;
  const missingPunchDays = input.missingPunchDays || 0;

  // Calculate LOP days with 30-day fixed base
  const lopDays = calculateLOPDays(
    input.totalDays,
    input.presentDays,
    input.paidLeaveDays,
    input.weeklyOffs,
    input.holidays,
    missingPunchDays,
    input.lopCalculationMethod || 'fixed30',
    input.unpaidLeaveDays || 0,
    input.notJoinedDays || 0,
    input.postExitDays || 0
  );

  // Paid days = Base 30 - LOP
  const baseDays = input.lopCalculationMethod === 'calendar' ? input.totalDays : 30;
  const paidDays = baseDays - lopDays;

  // Earnings
  const basicSalary = salaryStructure.basicSalary;
  const hra = salaryStructure.hra;
  const conveyance = salaryStructure.conveyance;
  const otherAllowance = salaryStructure.otherAllowance;
  const incentiveAmount = input.incentiveAmount;
  const bonusAmount = input.bonusAmount;
  const commissionAmount = input.commissionAmount;

  // Standard rates & bases
  const lopBase = getLOPBase(salaryStructure, input.lopBasedOn);
  const standardHours = input.standardWorkingHours || 9;
  const divisor = input.lopCalculationMethod === 'calendar' ? input.totalDays : 30;
  const perDaySalary = round2(lopBase / divisor);
  const hourlyRate = basicSalary / (30 * standardHours);

  // Average Working Hours on Physical Present Days
  const totalActualWorkingHours = input.totalWorkingHours || 0;
  const physicalPresentDays = input.actualPresentDays || input.presentDays;
  const expectedPresentHours = round2(physicalPresentDays * standardHours);
  const averageWorkingHours = physicalPresentDays > 0 && totalActualWorkingHours > 0 
    ? (totalActualWorkingHours / physicalPresentDays) 
    : 0;

  // Method 1: Overtime calculated directly in minutes using employee's actual basic salary rate:
  // Per-Day Salary = basicSalary / divisor (where divisor = 30 for fixed30)
  // Shift Minutes = standardHours * 60
  // Per-Minute Rate = Per-Day Salary / Shift Minutes = basicSalary / (divisor * standardHours * 60)
  const perMinuteSalaryRate = basicSalary / (divisor * standardHours * 60);

  // Overtime Calculation (Method 1: in exact minutes using employee's actual salary rate):
  // Overtime Amount = round2(overtimeMinutes * perMinuteSalaryRate)
  const otMinutes = input.overtimeMinutes !== undefined 
    ? input.overtimeMinutes 
    : (input.overtimeHours > 0 ? Math.round(input.overtimeHours * 60) : 0);

  let overtimeAmount = 0;
  if (otMinutes > 0) {
    overtimeAmount = round2(otMinutes * perMinuteSalaryRate);
  }

  const holdSalaryReleaseAmount = input.holdSalaryReleaseAmount || 0;
  const additionalEarningAmount = input.additionalEarningAmount || 0;
  // Paid Leave Adjustment is paid separately as UNUSED LEAVE earning (does NOT offset LOP)
  const paidLeaveAdjustment = Math.max(0, input.paidLeaveAdjustment || 0);
  const unusedLeaveAmount = round2(paidLeaveAdjustment * perDaySalary);

  // If additionalEarningAmount is present and bonusAmount is identical, avoid double-counting
  const effectiveBonusAmount = (additionalEarningAmount > 0 && bonusAmount === additionalEarningAmount)
    ? 0
    : bonusAmount;

  const grossSalary = round2(
    basicSalary + hra + conveyance + otherAllowance +
    incentiveAmount + effectiveBonusAmount + overtimeAmount + commissionAmount +
    holdSalaryReleaseAmount + additionalEarningAmount + unusedLeaveAmount
  );

  // Deductions (LOP is NOT reduced by paidLeaveAdjustment)
  let effectiveLopDays = lopDays;
  let lopDeduction = 0;
  let suddenLeavePenaltyDays: number | undefined = undefined;
  let suddenLeavePenaltyDeduction: number | undefined = undefined;

  if (input.isLopCustomized) {
    if (input.manualLopAmount !== undefined && input.manualLopAmount !== null && Number(input.manualLopAmount) >= 0) {
      lopDeduction = round2(Number(input.manualLopAmount));
      effectiveLopDays = input.manualLopDays !== undefined && input.manualLopDays !== null
        ? Number(input.manualLopDays)
        : (perDaySalary > 0 ? round2(lopDeduction / perDaySalary) : 0);
    } else if (input.manualLopDays !== undefined && input.manualLopDays !== null && Number(input.manualLopDays) >= 0) {
      effectiveLopDays = Number(input.manualLopDays);
      lopDeduction = round2(effectiveLopDays * perDaySalary);
    }
  } else {
    const lopResult = calculateLOPDetails(
      lopBase,
      effectiveLopDays,
      input.lopCalculationMethod,
      input.month,
      input.year,
      input.suddenLeavePenalty ?? false,
      input.unpaidLeaveDaysWithLetter ?? 0,
      input.notJoinedDays ?? 0,
      input.latePenaltyDays ?? 0,
      input.postExitDays ?? 0,
      input.suddenLeaveAllowedCount ?? 3,
      missingPunchDays
    );
    lopDeduction = lopResult.totalDeduction;
    suddenLeavePenaltyDays = lopResult.suddenPenaltyDays;
    suddenLeavePenaltyDeduction = lopResult.suddenPenaltyDeduction;
  }

  // Short Working Hours (Late Mark / Under-time) Calculation:
  // Deducted strictly on exact shortfall between expected and actual working hours.
  // Every exact minute and hour under expected shift hours is deducted (no 8.90 grace threshold).
  let shortWorkingHours = 0;
  let shortHoursDeduction = 0;

  if (expectedPresentHours > totalActualWorkingHours && totalActualWorkingHours > 0) {
    shortWorkingHours = round2(expectedPresentHours - totalActualWorkingHours);
    shortHoursDeduction = round2(shortWorkingHours * hourlyRate);
  }

  const holdSalaryDeduction = input.holdSalaryDeduction || 0;
  const advanceDeduction = input.advanceDeduction;
  const loanDeduction = input.loanDeduction;
  const otherDeduction = input.otherDeduction;
  const pfDeduction = input.pfDeduction;
  const tdsDeduction = input.tdsDeduction || 0;

  const totalDeduction = round2(
    lopDeduction + shortHoursDeduction + holdSalaryDeduction +
    advanceDeduction + loanDeduction + otherDeduction + pfDeduction + tdsDeduction
  );

  // Net Salary: =ROUND(grossSalary - totalDeduction, 0) (Excel standard rounding)
  const netSalary = Math.max(0, excelRound(grossSalary - totalDeduction, 0));

  return {
    perDaySalary,
    hourlyRate,

    totalDays: input.totalDays,
    presentDays: input.presentDays,
    paidLeaveDays: input.paidLeaveDays,
    unpaidLeaveDays: input.unpaidLeaveDays,
    lopDays: effectiveLopDays,
    suddenLeavePenaltyDays,
    weeklyOffs: input.weeklyOffs,
    holidays: input.holidays,
    paidDays: baseDays - effectiveLopDays,
    shortWorkingHours,

    basicSalary,
    hra,
    conveyance,
    otherAllowance,
    incentiveAmount,
    bonusAmount,
    overtimeAmount,
    overtimeHours: input.overtimeHours,
    overtimeMinutes: otMinutes,
    commissionAmount,
    holdSalaryReleaseAmount,
    additionalEarningAmount,
    additionalEarningName: input.additionalEarningName,
    unusedLeaveAmount,
    grossSalary,

    lopDeduction,
    suddenLeavePenaltyDeduction,
    shortHoursDeduction,
    holdSalaryDeduction,
    advanceDeduction,
    loanDeduction,
    otherDeduction,
    pfDeduction,
    tdsDeduction,
    totalDeduction,

    netSalary,
  };
}

// ============================================================
// Helpers
// ============================================================

/**
 * Round to 2 decimal places
 */
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Round to 3 decimal places
 */
function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Validate payroll calculation against expected values
 * Useful for admin review
 */
export function validatePayrollResult(result: PayrollResult): string[] {
  const errors: string[] = [];

  if (result.netSalary < 0) {
    errors.push('Net salary is negative. Total deductions exceed gross salary.');
  }

  if (result.lopDays > result.totalDays) {
    errors.push('LOP days exceed total days in month.');
  }

  if (result.grossSalary <= 0) {
    errors.push('Gross salary is zero or negative.');
  }

  const expectedGross = round2(
    result.basicSalary + result.hra + result.conveyance + result.otherAllowance +
    result.incentiveAmount + result.bonusAmount + result.overtimeAmount + result.commissionAmount +
    (result.holdSalaryReleaseAmount || 0)
  );
  if (Math.abs(result.grossSalary - expectedGross) > 0.01) {
    errors.push(`Gross salary mismatch. Expected: ${expectedGross}, Got: ${result.grossSalary}`);
  }

  const expectedDeduction = round2(
    result.lopDeduction + (result.shortHoursDeduction || 0) + result.advanceDeduction + result.loanDeduction +
    result.otherDeduction + result.pfDeduction
  );
  if (Math.abs(result.totalDeduction - expectedDeduction) > 0.01) {
    errors.push(`Total deduction mismatch. Expected: ${expectedDeduction}, Got: ${result.totalDeduction}`);
  }

  return errors;
}
