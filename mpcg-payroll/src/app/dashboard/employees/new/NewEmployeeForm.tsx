'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { createEmployee } from '@/actions/employees';
import { isDefaultTdsDesignation, isDoctorProfession } from '@/lib/salary-calculator';
import { ArrowLeft, Save } from 'lucide-react';
import Link from 'next/link';
import EmployeeBackButton from '../EmployeeBackButton';
import ClinicalSkillsInput from '@/components/ui/ClinicalSkillsInput';

interface NewEmployeeFormProps {
  canSalary?: boolean;
  canTax?: boolean;
  canPolicies?: boolean;
}

export default function NewEmployeeForm({
  canSalary = true,
  canTax = true,
  canPolicies = true,
}: NewEmployeeFormProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [initialSalary, setInitialSalary] = useState<number | string>('');
  const [basic, setBasic] = useState<number | string>('');
  const [hra, setHra] = useState<number | string>('');
  const [conveyance, setConveyance] = useState<number | string>('');

  const [designation, setDesignation] = useState('');
  const [tdsEnabledManuallyChanged, setTdsEnabledManuallyChanged] = useState(false);
  const [tdsEnabled, setTdsEnabled] = useState(false);
  const [ptApplicable, setPtApplicable] = useState(true);
  const [ptManuallyChanged, setPtManuallyChanged] = useState(false);

  const [suddenLeavePenalty, setSuddenLeavePenalty] = useState<boolean>(true);
  const [overtimeEligible, setOvertimeEligible] = useState<boolean>(true);
  const [otOnlyAfterShiftEnd, setOtOnlyAfterShiftEnd] = useState<boolean>(false);

  const isDocOrPhysio = isDefaultTdsDesignation(designation);

  useEffect(() => {
    if (!tdsEnabledManuallyChanged) {
      setTdsEnabled(isDocOrPhysio);
    }
    if (!ptManuallyChanged) {
      const isDoc = isDoctorProfession(designation);
      const willHaveTds = tdsEnabledManuallyChanged ? tdsEnabled : isDocOrPhysio;
      setPtApplicable(!(isDoc && willHaveTds));
    }
  }, [designation, isDocOrPhysio, tdsEnabled, tdsEnabledManuallyChanged, ptManuallyChanged]);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setSuccess('');

    const form = e.currentTarget;
    const formData = new FormData(form);

    if (canPolicies) {
      formData.set('strictLateRule', (form.elements.namedItem('strictLateRule') as HTMLInputElement)?.checked ? 'true' : 'false');
      formData.set('sandwichRule', (form.elements.namedItem('sandwichRule') as HTMLInputElement)?.checked ? 'true' : 'false');
      formData.set('missingPunchPenalty', (form.elements.namedItem('missingPunchPenalty') as HTMLInputElement)?.checked ? 'true' : 'false');
      formData.set('suddenLeavePenalty', suddenLeavePenalty ? 'true' : 'false');
    }

    if (canTax) {
      formData.set('ptApplicable', ptApplicable ? 'true' : 'false');
    }

    if (canSalary) {
      formData.set('holdSalaryOnJoining', (form.elements.namedItem('holdSalaryOnJoining') as HTMLInputElement)?.checked ? 'true' : 'false');
      formData.set('incentiveEligible', (form.elements.namedItem('incentiveEligible') as HTMLInputElement)?.checked ? 'true' : 'false');
      formData.set('overtimeEligible', overtimeEligible ? 'true' : 'false');
      formData.set('otOnlyAfterShiftEnd', otOnlyAfterShiftEnd ? 'true' : 'false');
    }

    const res = await createEmployee(formData);
    setLoading(false);

    if (res.success) {
      setSuccess('Employee created successfully! Redirecting...');
      setTimeout(() => {
        const empId = (res as any).data?.id;
        router.push(empId ? `/dashboard/employees/${empId}` : '/dashboard/employees');
      }, 1000);
    } else {
      setError(res.message || 'Failed to create employee');
    }
  };

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <EmployeeBackButton fallbackHref="/dashboard/employees" />
          <div>
            <h1 className="page-title">Add New Employee</h1>
            <p className="page-subtitle">Onboard a new employee to the organization</p>
          </div>
        </div>
      </div>

      {error && (
        <div className="alert alert-error" style={{ marginBottom: '1.5rem' }}>
          {error}
        </div>
      )}

      {success && (
        <div className="alert alert-success" style={{ marginBottom: '1.5rem' }}>
          {success}
        </div>
      )}

      <form onSubmit={handleSubmit}>
        {/* Basic Information */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
          <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>Personal Information</h3>
          <div className="grid-3">
            <div className="form-group">
              <label className="form-label">Full Name *</label>
              <input name="name" className="form-input" required placeholder="John Doe" />
            </div>
            <div className="form-group">
              <label className="form-label">Employee ID *</label>
              <input name="employeeId" className="form-input" required placeholder="EMP-001" />
            </div>
            <div className="form-group">
              <label className="form-label">Biometric Machine ID *</label>
              <input name="biometricId" className="form-input" required placeholder="101" />
              <span className="form-hint">Device punch log ID number</span>
            </div>
            <div className="form-group">
              <label className="form-label">Date of Birth</label>
              <input name="dateOfBirth" type="date" className="form-input" />
            </div>
            <div className="form-group">
              <label className="form-label">Gender</label>
              <select name="gender" className="form-select" defaultValue="">
                <option value="" disabled>Select Gender</option>
                <option value="MALE">Male</option>
                <option value="FEMALE">Female</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Mobile Number</label>
              <input name="mobile" type="tel" className="form-input" placeholder="+91 9876543210" />
            </div>
            <div className="form-group">
              <label className="form-label">Email Address</label>
              <input name="email" type="email" className="form-input" placeholder="john.doe@company.com" />
            </div>
            <div className="form-group">
              <label className="form-label">PAN Number</label>
              <input name="panNumber" className="form-input" placeholder="ABCDE1234F" style={{ textTransform: 'uppercase' }} />
            </div>
            <div className="form-group" style={{ gridColumn: 'span 2' }}>
              <label className="form-label">Address</label>
              <input name="address" className="form-input" placeholder="Current residential address" />
            </div>
          </div>
        </div>

        {/* Employment & Shift Configuration */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
          <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>Employment &amp; Shift Configuration</h3>
          <div className="grid-3">
            <div className="form-group">
              <label className="form-label">Department *</label>
              <input name="department" className="form-input" required placeholder="Engineering" />
            </div>
            <div className="form-group">
              <label className="form-label">Designation *</label>
              <input
                name="designation"
                className="form-input"
                required
                placeholder="Software Engineer"
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
              />
              {isDocOrPhysio && (
                <span className="form-hint" style={{ color: '#2563eb', fontWeight: 600 }}>
                  ⚡ Doctor / Physiotherapist (Auto-configures 10% TDS)
                </span>
              )}
            </div>
            <div className="form-group">
              <label className="form-label">Joining Date *</label>
              <input name="joiningDate" type="date" className="form-input" required />
            </div>
            <div className="form-group">
              <label className="form-label">Exit / Relieving Date</label>
              <input name="exitDate" type="date" className="form-input" />
              <span className="form-hint" style={{ color: '#06b6d4' }}>
                Last working day (exempts post-exit unworked days from 2x penalty)
              </span>
            </div>
            <div className="form-group">
              <label className="form-label">Status</label>
              <select name="status" className="form-select" defaultValue="ACTIVE">
                <option value="ACTIVE">Active</option>
                <option value="INACTIVE">Inactive</option>
                <option value="TERMINATED">Terminated / Left Company</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Employment Type</label>
              <select name="employmentType" className="form-select" defaultValue="FULL_TIME">
                <option value="FULL_TIME">Full Time</option>
                <option value="PART_TIME">Part Time</option>
                <option value="CONTRACT">Contract</option>
                <option value="INTERN">Intern</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Branch</label>
              <input name="branch" className="form-input" placeholder="Main Office" />
            </div>
            <div className="form-group">
              <label className="form-label">Reporting Manager</label>
              <input name="reportingManager" className="form-input" placeholder="Manager Name" />
            </div>
            <div className="form-group">
              <label className="form-label">Standard Working Hours *</label>
              <select name="standardWorkingHours" className="form-select" defaultValue="9">
                <option value="9">9 Hours / day</option>
                <option value="8">8 Hours / day</option>
                <option value="8.5">8.5 Hours / day</option>
                <option value="10">10 Hours / day</option>
              </select>
              <span className="form-hint">Required hours for full-day shift</span>
            </div>
            <div className="form-group">
              <label className="form-label">Shift Start Time</label>
              <input name="shiftStartTime" type="time" className="form-input" defaultValue="09:00" />
              <span className="form-hint">Used for late arrival calculation</span>
            </div>
            <div className="form-group">
              <label className="form-label">Shift End Time</label>
              <input name="shiftEndTime" type="time" className="form-input" defaultValue="18:00" />
              <span className="form-hint">Used for early departure calculation</span>
            </div>
            <div className="form-group">
              <label className="form-label">Late Threshold (minutes)</label>
              <input name="lateThresholdMinutes" type="number" className="form-input" defaultValue="10" />
              <span className="form-hint">Minutes after shift start = late</span>
            </div>
            <div className="form-group">
              <label className="form-label">Half Day Threshold (hours)</label>
              <input name="halfDayThreshold" type="number" step="0.5" className="form-input" defaultValue="5" />
              <span className="form-hint">Minimum hours for half-day</span>
            </div>
            <div className="form-group">
              <label className="form-label">Overtime After (hours)</label>
              <input name="overtimeAfterHours" type="number" step="0.5" className="form-input" defaultValue="9" />
              <span className="form-hint">Daily hours after which OT is counted</span>
            </div>
            <div className="form-group">
              <label className="form-label">Opening Paid Leaves Used (Already Availed)</label>
              <input name="openingPaidLeavesUsed" type="number" min="0" max="6" step="1" className="form-input" defaultValue="0" />
              <span className="form-hint">Leaves taken prior to software setup (deducted from balance)</span>
            </div>

            {/* Attendance & Penalty Policies (Permission-Guarded) */}
            {canPolicies ? (
              <>
                <div className="form-group" style={{ gridColumn: 'span 3', padding: '0.875rem 1rem', background: 'rgba(234, 179, 8, 0.06)', borderRadius: '8px', border: '1px solid rgba(234, 179, 8, 0.2)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.625rem', cursor: 'pointer', margin: 0 }}>
                    <input
                      name="strictLateRule"
                      type="checkbox"
                      value="true"
                      defaultChecked={true}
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
                      defaultChecked={false}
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
                      defaultChecked={true}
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
                    Standard Company Defaults Apply
                  </span>
                </div>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: 0 }}>
                  Strict Late (Active) · Sandwich Rule (Disabled) · Missing Punch (Active) · Sudden Leave 2x (Active)
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Clinical Skills, Specializations & Modalities */}
        <ClinicalSkillsInput />

        {/* Salary Structure (Permission-Guarded) */}
        {canSalary && (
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
                  placeholder="32000"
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
                  placeholder="32000"
                  value={initialSalary}
                  onChange={(e) => setInitialSalary(e.target.value)}
                />
              </div>
              <input name="hra" type="hidden" value="0" />
              <input name="conveyance" type="hidden" value="0" />
              <input name="otherAllowance" type="hidden" value="0" />
              <div className="form-group" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                <div className="form-checkbox-group">
                  <input name="incentiveEligible" type="checkbox" value="true" className="form-checkbox" id="incentiveEligible" />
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
                  <input name="holdSalaryOnJoining" type="checkbox" value="true" className="form-checkbox" id="holdSalaryOnJoining" />
                  <label htmlFor="holdSalaryOnJoining" className="form-label" style={{ marginBottom: 0 }}>Hold 15-Day Salary at Joining</label>
                </div>
              </div>
            </div>
          </div>
        )}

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
                    checked={tdsEnabled}
                    onChange={(e) => {
                      setTdsEnabledManuallyChanged(true);
                      setTdsEnabled(e.target.checked);
                    }}
                    style={{ width: '1.15rem', height: '1.15rem', accentColor: '#2563eb' }}
                  />
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                    Enable TDS Deduction for this Employee {isDocOrPhysio ? '(Auto-enabled by Designation)' : ''}
                  </span>
                </label>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.75rem' }}>
                  When enabled, TDS is automatically computed during monthly payroll calculation based on the options below (default 10% for Doctors &amp; Physiotherapists).
                </p>
              </div>

              <div className="grid-3">
                <div className="form-group">
                  <label className="form-label">TDS Calculation Mode</label>
                  <select name="tdsMode" className="form-select" defaultValue="PERCENTAGE">
                    <option value="PERCENTAGE">Percentage of Net Salary (Default 10%)</option>
                    <option value="FIXED">Fixed Manual Amount (₹)</option>
                  </select>
                  <span className="form-hint">Choose percentage of net or fixed monthly amount</span>
                </div>
                <div className="form-group">
                  <label className="form-label">TDS Percentage (%)</label>
                  <input name="tdsPercentage" type="number" step="0.01" min="0" max="100" className="form-input" defaultValue="10" />
                  <span className="form-hint">Default 10% calculated from net salary</span>
                </div>
                <div className="form-group">
                  <label className="form-label">Fixed TDS Amount (₹)</label>
                  <input name="tdsAmount" type="number" step="0.01" min="0" className="form-input" placeholder="e.g. 2500" />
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
                    onChange={(e) => {
                      setPtManuallyChanged(true);
                      setPtApplicable(e.target.checked);
                    }}
                    style={{ width: '1.15rem', height: '1.15rem', accentColor: '#06b6d4' }}
                  />
                  <span style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                    Enable Professional Tax (PT) Deduction for this Employee
                  </span>
                </label>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', margin: '0.35rem 0 0 1.75rem', lineHeight: '1.45' }}>
                  When ON (checked, standard for regular employees), Maharashtra PT is deducted monthly (₹200/month, ₹300 in Feb). When OFF (unchecked), this employee is completely exempt from Professional Tax (PT = ₹0). Auto-switches to OFF for Doctors/Physiotherapists with TDS.
                </p>
              </div>
            </div>
          </>
        ) : null}

        {/* Bank Information (Permission-Guarded) */}
        {canSalary && (
          <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
            <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>Bank Information</h3>
            <p className="text-sm text-muted" style={{ marginBottom: '1rem' }}>
              🔒 This information is restricted to authorized personnel only.
            </p>
            <div className="grid-3">
              <div className="form-group">
                <label className="form-label">Bank Name</label>
                <input name="bankName" className="form-input" placeholder="e.g., State Bank of India" />
              </div>
              <div className="form-group">
                <label className="form-label">Account Number</label>
                <input name="accountNumber" className="form-input" placeholder="1234567890" />
              </div>
              <div className="form-group">
                <label className="form-label">IFSC Code</label>
                <input name="ifscCode" className="form-input" placeholder="SBIN0001234" />
              </div>
              <div className="form-group">
                <label className="form-label">Account Holder Name</label>
                <input name="accountHolderName" className="form-input" placeholder="Name as per bank records" />
              </div>
            </div>
          </div>
        )}

        {/* Submit */}
        <div className="flex-gap" style={{ justifyContent: 'flex-end' }}>
          <Link href="/dashboard/employees" className="btn btn-secondary" style={{ textDecoration: 'none' }}>
            Cancel
          </Link>
          <button type="submit" className="btn btn-primary btn-lg" disabled={loading}>
            <Save size={16} />
            {loading ? 'Creating...' : 'Create Employee'}
          </button>
        </div>
      </form>
    </div>
  );
}
