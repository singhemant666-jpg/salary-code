export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { getPayrollById, approvePayroll, finalizePayroll, calculateEmployeePayroll, getPaidLeaveBalance, getPayrollSettings } from '@/actions/payroll';
import { formatINR, getMonthName, decimalHoursToHHMMString, decimalHoursToReadableString } from '@/lib/currency-utils';
import { isDoctorProfession } from '@/lib/salary-calculator';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import PayrollDetailActions from './PayrollDetailActions';
import SalaryCalculationBreakdown from './SalaryCalculationBreakdown';
import EditDeductionsModal from '../EditDeductionsModal';
import PayrollBackButton from '../PayrollBackButton';

export default async function PayrollDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams?: Promise<Record<string, string | undefined>>;
}) {
  const [{ id }, sParams] = await Promise.all([
    params,
    searchParams ? searchParams : Promise.resolve({} as Record<string, string | undefined>),
  ]);
  const returnUrl = sParams.returnUrl;
  const [payroll, settings] = await Promise.all([
    getPayrollById(id),
    getPayrollSettings(),
  ]);

  if (!payroll) notFound();

  const emp = payroll.employee;

  // Fetch paid leave balance for this employee (6/year, 1 per 2-month period)
  const leaveBalance = await getPaidLeaveBalance(
    payroll.employeeId,
    payroll.year,
    payroll.month,
    payroll.id
  );
  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <PayrollBackButton
            returnUrl={returnUrl}
            defaultMonth={payroll.month}
            defaultYear={payroll.year}
          />
          <div>
            <h1 className="page-title">{emp.name} — {getMonthName(payroll.month)} {payroll.year}</h1>
            <p className="page-subtitle">{emp.employeeId} · {emp.designation || 'Employee'}</p>
          </div>
        </div>
        <PayrollDetailActions payrollId={payroll.id} status={payroll.status} />
      </div>

      {/* Status */}
      <div style={{ marginBottom: '1.5rem' }}>
        <span className={`badge badge-${payroll.status === 'APPROVED' ? 'approved' : payroll.status === 'FINALIZED' ? 'finalized' : payroll.status === 'CALCULATED' ? 'calculated' : 'draft'}`} style={{ fontSize: '0.8125rem', padding: '0.375rem 1rem' }}>
          {payroll.status.replace(/_/g, ' ')}
        </span>
      </div>

      <div className="grid-2" style={{ gap: '1.5rem' }}>
        {/* Attendance Summary */}
        <div className="glass-card-static">
          <h3 style={{ marginBottom: '1rem', color: 'var(--text-primary)', fontWeight: 700 }}>Attendance Summary</h3>
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            <InfoRow label="Total Days" value={String(payroll.totalDays)} />
            <InfoRow label="Present Days" value={String(payroll.presentDays)} color="#16a34a" />
            <InfoRow label="Paid Leave" value={String(payroll.paidLeaveDays)} color="#2563eb" />
            <InfoRow label="Weekly Offs" value={String(payroll.weeklyOffs)} />
            <InfoRow label="Holidays" value={String(payroll.holidays)} />
            <InfoRow label="LOP Days" value={String(Number(payroll.lopDays))} color="#d97706" />
            {Number((payroll as any).missingPunchDays) > 0 && (
              <InfoRow
                label="Missing Biometric Attendance"
                value={`${Number((payroll as any).missingPunchDays)} day(s) (Half-Day Deduction: ${Number((payroll as any).missingPunchDays) * 0.5}d LOP)`}
                color="#f59e0b"
              />
            )}
            {Number((payroll as any).sandwichedDays) > 0 && (
              <InfoRow
                label={`Sandwich Rule (${Number((payroll as any).sandwichedDays)}d)`}
                value={`${Number((payroll as any).sandwichedDays)} Weekly-off(s) → LOP`}
                color="#dc2626"
              />
            )}
            {Number((payroll as any).paidLeaveAdjustment) > 0 && (
              <InfoRow
                label={`UNUSED LEAVE (${Number((payroll as any).paidLeaveAdjustment)}d)`}
                value={`+${formatINR(Math.round(Number((payroll as any).paidLeaveAdjustment) * (Number(payroll.basicSalary || 0) / 30) * 100) / 100)} (Earnings)`}
                color="#16a34a"
              />
            )}
            <InfoRow label="Overtime Hours" value={`${Number(payroll.overtimeHours)}h`} color="#0891b2" />
            {Number((payroll as any).totalWorkingHours || 0) > 0 && (() => {
              const twh = Number((payroll as any).totalWorkingHours);
              const twhH = Math.floor(twh);
              const twhM = Math.round((twh - twhH) * 100);
              const twhDecimal = twhH + twhM / 60;
              const presDaysNum = Number(payroll.presentDays);
              const avgDecimal = presDaysNum > 0 ? twhDecimal / presDaysNum : 0;
              return (
                <>
                  <InfoRow
                    label="Total Hours Worked"
                    value={`${twhH}h ${twhM}m (${twhDecimal.toFixed(2)}h)`}
                  />
                  <InfoRow
                    label="Average Working Hours"
                    value={`${avgDecimal.toFixed(2)}h / day (${twhDecimal.toFixed(2)}h / ${presDaysNum} days)`}
                    color="#0891b2"
                  />
                </>
              );
            })()}
          </div>
        </div>

        {/* Earnings */}
        <div className="glass-card-static">
          <h3 style={{ marginBottom: '1rem', color: '#16a34a', fontWeight: 700 }}>Earnings</h3>
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            <InfoRow label="Basic Salary" value={formatINR(Number(payroll.basicSalary))} />
            <InfoRow
              label="Per-Day Salary Rate"
              value={`${formatINR(Number(payroll.basicSalary) / 30)} / day (${formatINR(Number(payroll.basicSalary))} ÷ 30)`}
              color="#2563eb"
            />
            <InfoRow
              label="Hourly Rate"
              value={`₹${((Number(payroll.basicSalary) / 30) / Number(emp.standardWorkingHours || 9)).toFixed(3)} / hr (${formatINR(Number(payroll.basicSalary) / 30)} ÷ ${emp.standardWorkingHours || 9}h)`}
              color="#7c3aed"
            />
            {Number(payroll.incentiveAmount) > 0 && (
              <InfoRow label="Incentive" value={formatINR(Number(payroll.incentiveAmount))} color="#16a34a" />
            )}
            {Number(payroll.bonusAmount) > 0 && (
              <InfoRow label="Bonus" value={formatINR(Number(payroll.bonusAmount))} color="#16a34a" />
            )}
            {Number(payroll.overtimeAmount) > 0 && (
              <InfoRow label="Overtime" value={formatINR(Number(payroll.overtimeAmount))} color="#0891b2" />
            )}
            {Number((payroll as any).holdSalaryReleaseAmount) > 0 && (
              <InfoRow label="Refund of Joining Salary Hold" value={formatINR(Number((payroll as any).holdSalaryReleaseAmount))} color="#16a34a" />
            )}
            <div style={{ borderTop: '1px solid var(--border-primary)', paddingTop: '0.75rem', marginTop: '0.25rem' }}>
              <InfoRow label="GROSS SALARY" value={formatINR(Number(payroll.grossSalary))} bold />
            </div>
          </div>
        </div>

        {/* Deductions */}
        <div className="glass-card-static">
          <div className="flex-between" style={{ marginBottom: '1rem' }}>
            <h3 style={{ color: '#dc2626', fontWeight: 700 }}>Deductions</h3>
            <EditDeductionsModal
              payroll={{
                id: payroll.id,
                employeeName: emp.name,
                employeeId: emp.employeeId,
                designation: emp.designation,
                ptApplicable: (emp as any)?.ptApplicable !== false,
                tdsEnabled: Boolean((emp as any)?.tdsEnabled),
                tdsPercentage: (emp as any)?.tdsPercentage !== null && (emp as any)?.tdsPercentage !== undefined ? Number((emp as any).tdsPercentage) : 10,
                tdsMode: (emp as any)?.tdsMode || 'PERCENTAGE',
                tdsAmount: (emp as any)?.tdsAmount !== null && (emp as any)?.tdsAmount !== undefined ? Number((emp as any).tdsAmount) : undefined,
                isTdsCustomized: Boolean((payroll as any).isTdsCustomized),
                grossSalary: Number(payroll.grossSalary),
                lopDeduction: Number(payroll.lopDeduction),
                lopDays: Number(payroll.lopDays),
                isLopCustomized: Boolean((payroll as any).isLopCustomized),
                manualLopDays: (payroll as any).manualLopDays !== null && (payroll as any).manualLopDays !== undefined ? Number((payroll as any).manualLopDays) : undefined,
                manualLopAmount: (payroll as any).manualLopAmount !== null && (payroll as any).manualLopAmount !== undefined ? Number((payroll as any).manualLopAmount) : undefined,
                additionalEarningAmount: Number((payroll as any).additionalEarningAmount || payroll.bonusAmount || 0),
                additionalEarningName: (payroll as any).additionalEarningName || (payroll as any).bonusReason || null,
                bonusAmount: Number(payroll.bonusAmount || 0),
                bonusReason: (payroll as any).bonusReason || null,
                shortHoursDeduction: Number((payroll as any).shortHoursDeduction || 0),
                shortWorkingHours: Number((payroll as any).shortWorkingHours || 0),
                waiveShortHoursDeduction: Boolean((payroll as any).waiveShortHoursDeduction),
                advanceDeduction: Number(payroll.advanceDeduction),
                otherDeduction: Number(payroll.otherDeduction),
                otherDeductionNote: payroll.otherDeductionNote,
                pfDeduction: Number(payroll.pfDeduction),
                tdsDeduction: Number((payroll as any).tdsDeduction || 0),
                ptDeduction: Number((payroll as any).ptDeduction || 0),
                totalDeduction: Number(payroll.totalDeduction),
                netSalary: Number(payroll.netSalary),
                basicSalary: Number(payroll.basicSalary),
                paidLeaveAdjustment: Number((payroll as any).paidLeaveAdjustment || 0),
                holdSalaryDeduction: Number((payroll as any).holdSalaryDeduction || 0),
                isHoldSalaryCustomized: Boolean((payroll as any).isHoldSalaryCustomized),
                holdSalaryReleaseAmount: Number((payroll as any).holdSalaryReleaseAmount || 0),
                holdSalaryReleaseReason: (payroll as any).holdSalaryReleaseReason || null,
                latePenaltyDeduction: Number((payroll as any).latePenaltyDeduction || 0),
                latePenaltyDays: Number((payroll as any).latePenaltyDays || 0),
                lateCount: Number((payroll as any).lateCount || 0),
                waiveLatePenaltyDeduction: Boolean((payroll as any).waiveLatePenaltyDeduction),
                suddenLeavePenaltyDeduction: Number((payroll as any).suddenLeavePenaltyDeduction || 0),
                suddenLeavePenaltyDays: Number((payroll as any).suddenLeavePenaltyDays || 0),
                waiveSuddenLeaveDeduction: Boolean((payroll as any).waiveSuddenLeaveDeduction),
                waiveLopDeduction: Boolean((payroll as any).waiveLopDeduction),
                waivePtDeduction: Boolean((payroll as any).waivePtDeduction),
                missingPunchDays: Number((payroll as any).missingPunchDays || 0),
                waiveMissingPunchDeduction: Boolean((payroll as any).waiveMissingPunchDeduction),
                waiveMissingPunchReason: (payroll as any).waiveMissingPunchReason || null,
                waiveLatePenaltyReason: (payroll as any).waiveLatePenaltyReason || null,
                waiveSuddenLeaveReason: (payroll as any).waiveSuddenLeaveReason || null,
                waiveShortHoursReason: (payroll as any).waiveShortHoursReason || null,
                waiveLopReason: (payroll as any).waiveLopReason || null,
                waivePtReason: (payroll as any).waivePtReason || null,
              }}
              leaveBalance={leaveBalance}
            />
          </div>
          <div style={{ display: 'grid', gap: '0.75rem' }}>
            {Number(payroll.lopDeduction) > 0 ? (
              <InfoRow label="LOP Deduction" value={formatINR(Number(payroll.lopDeduction))} color="#dc2626" />
            ) : (payroll as any).waiveLopDeduction ? (
              <InfoRow label="LOP Deduction" value="Waived (₹0)" color="#16a34a" />
            ) : null}
            {Number((payroll as any).missingPunchDays) > 0 && (
              Boolean((payroll as any).waiveMissingPunchDeduction) ? (
                <InfoRow
                  label={`Missing Biometric Attendance (${(payroll as any).missingPunchDays} day${Number((payroll as any).missingPunchDays) > 1 ? 's' : ''})`}
                  value={`Waived (₹0)${(payroll as any).waiveMissingPunchReason ? ` • ${(payroll as any).waiveMissingPunchReason}` : ''}`}
                  color="#16a34a"
                />
              ) : (
                <InfoRow
                  label={`Missing Biometric Attendance (${(payroll as any).missingPunchDays} day${Number((payroll as any).missingPunchDays) > 1 ? 's' : ''} / ${Number((payroll as any).missingPunchDays) * 0.5}d LOP)`}
                  value={formatINR(Math.round(Number((payroll as any).missingPunchDays) * 0.5 * (Number(payroll.basicSalary || payroll.grossSalary || 0) / 30) * 100) / 100)}
                  color="#f59e0b"
                />
              )
            )}
            {Number((payroll as any).latePenaltyDeduction) > 0 ? (
              <InfoRow
                label={`Late Coming Penalty (${(payroll as any).latePenaltyDays || 0}d)`}
                value={formatINR(Number((payroll as any).latePenaltyDeduction))}
                color="#dc2626"
              />
            ) : (payroll as any).waiveLatePenaltyDeduction ? (
              <InfoRow
                label="Late Coming Penalty"
                value="Waived (₹0)"
                color="#16a34a"
              />
            ) : null}
            {Number((payroll as any).suddenLeavePenaltyDeduction) > 0 ? (
              <InfoRow
                label={`Sudden Leave Double Deduction (2x)`}
                value={formatINR(Number((payroll as any).suddenLeavePenaltyDeduction))}
                color="#dc2626"
              />
            ) : (payroll as any).waiveSuddenLeaveDeduction ? (
              <InfoRow
                label="Sudden Leave Double Deduction (2x)"
                value="Waived (₹0)"
                color="#16a34a"
              />
            ) : null}
            {Number((payroll as any).shortHoursDeduction) > 0 ? (
              <InfoRow
                label={`Short Working Hours (${decimalHoursToHHMMString((payroll as any).shortWorkingHours)} / ${decimalHoursToReadableString((payroll as any).shortWorkingHours)})`}
                value={formatINR(Number((payroll as any).shortHoursDeduction))}
                color="#dc2626"
              />
            ) : (payroll as any).waiveShortHoursDeduction ? (
              <InfoRow
                label="Short Working Hours"
                value="Waived (₹0)"
                color="#16a34a"
              />
            ) : null}
            {Number((payroll as any).ptDeduction) > 0 ? (
              <InfoRow label="Professional Tax (PT)" value={formatINR(Number((payroll as any).ptDeduction))} color="#dc2626" />
            ) : (payroll as any).waivePtDeduction ? (
              <InfoRow label="Professional Tax (PT)" value="Waived (₹0)" color="#16a34a" />
            ) : (emp.ptApplicable === false) ? (
              <InfoRow label="Professional Tax (PT)" value="Exempt (₹0 — Profile Turned OFF)" color="#06b6d4" />
            ) : (isDoctorProfession(emp.designation) && Number((payroll as any).tdsDeduction || 0) > 0) ? (
              <InfoRow label="Professional Tax (PT)" value="Exempt (₹0 — Doctor with TDS)" color="#06b6d4" />
            ) : null}
            {Number((payroll as any).holdSalaryDeduction) > 0 && (
              <InfoRow
                label="Unpaid salary (SD)"
                value={formatINR(Number((payroll as any).holdSalaryDeduction))}
                color="#d97706"
              />
            )}
            {Number(payroll.advanceDeduction) > 0 && (
              <InfoRow label="Advance" value={formatINR(Number(payroll.advanceDeduction))} color="#dc2626" />
            )}
            {Number(payroll.loanDeduction) > 0 && (
              <InfoRow label="Loan" value={formatINR(Number(payroll.loanDeduction))} color="#dc2626" />
            )}
            {Number(payroll.otherDeduction) > 0 && (
              <InfoRow label="Other Deduction" value={formatINR(Number(payroll.otherDeduction))} color="#dc2626" />
            )}
            {Number(payroll.pfDeduction) > 0 && (
              <InfoRow label="ESIC" value={formatINR(Number(payroll.pfDeduction))} color="#dc2626" />
            )}
            <div style={{ borderTop: '1px solid var(--border-primary)', paddingTop: '0.75rem', marginTop: '0.25rem' }}>
              <InfoRow label="TOTAL DEDUCTION" value={formatINR(Number(payroll.totalDeduction))} bold color="#dc2626" />
            </div>
            {Number((payroll as any).tdsDeduction) > 0 && (
              <div style={{ marginTop: '0.75rem', padding: '0.6rem 0.75rem', background: 'rgba(59, 130, 246, 0.08)', borderRadius: '8px', border: '1px solid rgba(59, 130, 246, 0.25)' }}>
                <InfoRow label="Tax Deducted at Source (TDS)" value={formatINR(Number((payroll as any).tdsDeduction))} color="#2563eb" />
                <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', display: 'block', marginTop: '0.2rem' }}>
                  Recorded separately, not deducted from Net Salary Payable.
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Net Salary */}
        <div className="glass-card-static" style={{ borderColor: 'rgba(8,145,178,0.3)' }}>
          <h3 style={{ marginBottom: '1rem', color: '#0891b2', fontWeight: 700 }}>Net Salary</h3>
          <div style={{
            fontSize: '2.25rem',
            fontWeight: 800,
            color: '#0891b2',
            textAlign: 'center',
            padding: '1.25rem 0',
          }}>
            {formatINR(Number(payroll.netSalary))}
          </div>
          <div style={{ textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.875rem', fontWeight: 500 }}>
            Gross {formatINR(Number(payroll.grossSalary))} − Deductions {formatINR(Number(payroll.totalDeduction))}
          </div>
        </div>
      </div>

      {/* Salary Calculation & Step-by-Step Multiplication Breakdown */}
      <SalaryCalculationBreakdown
        payroll={payroll}
        employee={emp}
        suddenLeaveAllowedCount={Number(settings.sudden_leave_allowed_count ?? 3)}
        lateRuleMode={settings.late_rule_mode || 'WITH_THRESHOLD'}
        lateGraceLimit={Number(settings.late_allowed_grace_count ?? 5)}
        lateThresholdMinutes={Number((emp as any).lateThresholdMinutes ?? settings.late_threshold_minutes ?? 10)}
      />
    </div>
  );
}

function InfoRow({ label, value, color, bold }: { label: string; value: string; color?: string; bold?: boolean }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
      <span className="text-sm" style={{ color: 'var(--text-secondary)', fontWeight: bold ? 700 : 500 }}>{label}</span>
      <span style={{ fontWeight: bold ? 700 : 600, color: color || 'var(--text-primary)', fontSize: bold ? '1rem' : '0.875rem' }}>
        {value}
      </span>
    </div>
  );
}
