'use client';

import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { updateLeaveStatus } from '@/actions/leaves';
import ApproveLeaveModal from './ApproveLeaveModal';
import { Eye, FileText, X, Check, AlertCircle } from 'lucide-react';

interface LeaveReasonModalProps {
  leave: {
    id: string;
    status: string;
    reason: string | null;
    isSuddenLeave?: boolean;
    employeeName: string;
    employeeId: string;
    department?: string | null;
    mobileNumber?: string | null;
    fromDateStr: string;
    toDateStr: string;
    fromDateRaw: string;
    toDateRaw: string;
    leaveType: string;
    isHalfDay?: boolean;
    halfDayTime?: string | null;
    createdAt?: string;
    clashes?: any[];
  };
}

function formatAppliedDateTime(isoString?: string): string {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    });
  } catch {
    return '';
  }
}

export default function LeaveReasonModal({ leave }: LeaveReasonModalProps) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [isApproveModalOpen, setIsApproveModalOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleStatusChange = async (newStatus: 'APPROVED' | 'REJECTED') => {
    let rejectionReason: string | undefined;
    if (newStatus === 'REJECTED') {
      const reason = prompt('Enter rejection reason (optional):');
      if (reason === null) return;
      rejectionReason = reason;
    }
    setLoading(true);
    const res = await updateLeaveStatus(leave.id, newStatus, undefined, undefined, rejectionReason);
    setLoading(false);
    if (res.success) {
      if (res.whatsappUrl && !res.whatsappSent) {
        if (confirm(`Leave ${newStatus.toLowerCase()}! Automatic alert was not sent — open WhatsApp Web to notify the employee manually?`)) {
          window.open(res.whatsappUrl, '_blank');
        }
      } else {
        alert(res.message);
      }
      setIsOpen(false);
      router.refresh();
    } else {
      alert(res.message);
    }
  };

  const fullReason = leave.reason || 'No detailed reason provided.';
  // Short preview snippet (first line or up to 60 chars)
  const snippet = fullReason.split('\n')[0].slice(0, 65);
  const isLong = fullReason.length > 65 || fullReason.includes('\n');

  const modalContent = isOpen ? (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: '100vw',
        height: '100vh',
        backgroundColor: 'rgba(15, 23, 42, 0.82)',
        backdropFilter: 'blur(10px)',
        WebkitBackdropFilter: 'blur(10px)',
        zIndex: 999999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem',
        overflowY: 'auto',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) setIsOpen(false);
      }}
    >
      <div
        className="glass-card animate-fade-in"
        style={{
          width: '94%',
          maxWidth: '860px',
          maxHeight: '92vh',
          display: 'flex',
          flexDirection: 'column',
          backgroundColor: 'var(--bg-modal)',
          color: 'var(--text-on-modal)',
          border: '1px solid var(--modal-border)',
          borderRadius: '16px',
          boxShadow: 'var(--modal-shadow)',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div style={{
          padding: '1.25rem 1.75rem',
          borderBottom: '1px solid var(--border-primary)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          background: 'var(--bg-modal-header)'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
            <span style={{ fontSize: '1.4rem', background: 'rgba(99, 102, 241, 0.2)', padding: '0.45rem', borderRadius: '10px', border: '1px solid rgba(99, 102, 241, 0.35)' }}>
              📄
            </span>
            <div>
              <h3 style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-on-modal)', margin: 0 }}>
                Formal Leave Application Letter
              </h3>
              <span style={{ fontSize: '0.8rem', color: 'var(--text-label-muted)' }}>
                Application Details & Employee Reason Letter
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            style={{
              background: 'rgba(255, 255, 255, 0.08)',
              border: 'none',
              borderRadius: '8px',
              padding: '0.5rem',
              color: 'var(--text-label-muted)',
              cursor: 'pointer'
            }}
          >
            <X size={22} />
          </button>
        </div>

        {/* Modal Scrollable Body */}
        <div style={{ padding: '1.75rem', overflowY: 'auto', display: 'grid', gap: '1.5rem', flex: 1 }}>
          {/* Employee Header Info */}
          <div style={{
            background: 'var(--bg-modal-header)',
            border: '1px solid var(--border-primary)',
            borderRadius: '12px',
            padding: '1.15rem 1.5rem',
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))',
            gap: '1rem',
            fontSize: '0.875rem'
          }}>
            <div>
              <span style={{ color: 'var(--text-label-muted)', fontSize: '0.75rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em' }}>EMPLOYEE</span>
              <strong style={{ color: 'var(--text-on-modal)', fontSize: '1.05rem' }}>👤 {leave.employeeName}</strong>
              <span style={{ color: 'var(--text-label)', fontSize: '0.825rem', display: 'block' }}>({leave.employeeId})</span>
            </div>

            <div>
              <span style={{ color: 'var(--text-label-muted)', fontSize: '0.75rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em' }}>CONTACT</span>
              <strong style={{ color: 'var(--text-primary)', fontSize: '0.95rem' }}>📱 {leave.mobileNumber || 'N/A'}</strong>
              {leave.department && <span style={{ color: 'var(--text-label-muted)', fontSize: '0.8rem', display: 'block' }}>Dept: {leave.department}</span>}
            </div>

            <div>
              <span style={{ color: 'var(--text-label-muted)', fontSize: '0.75rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em' }}>LEAVE DATES</span>
              <strong style={{ color: 'var(--text-on-modal)', fontSize: '0.95rem' }}>📅 {leave.fromDateStr}</strong>
              {leave.fromDateStr !== leave.toDateStr && <span style={{ color: 'var(--text-label)', display: 'block' }}> to {leave.toDateStr}</span>}
            </div>

            <div>
              <span style={{ color: 'var(--text-label-muted)', fontSize: '0.75rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em' }}>CATEGORY / TYPE</span>
              <strong style={{ color: '#a5b4fc', fontSize: '0.95rem' }}>📌 {leave.leaveType.replace('_', ' ')}</strong>
              {leave.isHalfDay && (
                <span style={{ color: '#fbbf24', fontSize: '0.8rem', display: 'block', fontWeight: 600 }}>
                  Half Day {leave.halfDayTime ? `(${leave.halfDayTime})` : ''}
                </span>
              )}
            </div>

            {leave.createdAt && (
              <div>
                <span style={{ color: 'var(--text-label-muted)', fontSize: '0.75rem', display: 'block', textTransform: 'uppercase', letterSpacing: '0.05em' }}>APPLIED ON</span>
                <strong style={{ color: 'var(--text-on-modal)', fontSize: '0.95rem' }}>🕒 {formatAppliedDateTime(leave.createdAt)}</strong>
                <span style={{ color: 'var(--text-label-muted)', fontSize: '0.8rem', display: 'block' }}>Date Submitted</span>
              </div>
            )}
          </div>

          {/* Leave Status Indicator */}
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.75rem 1.25rem', background: 'rgba(255,255,255,0.03)', borderRadius: '10px', border: '1px solid rgba(255,255,255,0.08)' }}>
            <span style={{ fontSize: '0.9rem', color: 'var(--text-label)', fontWeight: 600 }}>Attendance & Status:</span>
            {leave.isSuddenLeave ? (
              <span style={{
                fontWeight: 700,
                fontSize: '0.85rem',
                padding: '0.35rem 0.85rem',
                borderRadius: '20px',
                background: 'rgba(239, 68, 68, 0.2)',
                color: '#f87171',
                border: '1px solid rgba(239, 68, 68, 0.4)'
              }}>
                🚨 ABSENT (SUDDEN LEAVE)
              </span>
            ) : (
              <span style={{
                fontWeight: 700,
                fontSize: '0.85rem',
                padding: '0.35rem 0.85rem',
                borderRadius: '20px',
                background: leave.status === 'APPROVED' ? 'rgba(34, 197, 94, 0.2)' : leave.status === 'REJECTED' ? 'rgba(239, 68, 68, 0.2)' : 'rgba(234, 179, 8, 0.2)',
                color: leave.status === 'APPROVED' ? '#4ade80' : leave.status === 'REJECTED' ? '#f87171' : '#fde047',
                border: `1px solid ${leave.status === 'APPROVED' ? 'rgba(34, 197, 94, 0.4)' : leave.status === 'REJECTED' ? 'rgba(239, 68, 68, 0.4)' : 'rgba(234, 179, 8, 0.4)'}`
              }}>
                {leave.status === 'PENDING' ? '⏳ PENDING HR APPROVAL' : leave.status}
              </span>
            )}
          </div>

          {/* Full Letter Body Card */}
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
            <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-label-accent)', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              Full Written Leave Letter & Reason
            </label>
            <div style={{
              background: 'var(--bg-input)',
              border: '1px solid var(--border-input)',
              borderRadius: '12px',
              padding: '1.5rem',
              color: 'var(--text-on-modal)',
              fontSize: '1rem',
              lineHeight: '1.75',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              minHeight: '220px',
              maxHeight: '50vh',
              overflowY: 'auto'
            }}>
              {fullReason}
            </div>
          </div>
        </div>

        {/* Footer Quick Action Bar */}
        <div style={{
          padding: '1rem 1.5rem',
          borderTop: '1px solid var(--border-primary)',
          background: 'var(--bg-modal-footer)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '1rem'
        }}>
          <button
            type="button"
            onClick={() => setIsOpen(false)}
            style={{
              padding: '0.6rem 1.2rem',
              background: 'var(--btn-ghost-bg)',
              color: 'var(--btn-ghost-text)',
              fontWeight: 600,
              fontSize: '0.85rem',
              borderRadius: '8px',
              border: '1px solid var(--btn-ghost-border)',
              cursor: 'pointer'
            }}
          >
            Close
          </button>

          {!leave.isSuddenLeave && leave.status === 'PENDING' && (
            <div style={{ display: 'flex', gap: '0.6rem' }}>
              <button
                type="button"
                onClick={() => handleStatusChange('REJECTED')}
                disabled={loading}
                style={{
                  padding: '0.6rem 1.25rem',
                  background: '#dc2626',
                  color: '#ffffff',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: loading ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  boxShadow: '0 4px 12px rgba(220, 38, 38, 0.3)'
                }}
              >
                <X size={16} /> {loading ? 'Saving...' : 'Reject Leave'}
              </button>

              <button
                type="button"
                onClick={() => setIsApproveModalOpen(true)}
                disabled={loading}
                style={{
                  padding: '0.6rem 1.25rem',
                  background: '#16a34a',
                  color: '#ffffff',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: loading ? 'not-allowed' : 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  boxShadow: '0 4px 12px rgba(22, 163, 74, 0.3)'
                }}
              >
                <Check size={16} /> Approve Leave
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return (
    <>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', maxWidth: '240px' }}>
        <div
          style={{
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: '0.82rem',
            color: 'var(--text-primary)',
            fontWeight: 500,
          }}
          title={fullReason}
        >
          {leave.reason ? snippet : <span style={{ color: 'var(--text-tertiary)' }}>—</span>}
        </div>

        {leave.reason && (
          <button
            type="button"
            onClick={() => setIsOpen(true)}
            className="leave-view-letter-btn"
          >
            <FileText size={11} /> View Letter {isLong ? '➔' : ''}
          </button>
        )}
      </div>

      {mounted && modalContent && createPortal(modalContent, document.body)}

      <ApproveLeaveModal
        leave={leave}
        isOpen={isApproveModalOpen}
        onClose={() => setIsApproveModalOpen(false)}
        onSuccess={() => {
          setIsOpen(false);
          router.refresh();
        }}
      />
    
      <style jsx>{`
        .leave-view-letter-btn {
          background: rgba(99, 102, 241, 0.08);
          border: 1px solid rgba(99, 102, 241, 0.22);
          border-radius: 4px;
          padding: 0.12rem 0.45rem;
          color: #818cf8;
          font-size: 0.72rem;
          font-weight: 600;
          cursor: pointer;
          display: inline-flex;
          align-items: center;
          gap: 0.28rem;
          width: fit-content;
          transition: all 0.15s ease;
        }
        .leave-view-letter-btn:hover {
          background: rgba(99, 102, 241, 0.18);
        }
        :global([data-theme="light"]) .leave-view-letter-btn {
          background: #eef2ff !important;
          border-color: #c7d2fe !important;
          color: #4338ca !important;
          font-weight: 700 !important;
        }
        :global([data-theme="light"]) .leave-view-letter-btn:hover {
          background: #e0e7ff !important;
          color: #3730a3 !important;
        }
      `}</style>

    </>
  );
}
