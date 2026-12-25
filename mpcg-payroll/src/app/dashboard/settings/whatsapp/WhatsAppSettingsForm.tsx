'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { saveWhatsAppConfig, testWhatsAppMessage, testEmailAlertMessage } from '@/actions/whatsapp-settings';
import { WhatsAppSettings } from '@/lib/whatsapp';
import type { NotificationChannel, NotificationChannelConfig } from '@/lib/notification-channels';
import { MessageSquare, Key, Phone, Mail, CheckCircle, Save, Send, Shield, AlertCircle, ToggleLeft, ToggleRight, Globe } from 'lucide-react';

const DEFAULT_CHANNELS: NotificationChannelConfig = {
  otpChannel: 'EMAIL',
  attendanceChannel: 'EMAIL',
  leaveStatusChannel: 'EMAIL',
  leaveApprovalOtpEmail: '',
  notifyLoginEmail: true,
  notifyLogoutEmail: true,
  notifyLeaveStatusEmail: true,
};

function ChannelSegment({
  value,
  onChange,
}: {
  value: NotificationChannel;
  onChange: (next: NotificationChannel) => void;
}) {
  const options: Array<{ key: NotificationChannel; label: string; color: string }> = [
    { key: 'EMAIL', label: 'Email', color: '#0284c7' },
    { key: 'WHATSAPP', label: 'WhatsApp', color: '#16a34a' },
    { key: 'BOTH', label: 'Both', color: '#7c3aed' },
  ];

  return (
    <div style={{ display: 'inline-flex', background: 'rgba(15, 23, 42, 0.55)', padding: '3px', borderRadius: '8px', border: '1px solid var(--border-color, rgba(255,255,255,0.1))', gap: '2px' }}>
      {options.map((opt) => {
        const active = value === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onChange(opt.key)}
            style={{
              padding: '0.35rem 0.75rem',
              borderRadius: '6px',
              border: 'none',
              cursor: 'pointer',
              fontSize: '0.78rem',
              fontWeight: active ? 700 : 500,
              background: active ? opt.color : 'transparent',
              color: active ? '#ffffff' : 'var(--text-secondary)',
              transition: 'all 0.15s ease',
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export default function WhatsAppSettingsForm({
  initialConfig,
  initialChannelConfig = DEFAULT_CHANNELS,
}: {
  initialConfig: WhatsAppSettings;
  initialChannelConfig?: NotificationChannelConfig;
}) {
  const [config, setConfig] = useState<WhatsAppSettings>(initialConfig);
  const [channels, setChannels] = useState<NotificationChannelConfig>(initialChannelConfig);
  const [saving, setSaving] = useState(false);
  const [testMobile, setTestMobile] = useState('');
  const [testEmail, setTestEmail] = useState('');
  const [testing, setTesting] = useState(false);
  const [testingEmail, setTestingEmail] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [testResult, setTestResult] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [emailTestResult, setEmailTestResult] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const router = useRouter();

  // Prevent accidental tab reload if user typed without saving
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty]);

  const handleToggle = (key: keyof WhatsAppSettings) => {
    setConfig(prev => ({ ...prev, [key]: !prev[key] }));
    setIsDirty(true);
  };

  const handleChange = (key: keyof WhatsAppSettings, value: string) => {
    setConfig(prev => ({ ...prev, [key]: value }));
    setIsDirty(true);
  };

  const handleUseCurrentDomain = () => {
    if (typeof window !== 'undefined' && window.location.origin) {
      handleChange('publicAppUrl', window.location.origin);
    }
  };

  const handleChannelChange = (key: 'otpChannel' | 'attendanceChannel' | 'leaveStatusChannel', val: NotificationChannel) => {
    setChannels((prev) => ({ ...prev, [key]: val }));
    setIsDirty(true);
  };

  const handleApplyAllChannel = (mode: NotificationChannel) => {
    setChannels((prev) => ({
      ...prev,
      otpChannel: mode,
      attendanceChannel: mode,
      leaveStatusChannel: mode,
    }));
    setIsDirty(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMessage(null);

    const result = await saveWhatsAppConfig(config, channels);
    if (result.success) {
      setStatusMessage({ type: 'success', text: result.message });
      setIsDirty(false);
      router.refresh();
    } else {
      setStatusMessage({ type: 'error', text: result.message });
    }
    setSaving(false);
  };

  const handleSendTestEmail = async (type: 'LOGIN' | 'LOGOUT' | 'LEAVE' | 'OTP') => {
    if (!testEmail || !testEmail.includes('@')) {
      setEmailTestResult({ type: 'error', text: 'Please enter a valid email address for testing.' });
      return;
    }
    setTestingEmail(true);
    setEmailTestResult(null);
    const res = await testEmailAlertMessage(testEmail, type);
    setEmailTestResult({ type: res.success ? 'success' : 'error', text: res.message });
    setTestingEmail(false);
  };

  const handleSendTestType = async (type: 'LOGIN' | 'LOGOUT' | 'LEAVE') => {
    if (!testMobile) {
      setTestResult({ type: 'error', text: 'Please enter a mobile number for testing.' });
      return;
    }
    setTesting(true);
    setTestResult(null);

    const res = await testWhatsAppMessage(testMobile, type);
    if (res.success) {
      setTestResult({ type: 'success', text: res.message });
    } else {
      setTestResult({ type: 'error', text: res.message });
    }
    setTesting(false);
  };

  return (
    <div style={{ maxWidth: '800px', display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {statusMessage && (
        <div style={{
          padding: '1rem 1.25rem',
          borderRadius: '10px',
          background: statusMessage.type === 'success' ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
          border: `1px solid ${statusMessage.type === 'success' ? 'rgba(34,197,94,0.3)' : 'rgba(239,68,68,0.3)'}`,
          color: statusMessage.type === 'success' ? '#22c55e' : '#ef4444',
          fontSize: '0.875rem',
          fontWeight: 500,
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
        }}>
          {statusMessage.type === 'success' ? <CheckCircle size={18} /> : <AlertCircle size={18} />}
          <span>{statusMessage.text}</span>
        </div>
      )}

      <form onSubmit={handleSave} style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        {/* Delivery Channel Toggle Card (Email vs WhatsApp vs Both) */}
        <div className="glass-card-static" style={{ border: '1px solid rgba(14, 165, 233, 0.35)', background: 'rgba(14, 165, 233, 0.04)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', marginBottom: '1rem' }}>
            <div>
              <h3 style={{ fontSize: '1.08rem', fontWeight: 700, color: 'var(--text-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <Mail size={19} style={{ color: '#0ea5e9' }} />
                Notification Delivery Channels (Email / WhatsApp Toggle)
              </h3>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '0.2rem', marginBottom: 0 }}>
                Switch between Email (SMTP), WhatsApp (Gupshup), or Both globally without changing code.
              </p>
            </div>

            <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleApplyAllChannel('EMAIL')} style={{ fontSize: '0.75rem', borderColor: '#0284c7', color: '#38bdf8' }}>
                All Email
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleApplyAllChannel('WHATSAPP')} style={{ fontSize: '0.75rem', borderColor: '#16a34a', color: '#4ade80' }}>
                All WhatsApp
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleApplyAllChannel('BOTH')} style={{ fontSize: '0.75rem', borderColor: '#7c3aed', color: '#c4b5fd' }}>
                All Both
              </button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', padding: '0.7rem 0.9rem', borderRadius: '10px', background: 'rgba(15,23,42,0.35)', border: '1px solid rgba(255,255,255,0.06)' }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)' }}>OTP Verification Codes</div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-tertiary)' }}>Employee Portal login OTP, Leave application OTP, and Leave approval OTP</div>
              </div>
              <ChannelSegment value={channels.otpChannel} onChange={(val) => handleChannelChange('otpChannel', val)} />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', padding: '0.7rem 0.9rem', borderRadius: '10px', background: 'rgba(15,23,42,0.35)', border: '1px solid rgba(255,255,255,0.06)' }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)' }}>Login / Logout Attendance Alerts</div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-tertiary)' }}>Automatic check-in and check-out alerts from biometric punches</div>
              </div>
              <ChannelSegment value={channels.attendanceChannel} onChange={(val) => handleChannelChange('attendanceChannel', val)} />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem', padding: '0.7rem 0.9rem', borderRadius: '10px', background: 'rgba(15,23,42,0.35)', border: '1px solid rgba(255,255,255,0.06)' }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--text-primary)' }}>Leave Status Alerts</div>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-tertiary)' }}>Approved, Rejected, and Cancelled leave notifications to employees</div>
              </div>
              <ChannelSegment value={channels.leaveStatusChannel} onChange={(val) => handleChannelChange('leaveStatusChannel', val)} />
            </div>

            <div className="form-group" style={{ marginTop: '0.25rem', marginBottom: 0 }}>
              <label className="form-label">Leave Approval OTP Email (Management Approver)</label>
              <input
                type="email"
                className="form-input"
                value={channels.leaveApprovalOtpEmail || ''}
                onChange={(e) => {
                  setChannels((prev) => ({ ...prev, leaveApprovalOtpEmail: e.target.value }));
                  setIsDirty(true);
                }}
                placeholder="e.g. management@mypainclinicglobal.com (leave blank to use SMTP sender email)"
              />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', paddingTop: '0.5rem', borderTop: '1px solid rgba(255,255,255,0.08)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                <input
                  type="checkbox"
                  checked={channels.notifyLoginEmail}
                  onChange={(e) => {
                    setChannels((prev) => ({ ...prev, notifyLoginEmail: e.target.checked }));
                    setIsDirty(true);
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#0284c7' }}
                />
                <span>Email on <strong>Login / Check-in</strong></span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                <input
                  type="checkbox"
                  checked={channels.notifyLogoutEmail}
                  onChange={(e) => {
                    setChannels((prev) => ({ ...prev, notifyLogoutEmail: e.target.checked }));
                    setIsDirty(true);
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#0284c7' }}
                />
                <span>Email on <strong>Logout / Check-out</strong></span>
              </label>

              <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer', fontSize: '0.84rem', color: 'var(--text-primary)' }}>
                <input
                  type="checkbox"
                  checked={channels.notifyLeaveStatusEmail}
                  onChange={(e) => {
                    setChannels((prev) => ({ ...prev, notifyLeaveStatusEmail: e.target.checked }));
                    setIsDirty(true);
                  }}
                  style={{ width: '16px', height: '16px', accentColor: '#0284c7' }}
                />
                <span>Email on <strong>Leave Status</strong></span>
              </label>
            </div>
          </div>
        </div>

        {/* Enable / Disable Switch */}
        <div className="glass-card-static" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              <MessageSquare size={20} style={{ color: '#25D366' }} /> Enable WhatsApp Notifications
            </h3>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
              Automatically send WhatsApp alerts to employees upon Login (Check-in) and Logout (Check-out).
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleToggle('enabled')}
            style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
          >
            {config.enabled ? (
              <ToggleRight size={44} color="#25D366" />
            ) : (
              <ToggleLeft size={44} color="#94a3b8" />
            )}
          </button>
        </div>

        {/* Gupshup API Configuration */}
        <div className="glass-card-static">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1.25rem' }}>
            <Key size={18} style={{ color: '#06b6d4' }} />
            <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>Gupshup WhatsApp API Credentials</h3>
          </div>

          <div className="grid-2" style={{ gap: '1rem' }}>
            <div className="form-group" style={{ gridColumn: 'span 2' }}>
              <label className="form-label">Gupshup API Key *</label>
              <input
                type="password"
                className="form-input"
                value={config.apiKey}
                onChange={(e) => handleChange('apiKey', e.target.value)}
                placeholder="Enter Gupshup API Key or leave blank if set in .env"
              />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '0.25rem', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                <Shield size={12} style={{ color: '#10b981' }} />
                <span>Can be set securely in <code>.env</code> as <code>GUPSHUP_API_KEY</code>. Leaving blank will use the <code>.env</code> value.</span>
              </span>
            </div>

            <div className="form-group">
              <label className="form-label">Gupshup App Name</label>
              <input
                type="text"
                className="form-input"
                value={config.appName}
                onChange={(e) => handleChange('appName', e.target.value)}
                placeholder="e.g. MPCG_Payroll_App"
              />
            </div>

            <div className="form-group">
              <label className="form-label">Gupshup Source Phone Number *</label>
              <input
                type="text"
                className="form-input"
                value={config.sourceNumber}
                onChange={(e) => handleChange('sourceNumber', e.target.value)}
                placeholder="e.g. 919876543210 (With 91 Country Code)"
              />
            </div>

            <div className="form-group" style={{ gridColumn: 'span 2' }}>
              <label className="form-label">Public App URL / Domain (For WhatsApp Links)</label>
              <input
                type="text"
                className="form-input"
                value={config.publicAppUrl || ''}
                onChange={(e) => handleChange('publicAppUrl', e.target.value)}
                placeholder="e.g. https://payroll.mpcglobal.in (or your ngrok / live URL)"
              />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '0.25rem', display: 'block' }}>
                Used in WhatsApp salary slip links so employees can view and download their slip from their phones outside localhost.
              </span>
            </div>
          </div>
        </div>

        {/* Gupshup Approved Templates (For Production 100% Delivery) */}
        <div className="glass-card-static">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1rem' }}>
            <div>
              <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)', margin: 0 }}>
                Use Gupshup Approved Templates (Recommended for Live Accounts)
              </h3>
              <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '0.25rem' }}>
                WhatsApp policy requires approved template messages for business-initiated notifications.
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleToggle('useTemplate')}
              style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
            >
              {config.useTemplate ? (
                <ToggleRight size={38} color="#25D366" />
              ) : (
                <ToggleLeft size={38} color="#94a3b8" />
              )}
            </button>
          </div>

          {config.useTemplate && (
            <div className="grid-2" style={{ gap: '1rem', paddingTop: '0.5rem' }}>
              <div className="form-group">
                <label className="form-label">Login Template ID</label>
                <input
                  type="text"
                  className="form-input"
                  value={config.templateIdLogin || ''}
                  onChange={(e) => handleChange('templateIdLogin', e.target.value)}
                  placeholder="e.g. 04d2b07e-19d8-4243-8f59-fbea38c40b1b"
                />
              </div>

              <div className="form-group">
                <label className="form-label">Logout Template ID</label>
                <input
                  type="text"
                  className="form-input"
                  value={config.templateIdLogout || ''}
                  onChange={(e) => handleChange('templateIdLogout', e.target.value)}
                  placeholder="e.g. af26e3dd-281a-41fd-ae1d-894bbffcc5a9"
                />
              </div>

              <div className="form-group">
                <label className="form-label">Leave / Employee OTP Template ID</label>
                <input
                  type="text"
                  className="form-input"
                  value={config.templateIdOtp || ''}
                  onChange={(e) => handleChange('templateIdOtp', e.target.value)}
                  placeholder="e.g. a932b713-b730-4dca-bf4c-da46e60b0581"
                />
              </div>

              <div className="form-group">
                <label className="form-label">Leave Status (Approval / Rejection) Template ID</label>
                <input
                  type="text"
                  className="form-input"
                  value={config.templateIdLeave || ''}
                  onChange={(e) => handleChange('templateIdLeave', e.target.value)}
                  placeholder="e.g. 7c38e912-3490-41bf-98f2-bb491a2718e2"
                />
              </div>

              <div className="form-group">
                <label className="form-label">
                  Salary Slip Direct PDF Template ID (Document Attachment 📎)
                </label>
                <input
                  type="text"
                  className="form-input"
                  value={config.templateIdSalarySlipMedia || ''}
                  onChange={(e) => handleChange('templateIdSalarySlipMedia', e.target.value)}
                  placeholder="e.g. 5a12b34c-6789-40de-8f12-ab34cd56ef78"
                />
                <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '0.25rem', display: 'block' }}>
                  Gupshup Media Template with <strong>Header: Media ➔ Document</strong>. Directly delivers the actual .pdf file in WhatsApp.
                </span>
              </div>

              <div className="form-group">
                <label className="form-label">
                  Salary Slip Text Template ID (With Download Link 🔗)
                </label>
                <input
                  type="text"
                  className="form-input"
                  value={config.templateIdSalarySlip || ''}
                  onChange={(e) => handleChange('templateIdSalarySlip', e.target.value)}
                  placeholder="e.g. 9b41e815-1234-45ab-89cd-ef0123456789"
                />
                <span style={{ fontSize: '0.75rem', color: 'var(--text-tertiary)', marginTop: '0.25rem', display: 'block' }}>
                  Standard Utility template sending a formatted summary with a 1-click download link. Used as primary or fallback.
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Notification Event Triggers */}
        <div className="glass-card-static">
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
            <Shield size={18} style={{ color: '#8b5cf6' }} />
            <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>Automated Alert Triggers</h3>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.875rem' }}>
            <label
              style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer', fontSize: '0.9rem', color: 'var(--text-primary)' }}
              onClick={() => handleToggle('notifyLogin')}
            >
              <input
                type="checkbox"
                checked={config.notifyLogin}
                onChange={() => {}}
                style={{ width: '18px', height: '18px', accentColor: '#25D366' }}
              />
              <span>Send WhatsApp Notification on <strong>Login / Check-in</strong></span>
            </label>

            <label
              style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer', fontSize: '0.9rem', color: 'var(--text-primary)' }}
              onClick={() => handleToggle('notifyLogout')}
            >
              <input
                type="checkbox"
                checked={config.notifyLogout}
                onChange={() => {}}
                style={{ width: '18px', height: '18px', accentColor: '#25D366' }}
              />
              <span>Send WhatsApp Notification on <strong>Logout / Check-out</strong></span>
            </label>

            <label
              style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', cursor: 'pointer', fontSize: '0.9rem', color: 'var(--text-primary)' }}
              onClick={() => handleToggle('notifyLeaveStatus')}
            >
              <input
                type="checkbox"
                checked={config.notifyLeaveStatus ?? true}
                onChange={() => {}}
                style={{ width: '18px', height: '18px', accentColor: '#25D366' }}
              />
              <span>Send WhatsApp Notification on <strong>Leave Approval / Rejection</strong></span>
            </label>
          </div>
        </div>

        <button type="submit" className="btn btn-primary btn-lg" disabled={saving} style={{ gap: '0.5rem' }}>
          <Save size={18} />
          {saving ? 'Saving Settings...' : 'Save Notification Settings'}
        </button>
      </form>

      {/* Test Email Alert Panel */}
      <div className="glass-card-static" style={{ marginTop: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
          <Mail size={18} style={{ color: '#0ea5e9' }} />
          <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>Test Email Alerts &amp; OTP</h3>
        </div>

        <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
          Verify your SMTP email setup by sending a sample <strong>Login</strong>, <strong>Logout</strong>, <strong>Leave Status</strong>, or <strong>OTP</strong> email.
        </p>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: '220px' }}>
            <Mail size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
            <input
              type="email"
              className="form-input"
              style={{ paddingLeft: '2.5rem' }}
              value={testEmail}
              onChange={(e) => setTestEmail(e.target.value)}
              placeholder="Enter email address (e.g. you@gmail.com)"
            />
          </div>

          <button type="button" className="btn btn-secondary" onClick={() => handleSendTestEmail('LOGIN')} disabled={testingEmail} style={{ gap: '0.4rem', whiteSpace: 'nowrap' }}>
            <Send size={15} /> {testingEmail ? 'Sending...' : 'Test Login Email'}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => handleSendTestEmail('LOGOUT')} disabled={testingEmail} style={{ gap: '0.4rem', whiteSpace: 'nowrap', background: '#0284c7', borderColor: '#0284c7' }}>
            <Send size={15} /> {testingEmail ? 'Sending...' : 'Test Logout Email'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => handleSendTestEmail('LEAVE')} disabled={testingEmail} style={{ gap: '0.4rem', whiteSpace: 'nowrap', color: '#16a34a', borderColor: '#16a34a' }}>
            <Send size={15} /> {testingEmail ? 'Sending...' : 'Test Leave Email'}
          </button>
          <button type="button" className="btn btn-secondary" onClick={() => handleSendTestEmail('OTP')} disabled={testingEmail} style={{ gap: '0.4rem', whiteSpace: 'nowrap', color: '#8b5cf6', borderColor: '#8b5cf6' }}>
            <Send size={15} /> {testingEmail ? 'Sending...' : 'Test OTP Email'}
          </button>
        </div>

        {emailTestResult && (
          <div style={{
            marginTop: '1rem',
            padding: '0.75rem 1rem',
            borderRadius: '8px',
            background: emailTestResult.type === 'success' ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
            color: emailTestResult.type === 'success' ? '#22c55e' : '#ef4444',
            fontSize: '0.85rem',
            fontWeight: 500,
          }}>
            {emailTestResult.text}
          </div>
        )}
      </div>

      {/* Test WhatsApp Connection Panel */}
      <div className="glass-card-static" style={{ marginTop: '0.5rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '1rem' }}>
          <Send size={18} style={{ color: '#25D366' }} />
          <h3 style={{ fontSize: '1rem', fontWeight: 600, color: 'var(--text-primary)' }}>Test Gupshup WhatsApp Messages</h3>
        </div>

        <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
          Test instant <strong>Login (Check-in)</strong>, <strong>Logout (Check-out)</strong>, or <strong>Leave Approval</strong> WhatsApp messages to verify Gupshup API credentials.
        </p>

        <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', flex: 1, minWidth: '220px' }}>
            <Phone size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-tertiary)' }} />
            <input
              type="text"
              className="form-input"
              style={{ paddingLeft: '2.5rem' }}
              value={testMobile}
              onChange={(e) => setTestMobile(e.target.value)}
              placeholder="Enter mobile number (e.g. 9876543210)"
            />
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => handleSendTestType('LOGIN')}
            disabled={testing}
            style={{ gap: '0.4rem', whiteSpace: 'nowrap' }}
          >
            <Send size={16} />
            {testing ? 'Sending...' : '📲 Test Login Alert'}
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => handleSendTestType('LOGOUT')}
            disabled={testing}
            style={{ gap: '0.4rem', whiteSpace: 'nowrap', background: '#0284c7', borderColor: '#0284c7' }}
          >
            <Send size={16} />
            {testing ? 'Sending...' : '🌙 Test Logout Alert'}
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => handleSendTestType('LEAVE')}
            disabled={testing}
            style={{ gap: '0.4rem', whiteSpace: 'nowrap', color: '#16a34a', borderColor: '#16a34a' }}
          >
            <Send size={16} />
            {testing ? 'Sending...' : '📋 Test Leave Alert'}
          </button>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => handleSendTestType('SALARY_SLIP' as any)}
            disabled={testing}
            style={{ gap: '0.4rem', whiteSpace: 'nowrap', color: '#8b5cf6', borderColor: '#8b5cf6' }}
          >
            <Send size={16} />
            {testing ? 'Sending...' : '📄 Test Salary Slip'}
          </button>
        </div>

        {testResult && (
          <div style={{
            marginTop: '1rem',
            padding: '0.75rem 1rem',
            borderRadius: '8px',
            background: testResult.type === 'success' ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
            color: testResult.type === 'success' ? '#22c55e' : '#ef4444',
            fontSize: '0.85rem',
            fontWeight: 500,
          }}>
            {testResult.text}
          </div>
        )}
      </div>
    </div>
  );
}
