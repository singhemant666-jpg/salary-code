'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateEmployee } from '@/actions/employees';
import { isDefaultTdsDesignation } from '@/lib/salary-calculator';
import { Save, ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import ClinicalSkillsInput from '@/components/ui/ClinicalSkillsInput';

function formatDateForInput(dateVal: any): string {
  if (!dateVal) return '';
  if (typeof dateVal === 'string') {
    return dateVal.split('T')[0];
  }
  if (dateVal instanceof Date && !isNaN(dateVal.getTime())) {
    return dateVal.toISOString().split('T')[0];
  }
  try {
    const d = new Date(dateVal);
    return isNaN(d.getTime()) ? '' : d.toISOString().split('T')[0];
  } catch {
    return '';
  }
}

interface EditEmployeeFormProps {
  employee: {
    id: string;
    employeeId: string;
    biometricId: string;
    name: string;
    dateOfBirth: Date | null;
    gender: string | null;
    mobile: string | null;
    email: string | null;
    panNumber: string | null;
    address: string | null;
    designation: string | null;
    department: string | null;
    joiningDate: Date | null;
    exitDate?: Date | null;
    status?: string;
    employmentType: string;
    branch: string | null;
    reportingManager: string | null;
    standardWorkingHours: number;
    bankName: string | null;
    accountNumber: string | null;
    ifscCode: string | null;
    accountHolderName: string | null;
    basicSalary: number;
    hra: number;
    conveyance: number;
    otherAllowance: number;
    initialSalary: number | null;
    incentiveEligible: boolean;
    overtimeEligible: boolean;
    otOnlyAfterShiftEnd?: boolean;
    suddenLeavePenalty: boolean;
    holdSalaryOnJoining?: boolean;
    strictLateRule?: boolean;
    sandwichRule?: boolean;
    missingPunchPenalty?: boolean;
    ptApplicable?: boolean;
    tdsEnabled?: boolean;
    tdsPercentage?: number;
    tdsMode?: string;
    tdsAmount?: number | null;
    openingPaidLeavesUsed?: number;
    salaryEffectiveDate?: string;
    salaryStructures?: any[];
  };
  returnUrl?: string;
  canSalary?: boolean;
  canTax?: boolean;
  canPolicies?: boolean;
}

export default function EditEmployeeForm({
  employee,
  returnUrl,
  canSalary = true,
  canTax = true,
  canPolicies = true,
}: EditEmployeeFormProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [initialSalary, setInitialSalary] = useState<number | string>(employee.initialSalary ?? '');
  const [basic, setBasic] = useState<number | string>(employee.basicSalary || '');
  const [hra, setHra] = useState<number | string>(employee.hra || '');
  const [conveyance, setConveyance] = useState<number | string>(employee.conveyance || '');
  const initialEffDate = employee.salaryEffectiveDate ? new Date(`${employee.salaryEffectiveDate}T00:00:00.000Z`) : new Date();
  const [effectiveMonth, setEffectiveMonth] = useState<number>(
    !isNaN(initialEffDate.getTime()) ? initialEffDate.getUTCMonth() + 1 : new Date().getMonth() + 1
  );
  const [effectiveYear, setEffectiveYear] = useState<number>(
    !isNaN(initialEffDate.getTime()) ? initialEffDate.getUTCFullYear() : new Date().getFullYear()
  );
  const [suddenLeavePenalty, setSuddenLeavePenalty] = useState<boolean>(
    employee.suddenLeavePenalty !== undefined ? Boolean(employee.suddenLeavePenalty) : true
  );
  const [ptApplicable, setPtApplicable] = useState<boolean>(
    employee.ptApplicable !== undefined ? Boolean(employee.ptApplicable) : true
  );
  const [overtimeEligible, setOvertimeEligible] = useState<boolean>(
    employee.overtimeEligible !== undefined ? Boolean(employee.overtimeEligible) : true
  );
  const [otOnlyAfterShiftEnd, setOtOnlyAfterShiftEnd] = useState<boolean>(
    Boolean(employee.otOnlyAfterShiftEnd)
  );

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setSuccess('');

    const form = e.currentTarget;
    const formData = new FormData(form);

    // Explicitly handle all boolean checkboxes so unchecked state isn't lost
    formData.set('strictLateRule', (form.elements.namedItem('strictLateRule') as HTMLInputElement)?.checked ? 'true' : 'false');
    formData.set('sandwichRule', (form.elements.namedItem('sandwichRule') as HTMLInputElement)?.checked ? 'true' : 'false');
    formData.set('missingPunchPenalty', (form.elements.namedItem('missingPunchPenalty') as HTMLInputElement)?.checked ? 'true' : 'false');
    formData.set('ptApplicable', ptApplicable ? 'true' : 'false');
    formData.set('suddenLeavePenalty', suddenLeavePenalty ? 'true' : 'false');
    formData.set('holdSalaryOnJoining', (form.elements.namedItem('holdSalaryOnJoining') as HTMLInputElement)?.checked ? 'true' : 'false');
    formData.set('incentiveEligible', (form.elements.namedItem('incentiveEligible') as HTMLInputElement)?.checked ? 'true' : 'false');
    formData.set('overtimeEligible', overtimeEligible ? 'true' : 'false');
    formData.set('otOnlyAfterShiftEnd', otOnlyAfterShiftEnd ? 'true' : 'false');

    const result = await updateEmployee(employee.id, formData);

    if (result.success) {
      setSuccess(result.message);
      const nextUrl = returnUrl
        ? `/dashboard/employees/${employee.id}?returnUrl=${encodeURIComponent(returnUrl)}`
        : `/dashboard/employees/${employee.id}`;
      setTimeout(() => router.push(nextUrl), 1200);
    } else {
      setError(result.message);
    }
    setLoading(false);
  };

  return (
    <form onSubmit={handleSubmit}>
      {error && (
        <div style={{
          padding: '0.875rem 1.25rem',
          background: 'rgba(239,68,68,0.1)',
          border: '1px solid rgba(239,68,68,0.2)',
          borderRadius: '10px',
          color: '#fca5a5',
          fontSize: '0.875rem',
          marginBottom: '1.5rem',
        }}>
          {error}
        </div>
      )}

      {success && (
        <div style={{
          padding: '0.875rem 1.25rem',
          background: 'rgba(34,197,94,0.1)',
          border: '1px solid rgba(34,197,94,0.2)',
          borderRadius: '10px',
          color: '#86efac',
          fontSize: '0.875rem',
          marginBottom: '1.5rem',
        }}>
          {success}
        </div>
      )}

      {/* Personal Information */}
      <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
        <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>Personal Information</h3>
        <div className="grid-3">
          <div className="form-group">
            <label className="form-label">Employee ID</label>
            <input name="employeeId" className="form-input" defaultValue={employee.employeeId} readOnly style={{ opacity: 0.7 }} />
          </div>
          <div className="form-group">
            <label className="form-label">Biometric ID (RS 70) *</label>
            <input name="biometricId" className="form-input" defaultValue={employee.biometricId} required />
          </div>
          <div className="form-group">
            <label className="form-label">Full Name *</label>
            <input name="name" className="form-input" defaultValue={employee.name} required />
          </div>
          <div className="form-group">
            <label className="form-label">Date of Birth</label>
            <input name="dateOfBirth" type="date" className="form-input" defaultValue={formatDateForInput(employee.dateOfBirth)} />
          </div>
          <div className="form-group">
            <label className="form-label">Gender</label>
            <select name="gender" className="form-select" defaultValue={employee.gender || ''}>
              <option value="">Select</option>
              <option value="MALE">Male</option>
              <option value="FEMALE">Female</option>
              <option value="OTHER">Other</option>
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Mobile Number</label>
            <input name="mobile" className="form-input" defaultValue={employee.mobile || ''} />
          </div>
          <div className="form-group">
            <label className="form-label">Email</label>
            <input name="email" type="email" className="form-input" defaultValue={employee.email || ''} />
          </div>
          <div className="form-group">
            <label className="form-label">PAN Card Number</label>
            <input name="panNumber" className="form-input" defaultValue={employee.panNumber || ''} placeholder="e.g. ABCDE1234F" style={{ textTransform: 'uppercase' }} />
          </div>
          <div className="form-group" style={{ gridColumn: 'span 2' }}>
            <label className="form-label">Address</label>
            <textarea name="address" className="form-textarea" defaultValue={employee.address || ''} rows={2} />
          </div>
        </div>
      </div>

      {/* Employment & Shift Information */}
      <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
        <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>Employment & Shift Settings</h3>
        <div className="grid-3">
          <div className="form-group">
            <label className="form-label">Designation</label>
            <input name="designation" className="form-input" defaultValue={employee.designation || ''} placeholder="e.g. Physiotherapist" />
          </div>
          <div className="form-group">
            <label className="form-label">Department</label>
            <input name="department" className="form-input" defaultValue={employee.department || ''} placeholder="e.g. Clinical" />
          </div>
          <div className="form-group">
            <label className="form-label">Joining Date</label>
            <input name="joiningDate" type="date" className="form-input" defaultValue={formatDateForInput(employee.joiningDate)} />
          </div>
          <div className="form-group">
            <label className="form-label">Exit / Relieving Date</label>
            <input
              name="exitDate"
              type="date"
              className="form-input"
              defaultValue={formatDateForInput((employee as any).exitDate)}
            />
            <span className="form-hint" style={{ color: '#06b6d4' }}>
              Last working day (exempts post-exit unworked days from 2x penalty)
            </span>
          </div>
          <div className="form-group">
            <label className="form-label">Status</label>
            <select name="status" className="form-select" defaultValue={(employee as any).status || 'ACTIVE'}>
              <option value="ACTIVE">Active</option>
              <option value="INACTIVE">Inactive</option>
              <option value="TERMINATED">Terminated / Left Company</option>
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Employment Type</label>
            <select name="employmentType" className="form-select" defaultValue={employee.employmentType}>
              <option value="FULL_TIME">Full Time</option>
              <option value="PART_TIME">Part Time</option>
              <option value="CONTRACT">Contract</option>
              <option value="INTERN">Intern</option>
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">Branch</label>
            <input name="branch" className="form-input" defaultValue={employee.branch || ''} />
          </div>
          <div className="form-group">
            <label className="form-label">Reporting Manager</label>
            <input name="reportingManager" className="form-input" defaultValue={employee.reportingManager || ''} />
          </div>
          <div className="form-group">
            <label className="form-label">Standard Working Hours *</label>
            <select name="standardWorkingHours" className="form-select" defaultValue={String(employee.standardWorkingHours || '9')}>
              <option value="9">9 Hours / day</option>
              <option value="8">8 Hours / day</option>
              <option value="8.5">8.5 Hours / day</option>
              <option value="10">10 Hours / day</option>
            </select>
            <span className="form-hint">Required hours for full-day shift</span>
          </div>
          <div className="form-group">
            <label className="form-label">Shift Start Time</label>
            <input
              name="shiftStartTime"
              type="time"
              className="form-input"
              defaultValue={(employee as any).shiftStartTime || '09:00'}
            />
            <span className="form-hint">Used for late arrival calculation</span>
          </div>
          <div className="form-group">
            <label className="form-label">Shift End Time</label>
            <input
              name="shiftEndTime"
              type="time"
              className="form-input"
              defaultValue={(employee as any).shiftEndTime || '18:00'}
            />
            <span className="form-hint">Used for early departure calculation</span>
          </div>
          <div className="form-group">
            <label className="form-label">Late Threshold (minutes)</label>
            <input
              name="lateThresholdMinutes"
              type="number"
              className="form-input"
              defaultValue={String((employee as any).lateThresholdMinutes ?? 10)}
            />
            <span className="form-hint">Minutes after shift start = late</span>
          </div>
          <div className="form-group">
            <label className="form-label">Half Day Threshold (hours)</label>
            <input
              name="halfDayThreshold"
              type="number"
              step="0.5"
              className="form-input"
              defaultValue={String((employee as any).halfDayThreshold ?? 5)}
            />
            <span className="form-hint">Minimum hours for half-day</span>
          </div>
          <div className="form-group">
            <label className="form-label">Overtime After (hours)</label>
            <input
              name="overtimeAfterHours"
              type="number"
              step="0.5"
              className="form-input"
              defaultValue={String((employee as any).overtimeAfterHours ?? employee.standardWorkingHours ?? 9)}
            />
            <span className="form-hint">Daily hours after which OT is counted</span>
          </div>
          <div className="form-group">
            <label className="form-label">Opening Paid Leaves Used (Already Availed)</label>
            <input
              name="openingPaidLeavesUsed"
              type="number"
              min="0"
              max="6"
              step="1"
              className="form-input"
              defaultValue={String((employee as any).openingPaidLeavesUsed ?? 0)}
            />
            <span className="form-hint">Leaves taken prior to software setup (deducted from balance)</span>
          </div>
          {canPolicies ? (
            <>
              <div className="form-group" style={{ gridColumn: 'span 3', padding: '0.875rem 1rem', background: 'rgba(234, 179, 8, 0.06)', borderRadius: '8px', border: '1px solid rgba(234, 179, 8, 0.2)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', cursor: 'pointer', margin: 0 }}>
                  <input
                    name="strictLateRule"
                    type="checkbox"
                    value="true"
                    defaultChecked={(employee as any).strictLateRule === true}
                    style={{ width: '1.1rem', height: '1.1rem', accentColor: '#eab308' }}
                  />
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                    Strict Late Coming Policy (5 Grace Days @ 10m; 6th+ Late = 0.5 Day LOP)
                  </span>
                </label>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.7rem' }}>
                  First 5 late arrivals past 10 minutes are allowed as grace (no deduction). After 5 grace days are exhausted, any late arrival results in a 0.5 day (half-day) salary deduction even if 1 minute late.
                </p>
              </div>
              <div className="form-group" style={{ gridColumn: 'span 3', padding: '0.875rem 1rem', background: 'rgba(124, 58, 237, 0.06)', borderRadius: '8px', border: '1px solid rgba(124, 58, 237, 0.2)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', cursor: 'pointer', margin: 0 }}>
                  <input
                    name="sandwichRule"
                    type="checkbox"
                    value="true"
                    defaultChecked={(employee as any).sandwichRule === true}
                    style={{ width: '1.1rem', height: '1.1rem', accentColor: '#7c3aed' }}
                  />
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                    Apply Sandwich Leave Rule (Weekly-offs between leaves/absences count as LOP)
                  </span>
                </label>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.7rem' }}>
                  When ON (checked), weekly-off days surrounded by absences or unpaid leaves are converted to LOP. When OFF (unchecked), the sandwich rule does not apply to this employee.
                </p>
              </div>
              <div className="form-group" style={{ gridColumn: 'span 3', padding: '0.875rem 1rem', background: 'rgba(6, 182, 212, 0.06)', borderRadius: '8px', border: '1px solid rgba(6, 182, 212, 0.2)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', cursor: 'pointer', margin: 0 }}>
                  <input
                    name="missingPunchPenalty"
                    type="checkbox"
                    value="true"
                    defaultChecked={(employee as any).missingPunchPenalty !== false}
                    style={{ width: '1.1rem', height: '1.1rem', accentColor: '#06b6d4' }}
                  />
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                    Missing Biometric Attendance Penalty (Failure to mark attendance incurs 0.5 Day Deduction)
                  </span>
                </label>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.7rem' }}>
                  When ON (checked, default), failure to punch in/out incurs 0.5 day salary deduction per missing punch date. When OFF (unchecked), this employee is exempt from missing punch deductions.
                </p>
              </div>
              <div className="form-group" style={{ gridColumn: 'span 3', padding: '0.875rem 1rem', background: 'rgba(239, 68, 68, 0.06)', borderRadius: '8px', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', cursor: 'pointer', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={suddenLeavePenalty}
                    onChange={(e) => setSuddenLeavePenalty(e.target.checked)}
                    style={{ width: '1.1rem', height: '1.1rem', accentColor: '#ef4444' }}
                  />
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                    Sudden Leave Penalty (2x Deduction for Unapproved / Uninformed Leaves)
                  </span>
                </label>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.7rem' }}>
                  When ON (checked, default), unapproved or sudden absences beyond grace limit incur double (2x) salary deduction. When OFF (unchecked), standard 1x LOP applies.
                </p>
              </div>
            </>
          ) : (
            <div className="form-group" style={{ gridColumn: 'span 3', padding: '0.875rem 1rem', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '8px', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.4rem', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '1rem' }}>🔒</span>
                <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.88rem' }}>
                  Attendance &amp; Penalty Policies (Restricted)
                </span>
                <span style={{ fontSize: '0.72rem', padding: '2px 8px', borderRadius: '4px', background: 'rgba(234, 179, 8, 0.15)', color: '#facc15', border: '1px solid rgba(234, 179, 8, 0.3)' }}>
                  Policy Permission Required to Modify
                </span>
              </div>
              <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: 0 }}>
                Strict Late: <strong>{(employee as any).strictLateRule === true ? 'Active' : 'Disabled'}</strong> · 
                Sandwich Rule: <strong>{(employee as any).sandwichRule ? 'Active' : 'Disabled'}</strong> · 
                Missing Punch: <strong>{(employee as any).missingPunchPenalty !== false ? 'Active' : 'Disabled'}</strong> · 
                Sudden Leave (2x): <strong>{employee.suddenLeavePenalty !== false ? 'Active' : 'Disabled'}</strong>
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Clinical Skills, Specializations & Modalities */}
      <ClinicalSkillsInput initialSkills={(employee as any).clinicalSkills} />

      {canSalary ? (
        <>
          {/* Salary Structure */}
          <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
          <div>
            <h3 style={{ margin: 0, color: 'var(--text-primary)' }}>Salary Structure</h3>
            <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: '0.25rem 0 0 0' }}>
              Specify the employee's basic salary structure and configuration.
            </p>
          </div>
        </div>

        <div className="grid-3">
          <div className="form-group">
            <label className="form-label">Basic Salary (₹) *</label>
            <input
              name="basicSalary"
              type="number"
              step="0.01"
              className="form-input"
              value={basic}
              onChange={(e) => setBasic(e.target.value)}
              required
            />
          </div>
          <div className="form-group">
            <label className="form-label">Initial Salary (Fixed) (₹)</label>
            <input
              name="initialSalary"
              type="number"
              step="0.01"
              className="form-input"
              value={initialSalary}
              onChange={(e) => setInitialSalary(e.target.value)}
            />
          </div>
          <div className="form-group">
            <label className="form-label">Effective From Payroll Month</label>
            <input
              type="hidden"
              name="salaryEffectiveDate"
              value={`${effectiveYear}-${String(effectiveMonth).padStart(2, '0')}-01`}
            />
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <select
                className="form-select"
                value={effectiveMonth}
                onChange={(e) => setEffectiveMonth(parseInt(e.target.value, 10))}
                style={{ flex: 1 }}
              >
                {[
                  'January', 'February', 'March', 'April', 'May', 'June',
                  'July', 'August', 'September', 'October', 'November', 'December',
                ].map((mName, idx) => (
                  <option key={idx + 1} value={idx + 1}>
                    {mName}
                  </option>
                ))}
              </select>
              <select
                className="form-select"
                value={effectiveYear}
                onChange={(e) => setEffectiveYear(parseInt(e.target.value, 10))}
                style={{ width: '100px' }}
              >
                {[2024, 2025, 2026, 2027, 2028].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
            </div>
            <p className="text-xs text-muted" style={{ marginTop: '0.2rem' }}>
              From which payroll month this salary applies. Prior months retain their historical salary.
            </p>
          </div>
          <input name="hra" type="hidden" value="0" />
          <input name="conveyance" type="hidden" value="0" />
          <input name="otherAllowance" type="hidden" value="0" />
          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
            <div className="form-checkbox-group">
              <input name="incentiveEligible" type="checkbox" value="true" className="form-checkbox" id="incentiveEligible" defaultChecked={employee.incentiveEligible} />
              <label htmlFor="incentiveEligible" className="form-label" style={{ marginBottom: 0 }}>Incentive Eligible</label>
            </div>
          </div>
          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
            <div className="form-checkbox-group">
              <input
                name="overtimeEligible"
                type="checkbox"
                value="true"
                className="form-checkbox"
                id="overtimeEligible"
                checked={overtimeEligible}
                onChange={(e) => setOvertimeEligible(e.target.checked)}
              />
              <label htmlFor="overtimeEligible" className="form-label" style={{ marginBottom: 0 }}>Overtime Eligible</label>
            </div>
          </div>
          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
            <div className="form-checkbox-group">
              <input
                name="otOnlyAfterShiftEnd"
                type="checkbox"
                value="true"
                className="form-checkbox"
                id="otOnlyAfterShiftEnd"
                checked={otOnlyAfterShiftEnd}
                onChange={(e) => setOtOnlyAfterShiftEnd(e.target.checked)}
              />
              <label htmlFor="otOnlyAfterShiftEnd" className="form-label" style={{ marginBottom: 0 }}>
                OT Only After Shift End
              </label>
            </div>
            <span className="form-hint" style={{ fontSize: '0.7rem', color: otOnlyAfterShiftEnd && !overtimeEligible ? '#f59e0b' : 'var(--text-secondary)', marginTop: '0.25rem', lineHeight: '1.3' }}>
              {otOnlyAfterShiftEnd && !overtimeEligible
                ? 'Requires "Overtime Eligible" checked to take effect.'
                : 'If both OT boxes are ticked, early arrival before shift start is excluded; only hours after shift ends count as OT.'}
            </span>
          </div>
          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
            <div className="form-checkbox-group">
              <input
                type="checkbox"
                className="form-checkbox"
                id="suddenLeavePenalty"
                checked={suddenLeavePenalty}
                onChange={(e) => setSuddenLeavePenalty(e.target.checked)}
              />
              <label htmlFor="suddenLeavePenalty" className="form-label" style={{ marginBottom: 0 }}>Apply Sudden Leave Penalty</label>
            </div>
          </div>
          <div className="form-group" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
            <div className="form-checkbox-group">
              <input name="holdSalaryOnJoining" type="checkbox" value="true" className="form-checkbox" id="holdSalaryOnJoining" defaultChecked={employee.holdSalaryOnJoining} />
              <label htmlFor="holdSalaryOnJoining" className="form-label" style={{ marginBottom: 0 }}>Hold 15-Day Salary at Joining</label>
            </div>
          </div>
        </div>
      </div>

      {/* TDS & Professional Tax (PT) Settings (Permission-Guarded) */}
      {canTax ? (
        <>
          {/* TDS Configuration (Profile-based) */}
          <div className="glass-card-static" style={{ marginBottom: '1.5rem', border: '1px solid rgba(59, 130, 246, 0.25)', background: 'rgba(59, 130, 246, 0.03)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span style={{ color: '#2563eb' }}>⚡</span> TDS Deduction Settings (Profile-based)
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: '0.25rem 0 0 0' }}>
                  Configure monthly TDS deduction behavior for this employee.
                </p>
              </div>
            </div>

            <div style={{ padding: '0.875rem 1rem', background: 'rgba(59, 130, 246, 0.05)', borderRadius: '8px', border: '1px solid rgba(59, 130, 246, 0.2)', marginBottom: '1rem' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', cursor: 'pointer', margin: 0 }}>
                <input
                  name="tdsEnabled"
                  type="checkbox"
                  value="true"
                  defaultChecked={employee.tdsEnabled === true}
                  style={{ width: '1.15rem', height: '1.15rem', accentColor: '#2563eb' }}
                />
                <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                  Enable TDS Deduction for this Employee {isDefaultTdsDesignation(employee.designation) ? '(Default 10% for Doctor / Physiotherapist)' : ''}
                </span>
              </label>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.75rem' }}>
                When enabled, TDS is automatically computed during monthly payroll calculation based on the options below (default 10% for Doctors &amp; Physiotherapists).
              </p>
            </div>

            <div className="grid-3">
              <div className="form-group">
                <label className="form-label">TDS Calculation Mode</label>
                <select name="tdsMode" className="form-select" defaultValue={employee.tdsMode || 'PERCENTAGE'}>
                  <option value="PERCENTAGE">Percentage of Net Salary (Default 10%)</option>
                  <option value="FIXED">Fixed Manual Amount (₹)</option>
                </select>
                <span className="form-hint">Choose percentage of net or fixed monthly amount</span>
              </div>
              <div className="form-group">
                <label className="form-label">TDS Percentage (%)</label>
                <input
                  name="tdsPercentage"
                  type="number"
                  step="0.01"
                  min="0"
                  max="100"
                  className="form-input"
                  defaultValue={employee.tdsPercentage !== undefined ? String(employee.tdsPercentage) : '10'}
                />
                <span className="form-hint">Default 10% calculated from net salary</span>
              </div>
              <div className="form-group">
                <label className="form-label">Fixed TDS Amount (₹)</label>
                <input
                  name="tdsAmount"
                  type="number"
                  step="0.01"
                  min="0"
                  className="form-input"
                  defaultValue={employee.tdsAmount !== null && employee.tdsAmount !== undefined ? String(employee.tdsAmount) : ''}
                  placeholder="e.g. 2500"
                />
                <span className="form-hint">Used if Fixed Mode is selected</span>
              </div>
            </div>
          </div>

          {/* Professional Tax (PT) Configuration (Profile-based) */}
          <div className="glass-card-static" style={{ marginBottom: '1.5rem', border: `1px solid ${ptApplicable ? 'rgba(6, 182, 212, 0.25)' : 'rgba(239, 68, 68, 0.25)'}`, background: ptApplicable ? 'rgba(6, 182, 212, 0.03)' : 'rgba(239, 68, 68, 0.03)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.75rem' }}>
              <div>
                <h3 style={{ margin: 0, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <span style={{ color: '#06b6d4' }}>🏛️</span> Professional Tax (PT) Deduction Settings
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: '0.25rem 0 0 0' }}>
                  Configure monthly Maharashtra Professional Tax applicability for this employee.
                </p>
              </div>
              <span style={{
                fontSize: '0.75rem',
                fontWeight: 700,
                padding: '3px 10px',
                borderRadius: '6px',
                backgroundColor: ptApplicable ? 'rgba(6, 182, 212, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                color: ptApplicable ? '#06b6d4' : '#f87171',
                border: `1px solid ${ptApplicable ? 'rgba(6, 182, 212, 0.3)' : 'rgba(239, 68, 68, 0.3)'}`,
              }}>
                {ptApplicable ? '✓ PT Applicable (Maharashtra Slabs)' : '✕ PT Exempt / Turned OFF (₹0)'}
              </span>
            </div>

            <div style={{ padding: '0.875rem 1rem', background: ptApplicable ? 'rgba(6, 182, 212, 0.06)' : 'rgba(239, 68, 68, 0.06)', borderRadius: '8px', border: `1px solid ${ptApplicable ? 'rgba(6, 182, 212, 0.2)' : 'rgba(239, 68, 68, 0.2)'}` }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', cursor: 'pointer', margin: 0 }}>
                <input
                  name="ptApplicable"
                  type="checkbox"
                  value="true"
                  checked={ptApplicable}
                  onChange={(e) => setPtApplicable(e.target.checked)}
                  style={{ width: '1.15rem', height: '1.15rem', accentColor: '#06b6d4' }}
                />
                <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                  Enable Professional Tax (PT) Deduction for this Employee
                </span>
              </label>
              <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.75rem', lineHeight: '1.45' }}>
                When ON (checked, standard for regular employees), Maharashtra PT is deducted monthly (₹200/month, ₹300 in Feb). When OFF (unchecked), this employee is completely exempt from Professional Tax (PT = ₹0).
              </p>
            </div>
          </div>
        </>
      ) : (
        <div className="glass-card-static" style={{ marginBottom: '1.5rem', background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.4rem', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '1.1rem' }}>🔒</span>
            <h3 style={{ margin: 0, color: 'var(--text-primary)', fontSize: '0.95rem' }}>
              Tax &amp; Deduction Settings (TDS &amp; PT)
            </h3>
            <span style={{ fontSize: '0.72rem', padding: '2px 8px', borderRadius: '4px', background: 'rgba(37, 99, 235, 0.15)', color: '#60a5fa', border: '1px solid rgba(37, 99, 235, 0.3)' }}>
              Tax Permission Required to Modify
            </span>
          </div>
          <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', margin: 0 }}>
            TDS Deduction: <strong>{employee.tdsEnabled ? `Active (${employee.tdsMode === 'FIXED' ? `Fixed ₹${employee.tdsAmount}` : `${employee.tdsPercentage ?? 10}%`})` : 'Disabled'}</strong> · 
            Professional Tax (PT): <strong>{employee.ptApplicable !== false ? 'Active (Maharashtra Slabs)' : 'Exempt (₹0)'}</strong>
          </p>
        </div>
      )}

      {/* Bank Details */}
      <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
        <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>Bank Details</h3>
        <div className="grid-3">
          <div className="form-group">
            <label className="form-label">Bank Name</label>
            <input name="bankName" className="form-input" defaultValue={employee.bankName || ''} />
          </div>
          <div className="form-group">
            <label className="form-label">Account Number</label>
            <input name="accountNumber" className="form-input" defaultValue={employee.accountNumber || ''} />
          </div>
          <div className="form-group">
            <label className="form-label">IFSC Code</label>
            <input name="ifscCode" className="form-input" defaultValue={employee.ifscCode || ''} />
          </div>
          <div className="form-group">
            <label className="form-label">Account Holder Name</label>
            <input name="accountHolderName" className="form-input" defaultValue={employee.accountHolderName || ''} />
          </div>
        </div>
      </div>
    </>
  ) : (
    <>
      <input type="hidden" name="basicSalary" value={employee.basicSalary} />
      <input type="hidden" name="initialSalary" value={employee.initialSalary ?? ''} />
      <input type="hidden" name="hra" value={employee.hra} />
      <input type="hidden" name="conveyance" value={employee.conveyance} />
      <input type="hidden" name="otherAllowance" value={employee.otherAllowance} />
      <input type="hidden" name="salaryEffectiveDate" value={employee.salaryEffectiveDate || ''} />
      <input type="hidden" name="overtimeEligible" value={employee.overtimeEligible ? 'true' : 'false'} />
      <input type="hidden" name="otOnlyAfterShiftEnd" value={employee.otOnlyAfterShiftEnd ? 'true' : 'false'} />
      <input type="hidden" name="bankName" value={employee.bankName || ''} />
      <input type="hidden" name="accountNumber" value={employee.accountNumber || ''} />
      <input type="hidden" name="ifscCode" value={employee.ifscCode || ''} />
      <input type="hidden" name="accountHolderName" value={employee.accountHolderName || ''} />
    </>
  )}

      <div className="flex-gap" style={{ justifyContent: 'flex-end' }}>
        <Link
          href={returnUrl ? `/dashboard/employees/${employee.id}?returnUrl=${encodeURIComponent(returnUrl)}` : `/dashboard/employees/${employee.id}`}
          className="btn btn-secondary"
          style={{ textDecoration: 'none' }}
        >
          Cancel
        </Link>
        <button type="submit" className="btn btn-primary btn-lg" disabled={loading}>
          <Save size={16} />
          {loading ? 'Saving Changes...' : 'Save Changes'}
        </button>
      </div>
    </form>
  );
}
