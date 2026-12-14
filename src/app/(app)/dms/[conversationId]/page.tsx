'use client';
import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useSearchParams } from 'next/navigation';
import { MessageList } from '@/components/messaging/message-list';
import { RichComposer } from '@/components/messaging/rich-composer';
import { getPusherClient } from '@/lib/pusher/client';
import { playMessageSound } from '@/lib/sounds';
import type { MessageWithReactions } from '@/components/messaging/message-item';
import type { User } from '@/lib/db/schema/messaging';
import { apiFetch } from '@/lib/base-path';
import { dmChannel } from '@/lib/pusher/channels';

type Reaction = { emoji: string; count: number; userIds: string[] };
type DmMessage = MessageWithReactions & { parentMessageId?: string | null };

export default function DmPage() {
  return <Suspense fallback={null}><DmConversation /></Suspense>;
}

function DmConversation() {
  const { conversationId } = useParams<{ conversationId: string }>();
  // /dms/<id>?ask=claude is how the Claude app opens: your own conversation, ready to ask.
  const askClaude = useSearchParams().get('ask') === 'claude';
  const [all, setAll] = useState<DmMessage[]>([]);
  const [users, setUsers] = useState<Record<string, User>>({});
  const [orgId, setOrgId] = useState('');
  const [currentUserId, setCurrentUserId] = useState('');
  const [participantIds, setParticipantIds] = useState<string[] | null>(null);
  const [threadId, setThreadId] = useState<string | null>(null);
  const threadRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setThreadId(null);
    apiFetch('/api/messaging/users/me').then((r) => r.json()).then((me: User) => {
      setOrgId(me.orgId);
      setCurrentUserId(me.id);
    });

    apiFetch(`/api/messaging/dms/${conversationId}/messages`)
      .then((r) => r.json())
      .then((data: DmMessage[]) => setAll(data.map((m) => ({ ...m, reactions: m.reactions ?? [] }))));

    apiFetch('/api/messaging/users')
      .then((r) => r.json())
      .then((data: { user: User }[]) => setUsers(Object.fromEntries(data.map(({ user }) => [user.id, user]))));

    // Who is actually in THIS conversation. The header used to show whichever
    // other person in the organization came first, not the one you were talking to.
    apiFetch('/api/messaging/dms')
      .then((r) => r.json())
      .then((convos: { id: string; participantIds: string[] | null }[]) => {
        setParticipantIds(convos.find((c) => c.id === conversationId)?.participantIds ?? []);
      });
  }, [conversationId]);

  const otherUser = useMemo(() => {
    if (!participantIds || !currentUserId) return null;
    const otherId = participantIds.find((id) => id !== currentUserId);
    return otherId ? users[otherId] ?? null : null;
  }, [participantIds, currentUserId, users]);
  const isSelf = !!participantIds && !!currentUserId && participantIds.every((id) => id === currentUserId);
  const me = users[currentUserId];

  useEffect(() => {
    if (!orgId) return;
    const pusher = getPusherClient();
    const ch = dmChannel(orgId, conversationId);
    const sub = pusher.subscribe(ch);
    sub.bind('dm.new', ({ message }: { message: DmMessage }) => {
      setAll((prev) => prev.some((m) => m.id === message.id) ? prev : [...prev, { ...message, reactions: message.reactions ?? [] }]);
      if (message.userId !== currentUserId && !message.isAiResponse) {
        const soundEnabled = localStorage.getItem('vibe:sounds') !== 'false';
        if (soundEnabled) playMessageSound();
      }
    });
    // Claude's answer arrives as a placeholder, then streams in.
    sub.bind('claude.chunk', ({ messageId, chunk }: { messageId: string; chunk: string }) => {
      setAll((prev) => prev.map((m) => m.id === messageId ? { ...m, content: (m.content === '...' ? '' : m.content) + chunk } : m));
    });
    sub.bind('claude.complete', ({ messageId, content }: { messageId: string; content: string }) => {
      setAll((prev) => prev.map((m) => m.id === messageId ? { ...m, content } : m));
    });
    sub.bind('dm.reactions', ({ messageId, reactions }: { messageId: string; reactions: Reaction[] }) => {
      setAll((prev) => prev.map((m) => m.id === messageId ? { ...m, reactions } : m));
    });
    return () => { sub.unbind_all(); pusher.unsubscribe(ch); };
  }, [conversationId, orgId, currentUserId]);

  // Replies live in a thread; the main list shows each thread once, with its count.
  const { top, repliesOf } = useMemo(() => {
    const repliesOf: Record<string, DmMessage[]> = {};
    const top: DmMessage[] = [];
    for (const m of all) {
      if (m.parentMessageId) (repliesOf[m.parentMessageId] ??= []).push(m);
      else top.push(m);
    }
    return {
      repliesOf,
      top: top.map((m) => {
        const r = repliesOf[m.id] ?? [];
        return r.length
          ? { ...m, threadReplyCount: r.length, threadLastReplyAt: r[r.length - 1].createdAt }
          : m;
      }),
    };
  }, [all]);
  const threadParent = threadId ? top.find((m) => m.id === threadId) ?? null : null;

  async function send(content: string, parentMessageId?: string) {
    const res = await apiFetch(`/api/messaging/dms/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parentMessageId ? { content, parentMessageId } : { content }),
    });
    if (res.ok) {
      const message = (await res.json()) as DmMessage;
      setAll((prev) => prev.some((m) => m.id === message.id) ? prev : [...prev, { ...message, reactions: [] }]);
    }
  }

  async function react(messageId: string, emoji: string) {
    const res = await apiFetch(`/api/messaging/dms/${conversationId}/messages/${messageId}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji }),
    });
    if (res.ok) {
      const { reactions } = (await res.json()) as { reactions: Reaction[] };
      setAll((prev) => prev.map((m) => m.id === messageId ? { ...m, reactions } : m));
    }
  }

  async function unreact(messageId: string, emoji: string) {
    const res = await apiFetch(
      `/api/messaging/dms/${conversationId}/messages/${messageId}/reactions?emoji=${encodeURIComponent(emoji)}`,
      { method: 'DELETE' },
    );
    if (res.ok) {
      const { reactions } = (await res.json()) as { reactions: Reaction[] };
      setAll((prev) => prev.map((m) => m.id === messageId ? { ...m, reactions } : m));
    }
  }

  const title = isSelf ? `${me?.name ?? 'You'} (you)` : otherUser?.name;
  const subtitle = isSelf ? 'Notes to yourself. Mention @Claude to ask Claude privately.' : otherUser?.email;
  const avatarName = isSelf ? me?.name : otherUser?.name;

  return (
    <div style={{ display: 'flex', height: '100%' }}>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
        <div
          className="flex items-center px-5"
          style={{ height: 56, background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)' }}
        >
          {title ? (
            <div className="flex items-center gap-2">
              <div
                className="h-7 w-7 rounded-full flex items-center justify-center text-white text-xs font-bold"
                style={{ background: '#2563eb' }}
              >
                {avatarName?.[0]?.toUpperCase()}
              </div>
              <div>
                <div className="font-bold text-[18px] text-[var(--text-primary)] leading-none">{title}</div>
                <div className="text-xs text-[var(--text-muted)]">{subtitle}</div>
              </div>
            </div>
          ) : (
            <span className="font-semibold text-sm text-[var(--text-primary)]">Direct Message</span>
          )}
        </div>
        <MessageList
          messages={top}
          users={users}
          currentUserId={currentUserId}
          onReact={react}
          onUnreact={unreact}
          onReply={(m) => setThreadId(m.id)}
        />
        <RichComposer
          onSend={(content) => send(content)}
          placeholder={isSelf ? 'Jot something down, or ask @Claude…' : `Message ${otherUser?.name ?? '…'}`}
          orgUsers={Object.values(users)}
          initialText={askClaude ? '@Claude\u00A0' : undefined}
        />
      </div>

      {threadParent && (
        <div ref={threadRef} style={{ width: 380, borderLeft: '1px solid var(--border)', display: 'flex', flexDirection: 'column', background: 'var(--bg-elevated)' }}>
          <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
            <span className="font-semibold text-sm">Thread</span>
            <button onClick={() => setThreadId(null)} className="text-[var(--text-muted)] hover:text-[var(--text-primary)] text-xs">✕</button>
          </div>
          <div className="flex-1 overflow-y-auto p-2">
            <MessageList
              messages={[threadParent, ...(repliesOf[threadParent.id] ?? [])]}
              users={users}
              currentUserId={currentUserId}
              onReact={react}
              onUnreact={unreact}
              onReply={() => threadRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()}
            />
          </div>
          <RichComposer
            onSend={(content) => send(content, threadParent.id)}
            placeholder="Reply in thread..."
            orgUsers={Object.values(users)}
            parentMessageId={threadParent.id}
          />
        </div>
      )}
    </div>
  );
}
