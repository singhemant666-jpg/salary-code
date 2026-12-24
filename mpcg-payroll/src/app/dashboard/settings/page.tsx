'use client';

import { useState, useEffect } from 'react';
import { savePayrollSettings } from '@/actions/payroll';
import { Settings, Save } from 'lucide-react';

interface SettingsData {
  standard_working_hours: string;
  half_day_threshold: string;
  late_threshold_minutes: string;
  late_allowed_grace_count: string;
  late_rule_mode?: 'WITH_THRESHOLD' | 'COUNT_ONLY';
  sudden_leave_allowed_count?: string;
  overtime_after_hours: string;
  shift_start_time: string;
  shift_end_time: string;
  weekly_off_days: string;
  lop_calculation_method: string;
  lop_based_on: string;
  overtime_rate_per_hour: string;
  company_name: string;
  company_address: string;
  leave_approval_otp_phone?: string;
  realtime_cloud_url?: string;
  realtime_company_code?: string;
  realtime_username?: string;
  realtime_password?: string;
  has_realtime_password?: string;
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<SettingsData>({
    standard_working_hours: '8',
    half_day_threshold: '4',
    late_threshold_minutes: '10',
    late_allowed_grace_count: '5',
    late_rule_mode: 'WITH_THRESHOLD',
    sudden_leave_allowed_count: '3',
    overtime_after_hours: '8',
    shift_start_time: '09:00',
    shift_end_time: '18:00',
    weekly_off_days: '[0]',
    lop_calculation_method: 'fixed30',
    lop_based_on: 'gross',
    overtime_rate_per_hour: '100',
    company_name: 'MY PAIN CLINIC GLOBAL',
    company_address: '',
    leave_approval_otp_phone: '9967904923',
    realtime_cloud_url: 'http://realsoftcloud.com:85',
    realtime_company_code: '',
    realtime_username: '',
    realtime_password: '',
  });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  // Fetch all db settings dynamically using a client-side fetch or inline load
  useEffect(() => {
    async function fetchDbSettings() {
      try {
        const response = await fetch('/api/biometric/settings', { cache: 'no-store' });
        if (response.ok) {
          const dbSettings = await response.json();
          setSettings(prev => ({ ...prev, ...dbSettings }));
        }
      } catch (err) {
        console.error('Failed to load DB settings:', err);
      }
    }
    fetchDbSettings();
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage('');

    const formData = new FormData();
    Object.entries(settings).forEach(([key, value]) => {
      if (value !== undefined) {
        formData.append(key, String(value));
      }
    });

    const result = await savePayrollSettings(formData);
    if (result.success && settings.realtime_password && settings.realtime_password.trim() !== '') {
      setSettings((prev) => ({ ...prev, realtime_password: '', has_realtime_password: 'true' }));
    }
    setMessage(result.message);
    setSaving(false);
  };

  const handleSwitchLateRuleMode = async (nextMode: 'WITH_THRESHOLD' | 'COUNT_ONLY') => {
    setSettings((prev) => ({ ...prev, late_rule_mode: nextMode }));
    setSaving(true);
    setMessage('');
    const formData = new FormData();
    formData.append('late_rule_mode', nextMode);
    formData.append('late_allowed_grace_count', String(settings.late_allowed_grace_count ?? '5'));
    formData.append('late_threshold_minutes', String(settings.late_threshold_minutes ?? '10'));
    const result = await savePayrollSettings(formData);
    setMessage(
      result.success
        ? `Switched to ${nextMode === 'COUNT_ONLY' ? 'Count Only (No Minutes Threshold)' : 'With Time Threshold'} & saved! Re-run Calculate All in Payroll to apply to an existing month.`
        : result.message
    );
    setSaving(false);
  };

  const isCountOnlyLateMode = settings.late_rule_mode === 'COUNT_ONLY';

  return (
    <div className="animate-fade-in">
      <div className="page-header">
        <div>
          <h1 className="page-title">Payroll Settings</h1>
          <p className="page-subtitle">Configure working hours, LOP calculation, and other payroll rules</p>
        </div>
      </div>

      {message && (
        <div style={{
          padding: '0.875rem 1.25rem',
          background: 'rgba(34,197,94,0.1)',
          border: '1px solid rgba(34,197,94,0.2)',
          borderRadius: '10px',
          color: '#86efac',
          fontSize: '0.875rem',
          marginBottom: '1.5rem',
        }}>
          {message}
        </div>
      )}

      {/* Settings Navigation Cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
        <a href="/dashboard/settings/salary-slip-layout" style={{ textDecoration: 'none' }}>
          <div className="glass-card-static" style={{ padding: '1rem', display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer' }}>
            <div style={{ padding: '8px', borderRadius: '8px', background: 'rgba(16, 185, 129, 0.1)', color: '#34d399' }}>
              📄
            </div>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.95rem' }}>Salary Slip Layout</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Logos, Headers & Signatures</div>
            </div>
          </div>
        </a>

        <a href="/dashboard/settings/whatsapp" style={{ textDecoration: 'none' }}>
          <div className="glass-card-static" style={{ padding: '1rem', display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer' }}>
            <div style={{ padding: '8px', borderRadius: '8px', background: 'rgba(34, 197, 94, 0.1)', color: '#4ade80' }}>
              💬
            </div>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.95rem' }}>WhatsApp Gateway</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Slip Dispatch Config</div>
            </div>
          </div>
        </a>

        <a href="/dashboard/settings/email" style={{ textDecoration: 'none' }}>
          <div className="glass-card-static" style={{ padding: '1rem', display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer' }}>
            <div style={{ padding: '8px', borderRadius: '8px', background: 'rgba(59, 130, 246, 0.1)', color: '#60a5fa' }}>
              ✉️
            </div>
            <div>
              <div style={{ fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.95rem' }}>Email SMTP</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>Automated Email Dispatch</div>
            </div>
          </div>
        </a>
      </div>

      {/* Per-Employee Notice */}
      <div style={{
        padding: '1rem 1.25rem',
        background: 'rgba(6,182,212,0.08)',
        border: '1px solid rgba(6,182,212,0.2)',
        borderRadius: '10px',
        color: '#22d3ee',
        fontSize: '0.875rem',
        marginBottom: '1.5rem',
      }}>
        💡 <strong>Per-Employee Working Hours Active:</strong> Actual IN/OUT punch times reflect directly from your uploaded biometric sheet. Required daily working hours (e.g., 8 Hours vs 9 Hours) are set individually in each <strong>Employee Profile</strong> (Employees → View → Edit Profile).
      </div>

      <form onSubmit={handleSubmit}>


        {/* Strict Late Coming Rules for Doctors / Clinical */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem', background: 'rgba(234, 179, 8, 0.04)', border: '1px solid rgba(234, 179, 8, 0.2)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '0.9rem' }}>
            <h3 style={{ margin: 0, color: '#eab308', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              ⏱️ Strict Doctor & Staff Late Penalty Rule Configuration
            </h3>

            {/* Switch Button Between Logic 1 & Logic 2 */}
            <div style={{
              display: 'inline-flex',
              padding: '3px',
              borderRadius: '10px',
              background: 'rgba(15, 23, 42, 0.7)',
              border: '1px solid rgba(234, 179, 8, 0.25)',
              gap: '4px',
              flexWrap: 'wrap',
            }}>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSwitchLateRuleMode('WITH_THRESHOLD')}
                style={{
                  padding: '0.45rem 0.85rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: saving ? 'not-allowed' : 'pointer',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  transition: 'all 0.15s',
                  background: !isCountOnlyLateMode ? '#eab308' : 'transparent',
                  color: !isCountOnlyLateMode ? '#0f172a' : 'var(--text-secondary)',
                }}
              >
                ⏱️ Logic 1: Grace + Minutes Threshold
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => handleSwitchLateRuleMode('COUNT_ONLY')}
                style={{
                  padding: '0.45rem 0.85rem',
                  borderRadius: '8px',
                  border: 'none',
                  cursor: saving ? 'not-allowed' : 'pointer',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  transition: 'all 0.15s',
                  background: isCountOnlyLateMode ? '#10b981' : 'transparent',
                  color: isCountOnlyLateMode ? '#0f172a' : 'var(--text-secondary)',
                }}
              >
                🔢 Logic 2: 5 Late Allowed (No Min Threshold)
              </button>
            </div>
          </div>

          <div className="grid-2" style={{ marginBottom: '1rem' }}>
            <div className="form-group">
              <label className="form-label" style={{ color: '#eab308' }}>Allowed Late Arrivals Grace Limit (Days)</label>
              <input
                type="number"
                min="0"
                max="30"
                className="form-input"
                value={settings.late_allowed_grace_count ?? '5'}
                onChange={e => setSettings({...settings, late_allowed_grace_count: e.target.value})}
              />
              <span className="form-hint">Number of late arrivals allowed per month before half-day deductions start (default: 5)</span>
            </div>
            <div className="form-group" style={{ opacity: isCountOnlyLateMode ? 0.5 : 1 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
                <label className="form-label" style={{ color: '#eab308' }}>Late Threshold (Minutes)</label>
                {isCountOnlyLateMode && (
                  <span style={{
                    fontSize: '0.68rem',
                    fontWeight: 700,
                    padding: '1px 7px',
                    borderRadius: '999px',
                    background: 'rgba(16, 185, 129, 0.18)',
                    color: '#34d399',
                    border: '1px solid rgba(16, 185, 129, 0.35)',
                  }}>
                    Ignored in Logic 2
                  </span>
                )}
              </div>
              <input
                type="number"
                min="0"
                disabled={isCountOnlyLateMode}
                className="form-input"
                value={settings.late_threshold_minutes ?? '10'}
                onChange={e => setSettings({...settings, late_threshold_minutes: e.target.value})}
              />
              <span className="form-hint">
                {isCountOnlyLateMode
                  ? 'No minute threshold in Logic 2 — any late arrival counts strictly toward the allowed late limit.'
                  : 'Minutes after shift start time before arrival counts as penalized if exceeded'}
              </span>
            </div>
          </div>
          {isCountOnlyLateMode ? (
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.875rem', lineHeight: '1.6' }}>
              • <strong style={{ color: '#34d399' }}>Active Rule (Logic 2 — Count Only, No Minutes Threshold):</strong> First <strong>{settings.late_allowed_grace_count || 5} late arrivals</strong> of any duration are allowed with <strong>₹0 deduction</strong> (no minute limit).<br />
              • <strong>{(parseInt(String(settings.late_allowed_grace_count || 5), 10) || 5) + 1}th Late Arrival Onwards:</strong> Once late count exceeds <strong>{settings.late_allowed_grace_count || 5}</strong>, every subsequent late arrival deducts <strong>0.5 day LOP (half day salary deduction)</strong> regardless of minutes.<br />
              • <strong>Activation:</strong> Applies to any employee who has <em>Strict Doctor & Staff Late Penalty</em> enabled on their profile.
            </p>
          ) : (
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.875rem', lineHeight: '1.6' }}>
              • <strong>Active Rule (Logic 1 — Grace Policy with Threshold):</strong> First <strong>{settings.late_allowed_grace_count || 5} late arrivals</strong> within {settings.late_threshold_minutes || 10} mins are allowed as grace.<br />
              • <strong>{(parseInt(String(settings.late_allowed_grace_count || 5), 10) || 5) + 1}th Late Arrival Onwards / Exceeding {settings.late_threshold_minutes || 10}m:</strong> Any arrival exceeding {settings.late_threshold_minutes || 10} mins, or any late arrival after grace is exhausted, deducts <strong>0.5 day LOP (half day salary deduction)</strong> per occurrence.<br />
              • <strong>Activation:</strong> Applies to any employee who has <em>Strict Doctor & Staff Late Penalty</em> enabled on their profile.
            </p>
          )}
        </div>

        {/* Sudden / Unapproved Leave Penalty Rule Configuration */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem', background: 'rgba(239, 68, 68, 0.04)', border: '1px solid rgba(239, 68, 68, 0.2)' }}>
          <h3 style={{ marginBottom: '0.75rem', color: '#f87171', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            🚨 Sudden / Unapproved Leave Penalty Rule Configuration
          </h3>
          <div className="grid-2" style={{ marginBottom: '1rem' }}>
            <div className="form-group">
              <label className="form-label" style={{ color: '#f87171' }}>Allowed Sudden Leaves Grace Limit (Days)</label>
              <input
                type="number"
                min="0"
                max="30"
                className="form-input"
                value={settings.sudden_leave_allowed_count ?? '3'}
                onChange={e => setSettings({...settings, sudden_leave_allowed_count: e.target.value})}
              />
              <span className="form-hint">Number of unplanned / sudden absent days allowed per month before 2x double deduction starts (default: 3)</span>
            </div>
          </div>
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.875rem', lineHeight: '1.6' }}>
            • <strong>Grace Policy:</strong> First <strong>{settings.sudden_leave_allowed_count ?? 3} sudden absent days</strong> are charged at normal 1x LOP (grace period).<br />
            • <strong>Double Deduction (2x) Onwards:</strong> From the <strong>{(parseInt(String(settings.sudden_leave_allowed_count ?? 3), 10) || 3) + 1}th sudden absent day onwards</strong>, each unplanned absent day incurs a <strong>2x salary deduction (2 days LOP per absent day)</strong>.<br />
            • <strong>Leaves with Letter / Approval:</strong> Leaves approved with written applications in Leave Management are exempt from 2x deduction (always normal 1x LOP).<br />
            • <strong>Scope:</strong> Applied globally to all employees who have <em>Sudden Leave Penalty</em> enabled on their profile.
          </p>
        </div>

        {/* LOP & Overtime */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
          <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>LOP & Overtime Settings</h3>
          <div className="grid-3">
            <div className="form-group">
              <label className="form-label">LOP Calculation Method</label>
              <select className="form-select"
                value={settings.lop_calculation_method}
                onChange={e => setSettings({...settings, lop_calculation_method: e.target.value})}
              >
                <option value="calendar">Calendar Day (Salary ÷ Days in Month)</option>
                <option value="fixed30">Fixed 30 Day (Salary ÷ 30)</option>
              </select>
              <span className="form-hint">How to calculate per-day deduction</span>
            </div>
            <div className="form-group">
              <label className="form-label">LOP Based On</label>
              <select className="form-select"
                value={settings.lop_based_on}
                onChange={e => setSettings({...settings, lop_based_on: e.target.value})}
              >
                <option value="gross">Gross Salary (Basic+HRA+Conv+Other)</option>
                <option value="basic">Basic Salary Only</option>
                <option value="basic_hra">Basic + HRA</option>
              </select>
              <span className="form-hint">Which salary base to use for LOP</span>
            </div>
            <div className="form-group">
              <label className="form-label">Overtime Rate (₹/hour)</label>
              <input type="number" step="0.01" className="form-input"
                value={settings.overtime_rate_per_hour}
                onChange={e => setSettings({...settings, overtime_rate_per_hour: e.target.value})}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Weekly Off Days</label>
              <select className="form-select"
                value={settings.weekly_off_days}
                onChange={e => setSettings({...settings, weekly_off_days: e.target.value})}
              >
                <option value="[0]">Sunday only</option>
                <option value="[0,6]">Saturday & Sunday</option>
                <option value="[5,6]">Friday & Saturday</option>
              </select>
            </div>
          </div>
          <div style={{ marginTop: '1rem', paddingTop: '0.85rem', borderTop: '1px solid rgba(255, 255, 255, 0.08)' }}>
            <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.85rem', lineHeight: '1.5' }}>
              • <strong>Missing Biometric Attendance:</strong> Failure to mark biometric attendance directly results in a <strong>half-day deduction (0.5 day LOP)</strong> per missing punch occurrence.
            </p>
          </div>
        </div>

        {/* Realtime Biometric Cloud Settings */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
          <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            📡 Realtime RS 70 Biometric Cloud Integration
          </h3>
          <p className="text-xs text-muted" style={{ marginBottom: '1rem' }}>
            Configure your Realsoft Cloud (<code style={{ color: 'var(--accent-primary)' }}>http://realsoftcloud.com:85</code>) credentials for 1-click automatic punch log synchronization.
          </p>
          <div className="grid-2">
            <div className="form-group">
              <label className="form-label">Realsoft Cloud Server URL</label>
              <input
                className="form-input"
                placeholder="http://realsoftcloud.com:85"
                value={(settings as any).realtime_cloud_url || 'http://realsoftcloud.com:85'}
                onChange={e => setSettings({...settings, realtime_cloud_url: e.target.value} as any)}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Company Code / Customer ID</label>
              <input
                className="form-input"
                placeholder="e.g. MPCG01"
                value={(settings as any).realtime_company_code || ''}
                onChange={e => setSettings({...settings, realtime_company_code: e.target.value} as any)}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Realsoft Cloud Username</label>
              <input
                className="form-input"
                placeholder="Admin username"
                value={(settings as any).realtime_username || ''}
                onChange={e => setSettings({...settings, realtime_username: e.target.value} as any)}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Realsoft Cloud Password</label>
              <input
                type="password"
                className="form-input"
                placeholder={settings.has_realtime_password === 'true' ? '•••••••• (Saved securely — leave blank to keep current password)' : 'Admin password'}
                autoComplete="new-password"
                value={(settings as any).realtime_password || ''}
                onChange={e => setSettings({...settings, realtime_password: e.target.value} as any)}
              />
            </div>
          </div>
        </div>

        {/* Leave Approval Security (OTP Verification) */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem', background: 'rgba(6, 182, 212, 0.04)', border: '1px solid rgba(6, 182, 212, 0.2)' }}>
          <h3 style={{ marginBottom: '0.75rem', color: '#06b6d4', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            🔐 Leave Approval OTP Verification Number
          </h3>
          <div className="form-group" style={{ maxWidth: '400px' }}>
            <label className="form-label" style={{ color: '#06b6d4' }}>Approver Mobile Number (WhatsApp OTP)</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <span style={{ color: 'var(--text-muted)', fontWeight: 600 }}>+91</span>
              <input
                type="text"
                maxLength={10}
                className="form-input"
                placeholder="9967904923"
                value={(settings as any).leave_approval_otp_phone || '9967904923'}
                onChange={e => setSettings({...settings, leave_approval_otp_phone: e.target.value.replace(/\D/g, '')} as any)}
              />
            </div>
            <span className="form-hint">6-digit OTP will be sent to this WhatsApp mobile number to authorize leave approvals. You can update this number at any time.</span>
          </div>
        </div>

        {/* Company */}
        <div className="glass-card-static" style={{ marginBottom: '1.5rem' }}>
          <h3 style={{ marginBottom: '1.25rem', color: 'var(--text-primary)' }}>Company Information</h3>
          <div className="grid-2">
            <div className="form-group">
              <label className="form-label">Company Name</label>
              <input className="form-input"
                value={settings.company_name}
                onChange={e => setSettings({...settings, company_name: e.target.value})}
              />
            </div>
            <div className="form-group">
              <label className="form-label">Company Address</label>
              <input className="form-input"
                value={settings.company_address}
                onChange={e => setSettings({...settings, company_address: e.target.value})}
              />
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <button type="submit" className="btn btn-primary btn-lg" disabled={saving}>
            <Save size={16} />
            {saving ? 'Saving...' : 'Save Settings'}
          </button>
        </div>
      </form>
    </div>
  );
}
