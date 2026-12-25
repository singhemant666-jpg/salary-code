'use client';

import { useState } from 'react';
import { applyEmployeeLeave, sendLeaveWhatsAppOTP, verifyLeaveWhatsAppOTP } from '@/actions/leaves';
import type { NotificationChannel } from '@/lib/notification-channels';
import {
  CheckCircle2,
  AlertCircle,
  Clock,
  Check,
  ArrowRight,
  ShieldCheck,
  Send,
  Calendar,
  Sparkles,
  Info,
} from 'lucide-react';

interface EmployeeOption {
  id: string;
  name: string;
  employeeId: string;
  mobile: string | null;
  maskedEmail?: string | null;
  department: string | null;
  designation: string | null;
  suddenLeavePenalty: boolean;
}

const CLINIC_TIME_OPTIONS = [
  { value: '09:00', label: '09:00 AM' },
  { value: '09:30', label: '09:30 AM' },
  { value: '10:00', label: '10:00 AM' },
  { value: '10:30', label: '10:30 AM' },
  { value: '11:00', label: '11:00 AM' },
  { value: '11:30', label: '11:30 AM' },
  { value: '12:00', label: '12:00 PM' },
  { value: '12:30', label: '12:30 PM' },
  { value: '13:00', label: '01:00 PM' },
  { value: '13:30', label: '01:30 PM' },
  { value: '14:00', label: '02:00 PM' },
  { value: '14:30', label: '02:30 PM' },
  { value: '15:00', label: '03:00 PM' },
  { value: '15:30', label: '03:30 PM' },
  { value: '16:00', label: '04:00 PM' },
  { value: '16:30', label: '04:30 PM' },
  { value: '17:00', label: '05:00 PM' },
  { value: '17:30', label: '05:30 PM' },
  { value: '18:00', label: '06:00 PM' },
  { value: '18:30', label: '06:30 PM' },
  { value: '19:00', label: '07:00 PM' },
  { value: '19:30', label: '07:30 PM' },
  { value: '20:00', label: '08:00 PM' },
  { value: '20:30', label: '08:30 PM' },
  { value: '21:00', label: '09:00 PM' },
];

export default function ApplyLeaveClientForm({
  employees,
  otpChannel = 'EMAIL',
}: {
  employees: EmployeeOption[];
  otpChannel?: NotificationChannel;
}) {
  const isEmailOtp = otpChannel === 'EMAIL';
  const isBothOtp = otpChannel === 'BOTH';
  const otpChannelTitle = isEmailOtp
    ? 'Email Verification'
    : isBothOtp
    ? 'Email & WhatsApp Verification'
    : 'WhatsApp Verification';
  const otpSendLabel = isEmailOtp
    ? 'Send Email Verification Code'
    : isBothOtp
    ? 'Send Verification Code'
    : 'Send WhatsApp Verification Code';
  const otpContinueLabel = isEmailOtp
    ? 'Complete Email Verification to Continue'
    : isBothOtp
    ? 'Complete Verification to Continue'
    : 'Complete WhatsApp Verification to Continue';
  const [step, setStep] = useState<'FORM' | 'CONFIRMATION' | 'SUCCESS'>('FORM');

  const [identifierInput, setIdentifierInput] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  // Leave specific fields
  const [isHalfDay, setIsHalfDay] = useState(false);
  const [halfDayType, setHalfDayType] = useState('CUSTOM'); // 'CUSTOM' only
  const [halfDayTime, setHalfDayTime] = useState('');
  const [customStartTime, setCustomStartTime] = useState('');
  const [customEndTime, setCustomEndTime] = useState('');
  const [isSuddenLeave, setIsSuddenLeave] = useState(false);

  const [reason, setReason] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ success: boolean; text: string } | null>(null);
  const [submittedSummary, setSubmittedSummary] = useState<any>(null);

  // WhatsApp OTP Verification States
  const [isOtpVerified, setIsOtpVerified] = useState(false);
  const [otpSent, setOtpSent] = useState(false);
  const [otpInput, setOtpInput] = useState('');
  const [otpLoading, setOtpLoading] = useState(false);
  const [otpMsg, setOtpMsg] = useState<{ success: boolean; text: string } | null>(null);

  // Name / ID / Mobile search & selection states
  const [selectedEmpId, setSelectedEmpId] = useState<string | null>(null);
  const [isDropdownDismissed, setIsDropdownDismissed] = useState(false);

  const cleanInput = identifierInput.trim().toLowerCase();
  const inputDigits = cleanInput.replace(/\D/g, '');

  // 1. Explicit selection from candidate list
  const selectedEmp = selectedEmpId ? employees.find((e) => e.id === selectedEmpId) || null : null;

  // 2. Candidate matches for search (by Name, Mobile, or Employee ID)
  const candidateMatches = employees.filter((e) => {
    if (!cleanInput) return false;

    // Match by phone number digits
    const empMobileDigits = (e.mobile || '').replace(/\D/g, '');
    if (inputDigits.length >= 4 && empMobileDigits.length >= 4) {
      if (inputDigits.length >= 10 && empMobileDigits.endsWith(inputDigits)) return true;
      if (empMobileDigits === inputDigits) return true;
    }

    // Match by Employee ID (exact or partial)
    const empId = e.employeeId.toLowerCase();
    if (empId === cleanInput || empId.replace(/-/g, '') === cleanInput.replace(/-/g, '')) return true;
    if (cleanInput.length >= 2 && empId.includes(cleanInput)) return true;

    // Match by Name (exact or contains)
    const empName = e.name.toLowerCase();
    if (empName === cleanInput) return true;
    if (cleanInput.length >= 2 && empName.includes(cleanInput)) return true;

    return false;
  });

  // 3. Direct single match (exact ID / 10-digit mobile / unique single match)
  const directMatch =
    !selectedEmp &&
    candidateMatches.length === 1 &&
    (cleanInput.length >= 3 ||
      cleanInput === candidateMatches[0].employeeId.toLowerCase() ||
      cleanInput === candidateMatches[0].name.toLowerCase() ||
      inputDigits.length >= 10)
      ? candidateMatches[0]
      : null;

  const matchedEmp =
    selectedEmp ||
    directMatch ||
    employees.find(
      (e) =>
        e.employeeId.toLowerCase() === cleanInput ||
        e.name.toLowerCase() === cleanInput ||
        ((e.mobile || '').replace(/\D/g, '').length >= 10 &&
          (e.mobile || '').replace(/\D/g, '').endsWith(inputDigits) &&
          inputDigits.length >= 10)
    ) ||
    null;

  const format12Hour = (time24: string) => {
    if (!time24) return '';
    const [hStr, mStr] = time24.split(':');
    let h = parseInt(hStr, 10);
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    const formattedH = h < 10 ? `0${h}` : `${h}`;
    return `${formattedH}:${mStr} ${ampm}`;
  };

  const calculateHoursDiff = (start: string, end: string): string | null => {
    if (!start || !end || !start.includes(':') || !end.includes(':')) return null;
    const [sh, sm] = start.split(':').map(Number);
    const [eh, em] = end.split(':').map(Number);
    if (isNaN(sh) || isNaN(sm) || isNaN(eh) || isNaN(em)) return null;
    let diffMins = (eh * 60 + em) - (sh * 60 + sm);
    if (diffMins <= 0) diffMins += 24 * 60;
    const h = Math.floor(diffMins / 60);
    const m = diffMins % 60;
    if (h > 0 && m > 0) return `${h}h ${m}m`;
    if (h > 0) return `${h} hrs`;
    return `${m} mins`;
  };

  const handleHalfDayTypeChange = (type: string) => {
    setHalfDayType('CUSTOM');
  };

  const updateCustomTime = (newStart: string, newEnd: string) => {
    setCustomStartTime(newStart);
    setCustomEndTime(newEnd);
    if (newStart && newEnd) {
      const diffText = calculateHoursDiff(newStart, newEnd);
      const formatted = `Absent: ${format12Hour(newStart)} - ${format12Hour(newEnd)}${diffText ? ` (${diffText})` : ''}`;
      setHalfDayTime(formatted);
    } else {
      setHalfDayTime('');
    }
  };

  const calculateDays = () => {
    if (!fromDate || !toDate) return 0;
    const start = new Date(fromDate);
    const end = new Date(toDate);
    const diffTime = end.getTime() - start.getTime();
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1;
    if (diffDays <= 0) return 0;
    return isHalfDay ? 0.5 : diffDays;
  };

  const setQuickDate = (daysFromToday: number, durationDays: number = 1) => {
    const today = new Date();
    const startDate = new Date(today);
    startDate.setDate(today.getDate() + daysFromToday);

    const endDate = new Date(startDate);
    endDate.setDate(startDate.getDate() + (durationDays - 1));

    const formatDateStr = (d: Date) => d.toISOString().split('T')[0];
    setFromDate(formatDateStr(startDate));
    setToDate(formatDateStr(endDate));
  };

  const handleQuickReason = (text: string) => {
    setReason((prev) => (prev ? `${prev}. ${text}` : text));
  };

  const handleSendOtp = async () => {
    if (!matchedEmp) {
      setStatusMsg({ success: false, text: 'Please select or enter your employee profile first.' });
      return;
    }
    const targetMobile = matchedEmp.mobile || identifierInput;

    setOtpLoading(true);
    setOtpMsg(null);
    const res = await sendLeaveWhatsAppOTP(matchedEmp.id, targetMobile);
    setOtpLoading(false);

    if (res.success) {
      setOtpSent(true);
      setOtpMsg({ success: true, text: res.message });
    } else {
      setOtpMsg({ success: false, text: res.message });
    }
  };

  const handleVerifyOtp = async () => {
    if (!matchedEmp || !otpInput.trim()) return;

    setOtpLoading(true);
    setOtpMsg(null);
    const res = await verifyLeaveWhatsAppOTP(matchedEmp.id, otpInput.trim());
    setOtpLoading(false);

    if (res.success) {
      setIsOtpVerified(true);
      setOtpMsg({ success: true, text: 'Identity verified successfully.' });
    } else {
      setOtpMsg({ success: false, text: res.message });
    }
  };

  const handleFormNext = (e: React.FormEvent) => {
    e.preventDefault();

    if (!matchedEmp) {
      setStatusMsg({ success: false, text: 'Please enter a valid Mobile Number or Employee ID.' });
      return;
    }

    if (!isOtpVerified) {
      setStatusMsg({ success: false, text: `Please verify your identity with ${isEmailOtp ? 'Email' : isBothOtp ? 'Email / WhatsApp' : 'WhatsApp'} OTP.` });
      return;
    }

    if (!fromDate || !toDate) {
      setStatusMsg({ success: false, text: 'Please select From Date and To Date.' });
      return;
    }

    if (new Date(toDate) < new Date(fromDate)) {
      setStatusMsg({ success: false, text: 'End Date cannot be earlier than Start Date.' });
      return;
    }

    if (isHalfDay) {
      if (!customStartTime || !customEndTime) {
        setStatusMsg({ success: false, text: 'Please specify both start and end time for absent hours.' });
        return;
      }
      if (customStartTime < '09:00' || customEndTime > '21:00') {
        setStatusMsg({ success: false, text: 'Absent hours must be within clinic timing (09:00 AM to 09:00 PM).' });
        return;
      }
      if (customEndTime <= customStartTime) {
        setStatusMsg({ success: false, text: 'End Time must be later than Start Time.' });
        return;
      }
    }

    if (!reason.trim()) {
      setStatusMsg({
        success: false,
        text: 'Please enter your leave reason / letter.',
      });
      return;
    }

    setStatusMsg(null);
    setStep('CONFIRMATION');
  };

  const handleFinalSubmit = async () => {
    if (!matchedEmp) return;

    setSubmitting(true);
    setStatusMsg(null);

    // LEAVE Application
    const formData = new FormData();
    formData.append('employeeId', matchedEmp.id);
    formData.append('mobileNumber', matchedEmp.mobile || identifierInput);
    formData.append('fromDate', fromDate);
    formData.append('toDate', toDate);
    formData.append('leaveType', 'UNPAID_LEAVE');
    formData.append('isHalfDay', String(isHalfDay));
    formData.append('halfDayType', halfDayType);
    formData.append('halfDayTime', halfDayTime);
    formData.append('isSuddenLeave', String(isSuddenLeave));
    formData.append('reason', reason);

    const res = await applyEmployeeLeave(formData);
    setSubmitting(false);

    if (res.success) {
      setSubmittedSummary({
        type: 'LEAVE',
        empName: matchedEmp.name,
        empId: matchedEmp.employeeId,
        dept: matchedEmp.department,
        designation: matchedEmp.designation,
        mobile: matchedEmp.mobile || identifierInput,
        fromDate,
        toDate,
        totalDays: calculateDays(),
        isHalfDay,
        halfDayTime: isHalfDay ? halfDayTime : null,
        isSuddenLeave,
        reason,
        appliedAt: new Date().toLocaleDateString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
      });
      setStep('SUCCESS');
    } else {
      setStatusMsg({ success: false, text: res.message });
      setStep('FORM');
    }
  };

  const handleResetForm = () => {
    setIdentifierInput('');
    setFromDate('');
    setToDate('');
    setIsHalfDay(false);
    setHalfDayType('CUSTOM');
    setHalfDayTime('');
    setCustomStartTime('');
    setCustomEndTime('');
    setIsSuddenLeave(false);
    setReason('');
    setStatusMsg(null);
    setSubmittedSummary(null);
    setIsOtpVerified(false);
    setOtpSent(false);
    setOtpInput('');
    setOtpMsg(null);
    setStep('FORM');
  };

  const employeeInitials = matchedEmp
    ? matchedEmp.name
        .split(' ')
        .map((n) => n[0])
        .slice(0, 2)
        .join('')
        .toUpperCase()
    : '';

  return (
    <div style={{ width: '100%' }}>
      <style>{`
        .portal-mode-toggle {
          display: flex;
          background: #f1f5f9;
          padding: 0.35rem;
          border-radius: 12px;
          margin-bottom: 1.5rem;
          gap: 0.4rem;
          border: 1px solid #e2e8f0;
        }
        .portal-mode-btn {
          flex: 1;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 0.5rem;
          padding: 0.65rem 0.85rem;
          border-radius: 9px;
          border: none;
          font-weight: 700;
          font-size: 0.875rem;
          cursor: pointer;
          transition: all 0.15s ease;
          background: transparent;
          color: #64748b;
        }
        .portal-mode-btn.active {
          background: #ffffff;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
        }
        .portal-mode-btn.leave-active {
          color: #0284c7;
        }
        .portal-mode-btn.shift-active {
          color: #6366f1;
        }
        .portal-step-nav {
          display: flex;
          align-items: center;
          justify-content: space-between;
          border-bottom: 1px solid #e2e8f0;
          padding-bottom: 1.25rem;
          margin-bottom: 1.75rem;
        }
        .portal-step-item {
          display: flex;
          align-items: center;
          gap: 0.5rem;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #64748b;
        }
        .portal-step-item.active {
          color: #0284c7;
        }
        .portal-step-item.completed {
          color: #16a34a;
        }
        .portal-step-badge {
          width: 24px;
          height: 24px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          font-size: 0.75rem;
          font-weight: 700;
          background: #f1f5f9;
          color: #64748b;
        }
        .portal-step-item.active .portal-step-badge {
          background: #0284c7;
          color: #ffffff;
        }
        .portal-step-item.completed .portal-step-badge {
          background: #dcfce7;
          color: #16a34a;
        }
        .portal-step-divider {
          flex: 1;
          height: 1px;
          background: #e2e8f0;
          margin: 0 0.75rem;
        }
        .portal-input {
          width: 100%;
          box-sizing: border-box;
          padding: 0.75rem 0.875rem;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 8px;
          color: #0f172a;
          font-size: 16px;
          outline: none;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
          font-family: inherit;
        }
        .portal-input:focus {
          border-color: #0284c7;
          box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.12);
        }
        .portal-label {
          display: block;
          font-size: 0.8125rem;
          font-weight: 600;
          color: #334155;
          margin-bottom: 0.375rem;
        }
        .portal-hint {
          font-size: 0.75rem;
          color: #64748b;
          margin-top: 0.35rem;
          line-height: 1.4;
        }
        .portal-chip-btn {
          font-size: 0.75rem;
          font-weight: 500;
          padding: 0.25rem 0.6rem;
          background: #f1f5f9;
          border: 1px solid #e2e8f0;
          border-radius: 6px;
          color: #475569;
          cursor: pointer;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .portal-chip-btn:hover {
          background: #e2e8f0;
          color: #0f172a;
        }
        .portal-primary-btn {
          width: 100%;
          padding: 0.875rem 1.25rem;
          background: #0284c7;
          color: #ffffff;
          border: none;
          border-radius: 8px;
          font-weight: 600;
          font-size: 0.9375rem;
          cursor: pointer;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 0.5rem;
          transition: background-color 0.15s ease, opacity 0.15s ease;
        }
        .portal-primary-btn:hover:not(:disabled) {
          background: #0369a1;
        }
        .portal-primary-btn.shift-mode {
          background: #6366f1;
        }
        .portal-primary-btn.shift-mode:hover:not(:disabled) {
          background: #4f46e5;
        }
        .portal-primary-btn:disabled {
          background: #f1f5f9;
          color: #94a3b8;
          border: 1px solid #e2e8f0;
          cursor: not-allowed;
        }
        .segmented-btn {
          flex: 1;
          padding: 0.55rem 0.75rem;
          border-radius: 6px;
          font-size: 0.8125rem;
          font-weight: 600;
          cursor: pointer;
          transition: all 0.15s ease;
          border: 1px solid transparent;
          text-align: center;
        }
        .segmented-btn.active {
          background: #0284c7;
          color: #ffffff;
          border-color: #0284c7;
        }
        .segmented-btn.shift-active {
          background: #6366f1;
          color: #ffffff;
          border-color: #6366f1;
        }
        .segmented-btn.inactive {
          background: #ffffff;
          color: #475569;
          border-color: #cbd5e1;
        }
        .segmented-btn.inactive:hover {
          background: #f8fafc;
          color: #0f172a;
        }
        @media (max-width: 480px) {
          .portal-step-text {
            display: none;
          }
        }
      `}</style>

      {/* Header Description */}
      <div style={{ textAlign: 'center', marginBottom: '1.5rem' }}>
        <h2 style={{ fontSize: '1.25rem', fontWeight: 800, color: '#0f172a', margin: '0 0 0.35rem 0' }}>
          Employee Leave Application
        </h2>
        <p style={{ fontSize: '0.825rem', color: '#64748b', margin: 0, lineHeight: 1.5 }}>
          Submit your formal leave request with verified identity. Applications are logged directly with HR for approval.
        </p>
      </div>

      {/* Step Indicator */}
      <nav className="portal-step-nav" aria-label="Application Steps">
        <div className={`portal-step-item ${step === 'FORM' ? 'active' : 'completed'}`}>
          <div className="portal-step-badge">
            {step === 'FORM' ? '1' : <Check size={13} />}
          </div>
          <span className="portal-step-text">Application Details</span>
        </div>

        <div className="portal-step-divider" />

        <div
          className={`portal-step-item ${
            step === 'CONFIRMATION' ? 'active' : step === 'SUCCESS' ? 'completed' : ''
          }`}
        >
          <div className="portal-step-badge">
            {step === 'SUCCESS' ? <Check size={13} /> : '2'}
          </div>
          <span className="portal-step-text">Review & Verify</span>
        </div>

        <div className="portal-step-divider" />

        <div className={`portal-step-item ${step === 'SUCCESS' ? 'active' : ''}`}>
          <div className="portal-step-badge">3</div>
          <span className="portal-step-text">Confirmation</span>
        </div>
      </nav>

      {/* Alert Messages */}
      {statusMsg && (
        <div
          style={{
            padding: '0.75rem 1rem',
            borderRadius: '8px',
            marginBottom: '1.5rem',
            background: statusMsg.success ? '#f0fdf4' : '#fef2f2',
            border: `1px solid ${statusMsg.success ? '#bbf7d0' : '#fecaca'}`,
            color: statusMsg.success ? '#15803d' : '#b91c1c',
            fontSize: '0.8125rem',
            display: 'flex',
            alignItems: 'center',
            gap: '0.5rem',
          }}
        >
          {statusMsg.success ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* ============================================================ */}
      {/* STEP 3: SUBMISSION SUCCESS SCREEN                            */}
      {/* ============================================================ */}
      {step === 'SUCCESS' && (
        <div style={{ textAlign: 'center', padding: '1rem 0' }}>
          <div
            style={{
              width: '56px',
              height: '56px',
              margin: '0 auto 1.25rem auto',
              borderRadius: '50%',
              background: '#dcfce7',
              border: '1px solid #86efac',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#16a34a',
            }}
          >
            <Check size={28} />
          </div>

          <h2
            style={{
              fontSize: '1.35rem',
              fontWeight: 700,
              color: '#0f172a',
              margin: '0 0 0.5rem 0',
            }}
          >
            Application Submitted
          </h2>

          <p
            style={{
              color: '#64748b',
              fontSize: '0.875rem',
              margin: '0 auto 1.5rem auto',
              lineHeight: '1.5',
              maxWidth: '480px',
            }}
          >
            {submittedSummary?.isSuddenLeave ? (
              <>
                Your sudden leave notice for{' '}
                <strong style={{ color: '#0f172a' }}>{submittedSummary?.empName}</strong> has been
                recorded as{' '}
                <span
                  style={{
                    color: '#b91c1c',
                    fontWeight: 700,
                    background: '#fee2e2',
                    padding: '0.15rem 0.45rem',
                    borderRadius: '4px',
                  }}
                >
                  Absent
                </span>
                . No manager approval required.
              </>
            ) : (
              <>
                Your leave request for{' '}
                <strong style={{ color: '#0f172a' }}>{submittedSummary?.empName}</strong> has been
                logged with HR Administration with status{' '}
                <span
                  style={{
                    color: '#b45309',
                    fontWeight: 600,
                    background: '#fef3c7',
                    padding: '0.15rem 0.4rem',
                    borderRadius: '4px',
                  }}
                >
                  Pending Approval
                </span>
                .
              </>
            )}
          </p>

          <div
            style={{
              textAlign: 'left',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '1.25rem',
              marginBottom: '1.5rem',
              display: 'grid',
              gap: '0.85rem',
              fontSize: '0.8125rem',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                paddingBottom: '0.75rem',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              <span style={{ color: '#64748b' }}>Employee</span>
              <span style={{ fontWeight: 600, color: '#0f172a' }}>
                {submittedSummary?.empName} ({submittedSummary?.empId})
              </span>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                paddingBottom: '0.75rem',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              <span style={{ color: '#64748b' }}>Duration</span>
              <span style={{ fontWeight: 600, color: '#0284c7' }}>
                {submittedSummary?.totalDays}{' '}
                {submittedSummary?.totalDays === 1 ? 'Day' : 'Days'}{' '}
                ({submittedSummary?.fromDate} → {submittedSummary?.toDate})
              </span>
            </div>

            {submittedSummary?.isHalfDay && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  paddingBottom: '0.75rem',
                  borderBottom: '1px solid #e2e8f0',
                }}
              >
                <span style={{ color: '#64748b' }}>Session Timing</span>
                  <span style={{ fontWeight: 600, color: '#0284c7' }}>
                    {submittedSummary?.halfDayTime}
                  </span>
                </div>
            )}

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                paddingBottom: '0.75rem',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              <span style={{ color: '#64748b' }}>Contact</span>
              <span style={{ color: '#0f172a' }}>
                +91 {submittedSummary?.mobile?.replace(/\D/g, '').slice(-10)}
              </span>
            </div>

            <div>
              <span style={{ color: '#64748b', display: 'block', marginBottom: '0.25rem' }}>
                Reason
              </span>
              <div
                style={{
                  color: '#334155',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  padding: '0.75rem',
                  borderRadius: '6px',
                  fontStyle: 'italic',
                  lineHeight: '1.45',
                }}
              >
                &ldquo;{submittedSummary?.reason}&rdquo;
              </div>
            </div>
          </div>

          {submittedSummary?.isSuddenLeave && (
            <div
              style={{
                background: '#fff1f2',
                border: '1.5px solid #fecdd3',
                borderRadius: '10px',
                padding: '0.85rem 1rem',
                marginBottom: '1.5rem',
                textAlign: 'center',
                display: 'grid',
                gap: '0.35rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.4rem' }}>
                <span style={{ fontSize: '1.1rem' }}>🚨</span>
                <strong style={{ color: '#be123c', fontSize: '0.92rem' }}>
                  Sudden Leave (On The Spot) Logged
                </strong>
              </div>
              <p style={{ margin: 0, fontSize: '0.8rem', color: '#881337', lineHeight: '1.4' }}>
                This sudden leave notice has been logged directly as Absent on the roster. No approval or rejection is required.
              </p>
            </div>
          )}

          <button
            type="button"
            onClick={handleResetForm}
            className="portal-primary-btn"
            style={{ maxWidth: '280px', margin: '0 auto' }}
          >
            Submit Another Request
          </button>
        </div>
      )}

      {/* ============================================================ */}
      {/* STEP 2: REVIEW & CONFIRMATION SCREEN                         */}
      {/* ============================================================ */}
      {step === 'CONFIRMATION' && (
        <div style={{ display: 'grid', gap: '1.5rem' }}>
          <div>
            <h2
              style={{
                fontSize: '1.125rem',
                fontWeight: 700,
                color: '#0f172a',
                margin: '0 0 0.25rem 0',
              }}
            >
              Review Application Details
            </h2>
            <p style={{ color: '#64748b', fontSize: '0.8125rem', margin: 0 }}>
              Verify your employee details and request parameters before submitting for approval.
            </p>
          </div>

          <div
            style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '1.25rem',
              display: 'grid',
              gap: '1rem',
              fontSize: '0.875rem',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                paddingBottom: '0.85rem',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block' }}>
                  Applicant
                </span>
                <span style={{ fontWeight: 700, color: '#0f172a', fontSize: '1rem' }}>
                  {matchedEmp?.name}
                </span>
                <span style={{ color: '#0284c7', fontSize: '0.8125rem', marginLeft: '0.4rem', fontWeight: 600 }}>
                  ({matchedEmp?.employeeId})
                </span>
              </div>
              <div
                style={{
                  fontSize: '0.75rem',
                  color: '#15803d',
                  background: '#dcfce7',
                  border: '1px solid #bbf7d0',
                  padding: '0.25rem 0.6rem',
                  borderRadius: '6px',
                  fontWeight: 600,
                }}
              >
                Verified
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: '0.75rem',
                paddingBottom: '0.85rem',
                borderBottom: '1px solid #e2e8f0',
              }}
            >
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block' }}>
                  From Date
                </span>
                <span style={{ fontWeight: 600, color: '#0f172a' }}>{fromDate}</span>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block' }}>
                  To Date
                </span>
                <span style={{ fontWeight: 600, color: '#0f172a' }}>{toDate}</span>
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block' }}>
                  Total Duration
                </span>
                <span style={{ fontWeight: 600, color: '#0284c7' }}>
                  {calculateDays()} {calculateDays() === 1 ? 'Day' : 'Days'}
                </span>
              </div>
            </div>

            {isSuddenLeave && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.55rem',
                  background: '#fff1f2',
                  border: '1.5px solid #fecdd3',
                  padding: '0.65rem 0.85rem',
                  borderRadius: '6px',
                  color: '#be123c',
                  fontSize: '0.8125rem',
                  fontWeight: 600,
                }}
              >
                <span style={{ fontSize: '1.1rem' }}>🚨</span>
                <span>
                  Flagged as <strong>Sudden Leave (Emergency / Short Notice)</strong>. This does not require any approval and is logged directly as <strong>Absent</strong>.
                </span>
              </div>
            )}

            {isHalfDay && halfDayTime && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  paddingBottom: '0.85rem',
                  borderBottom: '1px solid #e2e8f0',
                }}
              >
                <span style={{ fontSize: '0.75rem', color: '#64748b' }}>Absent Hours</span>
                <span style={{ fontWeight: 700, color: '#dc2626' }}>{halfDayTime}</span>
              </div>
            )}

            <div>
              <span
                style={{
                  fontSize: '0.75rem',
                  color: '#64748b',
                  display: 'block',
                  marginBottom: '0.35rem',
                }}
              >
                Reason / Explanation
              </span>
              <div
                style={{
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  padding: '0.875rem',
                  borderRadius: '6px',
                  color: '#334155',
                  lineHeight: '1.5',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {reason}
              </div>
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr 1.6fr',
              gap: '0.75rem',
            }}
          >
            <button
              type="button"
              onClick={() => setStep('FORM')}
              disabled={submitting}
              style={{
                padding: '0.875rem',
                background: '#ffffff',
                color: '#334155',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                fontWeight: 600,
                fontSize: '0.875rem',
                cursor: submitting ? 'not-allowed' : 'pointer',
              }}
            >
              Back to Edit
            </button>

            <button
              type="button"
              onClick={handleFinalSubmit}
              disabled={submitting}
              style={{
                padding: '0.875rem',
                background: '#16a34a',
                color: '#ffffff',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 600,
                fontSize: '0.9375rem',
                cursor: submitting ? 'not-allowed' : 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '0.5rem',
                opacity: submitting ? 0.7 : 1,
              }}
            >
              {submitting ? 'Submitting...' : 'Confirm & Submit to HR'}
            </button>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* STEP 1: INITIAL APPLICATION FORM                             */}
      {/* ============================================================ */}
      {step === 'FORM' && (
        <form onSubmit={handleFormNext} style={{ display: 'grid', gap: '1.5rem' }}>
          {/* Section 1: Employee Identification */}
          <div>
            <label className="portal-label">
              Employee Name, Mobile Number, or Employee ID <span style={{ color: '#dc2626' }}>*</span>
            </label>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                placeholder="e.g. Theresa Correa, 9876543210, or MPC-233"
                value={identifierInput}
                onChange={(e) => {
                  setIdentifierInput(e.target.value);
                  setSelectedEmpId(null);
                  setIsDropdownDismissed(false);
                  if (statusMsg) setStatusMsg(null);
                  if (isOtpVerified) {
                    setIsOtpVerified(false);
                    setOtpSent(false);
                    setOtpInput('');
                  }
                }}
                onFocus={() => setIsDropdownDismissed(false)}
                required
                className="portal-input"
                style={{ paddingRight: identifierInput.trim() ? '2.5rem' : '0.875rem' }}
              />
              {identifierInput.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    setIdentifierInput('');
                    setSelectedEmpId(null);
                    setIsDropdownDismissed(false);
                    if (statusMsg) setStatusMsg(null);
                    setIsOtpVerified(false);
                    setOtpSent(false);
                    setOtpInput('');
                  }}
                  title="Clear input"
                  style={{
                    position: 'absolute',
                    right: '10px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    background: '#f1f5f9',
                    border: '1px solid #cbd5e1',
                    borderRadius: '50%',
                    width: '22px',
                    height: '22px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    fontSize: '11px',
                    color: '#64748b',
                    fontWeight: 700,
                    padding: 0,
                  }}
                >
                  ✕
                </button>
              )}
            </div>
            <p className="portal-hint">
              Search by your Full Name, registered Mobile Number, or Employee ID to load your profile.
            </p>

            {/* Autocomplete Suggestions Dropdown when searching by name / partial match */}
            {!matchedEmp && candidateMatches.length > 0 && cleanInput.length >= 2 && !isDropdownDismissed && (
              <div
                style={{
                  marginTop: '0.5rem',
                  background: '#ffffff',
                  border: '1px solid #cbd5e1',
                  borderRadius: '8px',
                  boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.1), 0 8px 10px -6px rgba(0, 0, 0, 0.1)',
                  maxHeight: '260px',
                  overflowY: 'auto',
                  zIndex: 50,
                  display: 'grid',
                }}
              >
                <div
                  style={{
                    padding: '0.5rem 0.85rem',
                    background: '#f8fafc',
                    borderBottom: '1px solid #e2e8f0',
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    color: '#64748b',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span>Matching Employees ({candidateMatches.length})</span>
                  <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>Click your name to select</span>
                </div>

                {candidateMatches.slice(0, 8).map((emp) => {
                  const initials = emp.name
                    .split(' ')
                    .filter(Boolean)
                    .slice(0, 2)
                    .map((n) => n[0].toUpperCase())
                    .join('');

                  return (
                    <button
                      key={emp.id}
                      type="button"
                      onClick={() => {
                        setSelectedEmpId(emp.id);
                        setIdentifierInput(`${emp.name} (${emp.employeeId})`);
                        setIsDropdownDismissed(true);
                        if (statusMsg) setStatusMsg(null);
                        setIsOtpVerified(false);
                        setOtpSent(false);
                        setOtpInput('');
                      }}
                      style={{
                        padding: '0.7rem 0.85rem',
                        border: 'none',
                        borderBottom: '1px solid #f1f5f9',
                        background: 'transparent',
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.75rem',
                        transition: 'background 0.12s ease',
                        width: '100%',
                      }}
                      onMouseEnter={(e) => (e.currentTarget.style.background = '#f0f9ff')}
                      onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                    >
                      <div
                        style={{
                          width: '32px',
                          height: '32px',
                          borderRadius: '6px',
                          background: '#e0f2fe',
                          color: '#0369a1',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontWeight: 700,
                          fontSize: '0.75rem',
                          flexShrink: 0,
                        }}
                      >
                        {initials}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <span style={{ fontWeight: 600, color: '#0f172a', fontSize: '0.875rem' }}>
                            {emp.name}
                          </span>
                          <span
                            style={{
                              fontSize: '0.72rem',
                              fontWeight: 600,
                              color: '#0284c7',
                              background: 'rgba(2, 132, 199, 0.08)',
                              padding: '0.1rem 0.4rem',
                              borderRadius: '4px',
                            }}
                          >
                            {emp.employeeId}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '0.15rem' }}>
                          {emp.department || 'Staff'} {emp.designation ? `· ${emp.designation}` : ''}
                          {emp.mobile ? ` · Mobile: •••••${emp.mobile.slice(-4)}` : ''}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Profile Match Result */}
            {matchedEmp ? (
              <div
                style={{
                  marginTop: '0.875rem',
                  background: '#f8fafc',
                  border: '1px solid #e2e8f0',
                  borderRadius: '10px',
                  padding: '1rem',
                  display: 'grid',
                  gap: '0.85rem',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '0.5rem',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                    <div
                      style={{
                        width: '38px',
                        height: '38px',
                        borderRadius: '8px',
                        background: '#e2e8f0',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontWeight: 700,
                        color: '#1e293b',
                        fontSize: '0.875rem',
                      }}
                    >
                      {employeeInitials}
                    </div>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: '0.9375rem', color: '#0f172a' }}>
                        {matchedEmp.name}{' '}
                        <span style={{ color: '#0284c7', fontWeight: 600, fontSize: '0.8125rem' }}>
                          ({matchedEmp.employeeId})
                        </span>
                      </div>
                      <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                        {matchedEmp.department || 'Staff'}{' '}
                        {matchedEmp.designation ? `· ${matchedEmp.designation}` : ''}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedEmpId(null);
                      setIdentifierInput('');
                      setIsDropdownDismissed(false);
                      setIsOtpVerified(false);
                      setOtpSent(false);
                      setOtpInput('');
                    }}
                    style={{
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      color: '#0284c7',
                      background: '#f0f9ff',
                      border: '1px solid #bae6fd',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      padding: '0.3rem 0.65rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.3rem',
                    }}
                  >
                    Change Employee
                  </button>
                </div>

                {/* OTP Verification Sub-row */}
                <div
                  style={{
                    paddingTop: '0.75rem',
                    borderTop: '1px solid #e2e8f0',
                    display: 'grid',
                    gap: '0.5rem',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '0.5rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                      <ShieldCheck
                        size={16}
                        style={{ color: isOtpVerified ? '#16a34a' : '#0284c7' }}
                      />
                      <span style={{ fontSize: '0.8125rem', color: '#334155', fontWeight: 500 }}>
                        {otpChannelTitle}:{' '}
                        {isEmailOtp
                          ? (matchedEmp.maskedEmail || 'Email not set on profile')
                          : isBothOtp
                          ? [
                              matchedEmp.maskedEmail || null,
                              (matchedEmp.mobile || identifierInput).replace(/\D/g, '').length >= 10
                                ? `+91 ${(matchedEmp.mobile || identifierInput).replace(/\D/g, '').slice(-10)}`
                                : null,
                            ]
                              .filter(Boolean)
                              .join(' · ') || 'Contact not set'
                          : `+91 ${(matchedEmp.mobile || identifierInput).replace(/\D/g, '').slice(-10)}`}
                      </span>
                    </div>

                    {isOtpVerified && (
                      <span
                        style={{
                          fontSize: '0.75rem',
                          color: '#15803d',
                          background: '#dcfce7',
                          border: '1px solid #bbf7d0',
                          padding: '0.2rem 0.55rem',
                          borderRadius: '6px',
                          fontWeight: 600,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.3rem',
                        }}
                      >
                        <Check size={14} />
                        Verified
                      </span>
                    )}
                  </div>

                  {!isOtpVerified && (
                    <div>
                      {!otpSent ? (
                        <button
                          type="button"
                          onClick={handleSendOtp}
                          disabled={otpLoading}
                          style={{
                            padding: '0.55rem 0.95rem',
                            background: isEmailOtp ? '#0284c7' : '#16a34a',
                            color: '#ffffff',
                            border: 'none',
                            borderRadius: '6px',
                            fontWeight: 600,
                            fontSize: '0.8125rem',
                            cursor: otpLoading ? 'not-allowed' : 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.4rem',
                          }}
                        >
                          <Send size={13} />
                          <span>
                            {otpLoading ? 'Sending code...' : otpSendLabel}
                          </span>
                        </button>
                      ) : (
                        <div style={{ display: 'grid', gap: '0.5rem' }}>
                          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                            <input
                              type="text"
                              inputMode="numeric"
                              maxLength={6}
                              placeholder="6-digit OTP"
                              value={otpInput}
                              onChange={(e) =>
                                setOtpInput(e.target.value.replace(/\D/g, ''))
                              }
                              className="portal-input"
                              style={{
                                width: '190px',
                                textAlign: 'center',
                                letterSpacing: otpInput ? '0.22em' : '0.02em',
                                fontWeight: 700,
                              }}
                            />
                            <button
                              type="button"
                              onClick={handleVerifyOtp}
                              disabled={otpLoading || otpInput.length < 6}
                              style={{
                                padding: '0.55rem 1rem',
                                background: otpInput.length >= 6 ? '#0284c7' : '#f1f5f9',
                                color: otpInput.length >= 6 ? '#ffffff' : '#94a3b8',
                                border: otpInput.length >= 6 ? 'none' : '1px solid #e2e8f0',
                                borderRadius: '6px',
                                fontWeight: 600,
                                fontSize: '0.8125rem',
                                cursor:
                                  otpLoading || otpInput.length < 6
                                    ? 'not-allowed'
                                    : 'pointer',
                              }}
                            >
                              {otpLoading ? 'Verifying...' : 'Verify OTP'}
                            </button>
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              fontSize: '0.75rem',
                            }}
                          >
                            <button
                              type="button"
                              onClick={handleSendOtp}
                              disabled={otpLoading}
                              style={{
                                background: 'none',
                                border: 'none',
                                color: '#0284c7',
                                cursor: 'pointer',
                                padding: 0,
                                textDecoration: 'underline',
                              }}
                            >
                              Resend OTP
                            </button>
                          </div>
                        </div>
                      )}

                      {otpMsg && (
                        <div
                          style={{
                            marginTop: '0.4rem',
                            fontSize: '0.75rem',
                            color: otpMsg.success ? '#15803d' : '#b91c1c',
                          }}
                        >
                          {otpMsg.text}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : identifierInput.trim().length >= 3 && candidateMatches.length === 0 ? (
              <div
                style={{
                  marginTop: '0.5rem',
                  fontSize: '0.8125rem',
                  color: '#dc2626',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                }}
              >
                <AlertCircle size={14} />
                <span>No active employee found matching this Name, ID, or Mobile number.</span>
              </div>
            ) : null}
          </div>

          {/* Sudden Leave / On-The-Spot Toggle Card */}
          <div
            style={{
              background: isSuddenLeave ? '#fff1f2' : '#f8fafc',
              border: isSuddenLeave ? '1.5px solid #f43f5e' : '1px solid #e2e8f0',
              borderRadius: '10px',
              padding: '0.85rem 1rem',
              display: 'flex',
              flexDirection: 'column',
              gap: '0.4rem',
              transition: 'all 0.2s ease',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.65rem',
                  cursor: 'pointer',
                  userSelect: 'none',
                  margin: 0,
                }}
              >
                <input
                  type="checkbox"
                  checked={isSuddenLeave}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIsSuddenLeave(checked);
                    if (checked) {
                      setQuickDate(0, 1); // Automatically lock to Today
                    }
                  }}
                  style={{ width: '18px', height: '18px', accentColor: '#e11d48', cursor: 'pointer' }}
                />
                <div>
                  <span style={{ fontSize: '0.9rem', fontWeight: 700, color: isSuddenLeave ? '#be123c' : '#0f172a', display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                    🚨 Apply as Sudden Leave (Emergency / Short Notice)
                  </span>
                  <span style={{ fontSize: '0.75rem', color: isSuddenLeave ? '#9f1239' : '#64748b', display: 'block', marginTop: '2px' }}>
                    Taking emergency leave today or informing 1 day before? Check this to log it directly as Absent without requiring approval.
                  </span>
                </div>
              </label>

              {isSuddenLeave && (
                <span
                  style={{
                    background: '#ffe4e6',
                    color: '#e11d48',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    padding: '3px 8px',
                    borderRadius: '999px',
                    border: '1px solid #fecdd3',
                    letterSpacing: '0.03em',
                    textTransform: 'uppercase',
                  }}
                >
                  Sudden Leave Mode
                </span>
              )}
            </div>

            {isSuddenLeave && (
              <div
                style={{
                  fontSize: '0.78rem',
                  color: '#9f1239',
                  background: 'rgba(244, 63, 94, 0.08)',
                  padding: '0.45rem 0.65rem',
                  borderRadius: '6px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  marginTop: '0.25rem',
                }}
              >
                <span>ℹ️</span>
                <span>You can select <strong>Today</strong> or <strong>Tomorrow (1 day before)</strong> to inform management in advance. It is recorded directly as <strong>Absent</strong> without requiring approval.</span>
              </div>
            )}
          </div>

          {/* Section 2: Dates (Applies to both Leave & Shift Override) */}
          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '0.5rem',
                flexWrap: 'wrap',
                gap: '0.4rem',
              }}
            >
              <label className="portal-label" style={{ margin: 0 }}>
                Leave Dates <span style={{ color: '#dc2626' }}>*</span>
              </label>

              <div style={{ display: 'flex', gap: '0.35rem' }}>
                <button
                  type="button"
                  className="portal-chip-btn"
                  onClick={() => setQuickDate(0, 1)}
                >
                  Today
                </button>
                <button
                  type="button"
                  className="portal-chip-btn"
                  onClick={() => setQuickDate(1, 1)}
                >
                  {isSuddenLeave ? 'Tomorrow (1 Day Before)' : 'Tomorrow'}
                </button>
                {!isSuddenLeave && (
                  <button
                    type="button"
                    className="portal-chip-btn"
                    onClick={() => setQuickDate(1, 3)}
                  >
                    Next 3 Days
                  </button>
                )}
              </div>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                gap: '0.75rem',
              }}
            >
              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginBottom: '0.25rem' }}>
                  From
                </span>
                <input
                  type="date"
                  value={fromDate}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    if (!toDate) setToDate(e.target.value);
                  }}
                  required
                  className="portal-input"
                  style={{ colorScheme: 'light' }}
                />
              </div>

              <div>
                <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginBottom: '0.25rem' }}>
                  To
                </span>
                <input
                  type="date"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                  required
                  className="portal-input"
                  style={{ colorScheme: 'light' }}
                />
              </div>
            </div>

            {fromDate && toDate && (
              <div
                style={{
                  marginTop: '0.5rem',
                  fontSize: '0.8125rem',
                  color: '#0284c7',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  fontWeight: 500,
                }}
              >
                <Clock size={14} />
                <span>
                  Total duration: <strong style={{ color: '#0f172a' }}>{calculateDays()}</strong>{' '}
                  {calculateDays() === 1 ? 'day' : 'days'}
                </span>
              </div>
            )}
          </div>

          {/* Section 3: Half Day Option with Custom Time */}
          <div
            style={{
              padding: '1rem',
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '8px',
              display: 'grid',
              gap: '0.85rem',
            }}
          >
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.65rem',
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={isHalfDay}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIsHalfDay(checked);
                    if (checked && fromDate) {
                      setToDate(fromDate);
                    }
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#0284c7' }}
                />
                <span style={{ fontSize: '0.875rem', fontWeight: 600, color: '#0f172a' }}>
                  This is a Half Day Leave
                </span>
              </label>

              {isHalfDay && (
                <div
                  style={{
                    background: '#f8fafc',
                    border: '1px solid #e2e8f0',
                    borderRadius: '12px',
                    padding: '0.85rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.65rem',
                  }}
                >
                  <div>
                    <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#dc2626' }}>
                      Mention your absent hour
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.65rem' }}>
                    <div>
                      <label className="portal-label" style={{ fontSize: '0.72rem', marginBottom: '3px' }}>
                        Absent From (Start)
                      </label>
                      <select
                        required={isHalfDay}
                        value={customStartTime}
                        onChange={(e) => updateCustomTime(e.target.value, customEndTime)}
                        className="portal-input"
                        style={{ padding: '0.55rem 0.65rem', fontSize: '14px', width: '100%', background: '#ffffff', cursor: 'pointer' }}
                      >
                        <option value="">-- Select Start Time --</option>
                        {CLINIC_TIME_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="portal-label" style={{ fontSize: '0.72rem', marginBottom: '3px' }}>
                        Absent Until (End)
                      </label>
                      <select
                        required={isHalfDay}
                        value={customEndTime}
                        onChange={(e) => updateCustomTime(customStartTime, e.target.value)}
                        className="portal-input"
                        style={{ padding: '0.55rem 0.65rem', fontSize: '14px', width: '100%', background: '#ffffff', cursor: 'pointer' }}
                      >
                        <option value="">-- Select End Time --</option>
                        {CLINIC_TIME_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  {/* Quick Timing Chips */}
                  <div>
                    <span style={{ fontSize: '0.68rem', color: '#64748b', display: 'block', marginBottom: '4px' }}>
                      Quick absent presets:
                    </span>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                      {[
                        { label: '10 AM - 2 PM', start: '10:00', end: '14:00' },
                        { label: '11 AM - 3 PM', start: '11:00', end: '15:00' },
                        { label: '1 PM - 5 PM', start: '13:00', end: '17:00' },
                        { label: '3 PM - 7 PM', start: '15:00', end: '19:00' },
                        { label: '5 PM - 9 PM', start: '17:00', end: '21:00' },
                      ].map((chip, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => updateCustomTime(chip.start, chip.end)}
                          style={{
                            background: customStartTime === chip.start && customEndTime === chip.end ? '#0f172a' : '#ffffff',
                            color: customStartTime === chip.start && customEndTime === chip.end ? '#ffffff' : '#334155',
                            border: '1px solid #cbd5e1',
                            borderRadius: '6px',
                            padding: '3px 9px',
                            fontSize: '0.72rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          {chip.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {halfDayTime && (
                    <div
                      style={{
                        fontSize: '0.78rem',
                        color: '#b91c1c',
                        background: '#fef2f2',
                        border: '1px solid #fecaca',
                        padding: '0.4rem 0.65rem',
                        borderRadius: '6px',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                      }}
                    >
                      <span style={{ color: '#475569', fontWeight: 600 }}>Absent Window:</span>
                      <strong style={{ color: '#dc2626' }}>{halfDayTime}</strong>
                    </div>
                  )}
                </div>
              )}
            </div>

          {/* Section 4: Formal Reason / Explanation */}
          <div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: '0.5rem',
                flexWrap: 'wrap',
                gap: '0.4rem',
              }}
            >
              <label className="portal-label" style={{ margin: 0 }}>
                Formal Reason / Leave Letter <span style={{ color: '#dc2626' }}>*</span>
              </label>

              <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                {isSuddenLeave ? (
                  <>
                    <button
                      type="button"
                      className="portal-chip-btn"
                      onClick={() => handleQuickReason('Medical Emergency')}
                    >
                      Medical Emergency
                    </button>
                    <button
                      type="button"
                      className="portal-chip-btn"
                      onClick={() => handleQuickReason('Sudden Illness / Health Issue')}
                    >
                      Sudden Illness
                    </button>
                    <button
                      type="button"
                      className="portal-chip-btn"
                      onClick={() => handleQuickReason('Family Emergency')}
                    >
                      Family Emergency
                    </button>
                    <button
                      type="button"
                      className="portal-chip-btn"
                      onClick={() => handleQuickReason('Urgent Personal Work')}
                    >
                      Personal Emergency
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="portal-chip-btn"
                      onClick={() => handleQuickReason('Medical appointment')}
                    >
                      Medical
                    </button>
                    <button
                      type="button"
                      className="portal-chip-btn"
                      onClick={() => handleQuickReason('Urgent personal work')}
                    >
                      Personal
                    </button>
                    <button
                      type="button"
                      className="portal-chip-btn"
                      onClick={() => handleQuickReason('Family occasion')}
                    >
                      Family
                    </button>
                  </>
                )}
              </div>
            </div>

            <textarea
              rows={4}
              placeholder={
                isSuddenLeave
                  ? 'State why you need sudden leave today (e.g. Sudden high fever, family emergency, urgent medical issue)...'
                  : 'State your formal explanation or reason (e.g. Taking leave due to doctor appointment or personal emergency)...'
              }
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              className="portal-input"
              style={{ resize: 'vertical', lineHeight: '1.5' }}
            />
            <p className="portal-hint">
              {isSuddenLeave ? (
                <span style={{ color: '#be123c', fontWeight: 600 }}>
                  🚨 On-the-spot sudden leaves notify Management immediately and are logged directly for review.
                </span>
              ) : (
                'Formal leave letters submitted in advance protect your record from sudden unauthorized absence penalties.'
              )}
            </p>
          </div>

          {/* Submit Action Button */}
          <button
            type="submit"
            disabled={!matchedEmp || !isOtpVerified}
            className="portal-primary-btn"
          >
            {!matchedEmp ? (
              <span>Enter Name, Mobile Number or Emp ID to Continue</span>
            ) : !isOtpVerified ? (
              <span>{otpContinueLabel}</span>
            ) : (
              <>
                <span>Review & Submit Leave</span>
                <ArrowRight size={16} />
              </>
            )}
          </button>
        </form>
      )}
    </div>
  );
}
