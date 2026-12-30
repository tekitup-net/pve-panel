// What an admin sets for everyone: a message for the customers, the colours, and how the panel sends email.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { Appearance, EmailSettings, Notice } from '../../../src/admin/settings.types.ts';
import { get } from '../../shared/api.ts';
import { fail } from '../../shared/ui.js';
import { Head } from '../Head.tsx';
import { fresh } from '../lists.ts';
import { AppearanceCard } from './Appearance.tsx';
import { EmailCards } from './Email.tsx';
import { NoticeCard } from './Notice.tsx';

export interface SettingsProps {
  /** The address of the admin who is signed in: the test message is proposed to it. */
  me: string;
}

const NOTICE = ['admin', 'settings', 'notice'];
const APPEARANCE = ['admin', 'settings', 'appearance'];
const EMAIL = ['admin', 'settings', 'email'];

export function Settings({ me }: SettingsProps) {
  const client = useQueryClient();
  const notice = useQuery({ queryKey: NOTICE, queryFn: () => get<Notice>('/api/admin/settings/notice'), ...fresh });
  const appearance = useQuery({ queryKey: APPEARANCE, queryFn: () => get<Appearance>('/api/admin/settings/appearance'), ...fresh });
  const email = useQuery({ queryKey: EMAIL, queryFn: () => get<EmailSettings>('/api/admin/settings/email'), ...fresh });
  const error = notice.error ?? appearance.error ?? email.error;
  useEffect(() => { if (error) fail(error); }, [error]);
  if (!notice.data || !appearance.data || !email.data) return error ? null : <p className="muted">Loading…</p>;

  // Each card shows what the server answered to its last change.
  return (
    <div className="settings">
      <Head title="Settings" />
      <NoticeCard notice={notice.data} canEmail={email.data.configured} saved={(now) => client.setQueryData(NOTICE, now)} />
      <AppearanceCard appearance={appearance.data} saved={(now) => client.setQueryData(APPEARANCE, now)} />
      <EmailCards email={email.data} me={me} saved={(now) => client.setQueryData(EMAIL, now)} />
    </div>
  );
}
