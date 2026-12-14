'use client';
import React, { useEffect, useState } from 'react';
import { apiFetch } from '@/lib/base-path';

const ROLE_LABEL: Record<string, string> = {
  PLATFORM_ADMIN: 'Platform admin',
  ENTITY_ADMIN: 'Admin',
  MANAGER: 'Manager',
  TEAM_MEMBER: 'Member',
};

export function SettingsForm({ name, email, role, statusMessage, accountUrl }: {
  name: string; email: string; role: string; statusMessage: string; accountUrl: string;
}) {
  const [status, setStatus] = useState(statusMessage);
  const [savedStatus, setSavedStatus] = useState(statusMessage);
  const [saving, setSaving] = useState(false);
  const [sounds, setSounds] = useState(true);

  // Same switch as the speaker button in a channel header.
  useEffect(() => { setSounds(localStorage.getItem('vibe:sounds') !== 'false'); }, []);

  async function saveStatus(next: string) {
    setSaving(true);
    try {
      const res = await apiFetch('/api/messaging/presence', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ statusMessage: next.trim() || null }),
      });
      if (res.ok) { setStatus(next.trim()); setSavedStatus(next.trim()); }
    } finally {
      setSaving(false);
    }
  }

  function toggleSounds() {
    const next = !sounds;
    setSounds(next);
    localStorage.setItem('vibe:sounds', next ? 'true' : 'false');
  }

  const card = 'mt-6 rounded-xl border border-[var(--border)] bg-[var(--bg-elevated)] p-5';
  const label = 'text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]';

  return (
    <>
      <section className={card}>
        <h2 className={label}>Profile</h2>
        <dl className="mt-3 grid grid-cols-[120px_1fr] gap-y-2 text-sm">
          <dt className="text-[var(--text-muted)]">Name</dt><dd className="text-[var(--text-primary)]">{name}</dd>
          <dt className="text-[var(--text-muted)]">Email</dt><dd className="text-[var(--text-primary)]">{email}</dd>
          <dt className="text-[var(--text-muted)]">Role in Chat</dt><dd className="text-[var(--text-primary)]">{ROLE_LABEL[role] ?? role}</dd>
        </dl>
        <p className="mt-3 text-xs text-[var(--text-muted)]">
          Your name and email come from your ERP.io account. <a className="text-[var(--accent)] hover:underline" href={accountUrl}>Change them there</a>.
        </p>
      </section>

      <section className={card}>
        <h2 className={label}>Status</h2>
        <p className="mt-1 text-sm text-[var(--text-muted)]">Shown next to your name, so people know where you are.</p>
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => { e.preventDefault(); saveStatus(status); }}
        >
          <input
            aria-label="Status message"
            value={status}
            maxLength={100}
            onChange={(e) => setStatus(e.target.value)}
            placeholder="On site until 2"
            className="flex-1 rounded-lg border border-[var(--border)] bg-transparent px-3 py-2 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={saving || status.trim() === savedStatus}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
          >
            Save
          </button>
          {savedStatus && (
            <button type="button" onClick={() => saveStatus('')} disabled={saving} className="rounded-lg border border-[var(--border)] px-3 py-2 text-sm text-[var(--text-secondary)]">
              Clear
            </button>
          )}
        </form>
      </section>

      <section className={card}>
        <h2 className={label}>Notifications</h2>
        <label className="mt-3 flex items-center justify-between gap-4 text-sm">
          <span>
            <span className="block text-[var(--text-primary)]">Message sounds</span>
            <span className="block text-xs text-[var(--text-muted)]">A short tone for new messages, and a different one when you are mentioned. On this device.</span>
          </span>
          <input type="checkbox" checked={sounds} onChange={toggleSounds} className="h-4 w-4 accent-[var(--accent)]" />
        </label>
        <p className="mt-3 text-xs text-[var(--text-muted)]">
          When someone mentions you or sends you a direct message, you also get an email at {email}.
        </p>
      </section>
    </>
  );
}
