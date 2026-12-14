'use client';
import React from 'react';

export type NotificationRow = {
  id: string; type: string; channelId: string | null; messageId: string | null; isRead: boolean | null;
  createdAt: string | Date | null; actorName: string | null; channelName: string | null; preview: string | null;
};

const VERB: Record<string, string> = {
  mention: 'mentioned you',
  here: 'notified everyone here',
  channel: 'notified the channel',
  reply: 'replied to your thread',
  channel_invite: 'added you',
};

/** "Dana Whitfield mentioned you in #dispatch", then a one-line preview of the message. */
export function NotificationText({ n }: { n: NotificationRow }) {
  const verb = VERB[n.type] ?? n.type.replace(/_/g, ' ');
  return (
    <>
      <div className="text-sm text-[var(--text-primary)]">
        <span className="font-semibold">{n.actorName ?? 'Someone'}</span> {verb}
        {n.channelName ? <> in <span className="font-medium">#{n.channelName}</span></> : null}
      </div>
      {n.preview ? <div className="text-xs text-[var(--text-secondary,var(--text-muted))] mt-0.5 truncate">{n.preview}</div> : null}
    </>
  );
}

export function timeAgo(date: string | Date | null): string {
  if (!date) return '';
  const diff = Date.now() - new Date(date).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}
