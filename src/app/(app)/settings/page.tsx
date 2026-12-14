import { redirect } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { getCurrentUser } from '@/lib/auth/session';
import { db } from '@/lib/db';
import { userPresence } from '@/lib/db/schema/messaging';
import { SettingsForm } from './settings-form';

/** Chat settings for the signed-in person: the sidebar's Settings link lands here. */
export default async function SettingsPage() {
  const user = await getCurrentUser();
  if (!user) redirect('/');
  const [presence] = await db.select().from(userPresence).where(eq(userPresence.userId, user.id));
  const shell = (process.env.NEXT_PUBLIC_SHELL_URL ?? 'https://app.erp.io').replace(/\/$/, '');

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-2xl px-6 py-8">
        <h1 className="text-2xl font-bold text-[var(--text-primary)]">Settings</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">How you appear in Chat, and what it does when messages arrive.</p>
        <SettingsForm
          name={user.name}
          email={user.email}
          role={user.role}
          statusMessage={presence?.statusMessage ?? ''}
          accountUrl={`${shell}/settings`}
        />
      </div>
    </div>
  );
}
