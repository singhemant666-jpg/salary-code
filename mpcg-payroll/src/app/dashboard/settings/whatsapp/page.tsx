export const dynamic = 'force-dynamic';
export const revalidate = 0;

import { getWhatsAppSettings } from '@/lib/whatsapp';
import { getNotificationChannelConfig } from '@/lib/notification-channels';
import WhatsAppSettingsForm from './WhatsAppSettingsForm';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

export default async function WhatsAppSettingsPage() {
  const [config, channelConfig] = await Promise.all([
    getWhatsAppSettings(),
    getNotificationChannelConfig(),
  ]);

  return (
    <div className="animate-fade-in" style={{ padding: '1.5rem 0' }}>
      <div style={{ marginBottom: '1.5rem' }}>
        <Link
          href="/dashboard/settings/salary-slip-layout"
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', color: 'var(--text-secondary)', textDecoration: 'none', fontSize: '0.875rem', marginBottom: '0.75rem' }}
        >
          <ArrowLeft size={16} /> Back to Template Settings
        </Link>
        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--text-primary)', margin: 0 }}>
          Notifications (Email &amp; WhatsApp)
        </h1>
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.875rem', marginTop: '0.25rem' }}>
          Choose Email, WhatsApp (Gupshup), or Both for OTPs, Login/Logout alerts, and Leave notifications.
        </p>
      </div>

      <WhatsAppSettingsForm initialConfig={config} initialChannelConfig={channelConfig} />
    </div>
  );
}
