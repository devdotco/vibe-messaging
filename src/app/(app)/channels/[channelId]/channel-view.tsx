'use client';
import { useRouter } from 'next/navigation';
import React, { useEffect, useState, useCallback, useRef } from 'react';
import { ChannelHeader } from '@/components/messaging/channel-header';
import { MessageList } from '@/components/messaging/message-list';
import { RichComposer } from '@/components/messaging/rich-composer';
import { ChannelSettingsPanel } from '@/components/messaging/channel-settings-panel';
import { SoundManager } from '@/components/messaging/sound-manager';
import { FilesTab } from '@/components/messaging/files-tab';
import { PinsTab } from '@/components/messaging/pins-tab';
import { getPusherClient } from '@/lib/pusher/client';
import type { Channel, User } from '@/lib/db/schema/messaging';
import type { MessageWithReactions } from '@/components/messaging/message-item';
import type { AttachmentMeta } from '@/components/messaging/rich-composer';
import { apiFetch } from '@/lib/base-path';
import { channelChannel } from '@/lib/pusher/channels';

type Tab = 'messages' | 'files' | 'pins';

interface Props {
  channel: Channel;
  initialMessages: MessageWithReactions[];
  usersMap: Record<string, User>;
  currentUser: User;
  memberCount: number;
}

interface TypingUser {
  userId: string;
  name: string;
}

const PM_URL = process.env.NEXT_PUBLIC_PM_URL ?? 'https://app.erp.io/pm';

export function ChannelView({ channel: initialChannel, initialMessages, usersMap, currentUser, memberCount }: Props) {
  const [channel, setChannel] = useState(initialChannel);
  const [messages, setMessages] = useState<MessageWithReactions[]>(initialMessages);
  const [streamingId, setStreamingId] = useState<string | undefined>();
  const [streamingContent, setStreamingContent] = useState('');
  const [threadMessage, setThreadMessage] = useState<MessageWithReactions | null>(null);
  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsTab, setSettingsTab] = useState<'general' | 'members' | 'projects'>('general');
  const router = useRouter();
  const [hasMore, setHasMore] = useState(initialMessages.length >= 50);
  const [loadingMore, setLoadingMore] = useState(false);
  const [showCreateTask, setShowCreateTask] = useState(false);
  const [taskMessageContent, setTaskMessageContent] = useState('');
  const [taskMessageId, setTaskMessageId] = useState('');
  const [linkedProjects, setLinkedProjects] = useState<{ projectId: string }[]>([]);
  const [activeTab, setActiveTab] = useState<Tab>('messages');

  // Pusher real-time subscription
  useEffect(() => {
    const pusher = getPusherClient();
    const channelName = channelChannel(currentUser.orgId, channel.id);
    const sub = pusher.subscribe(channelName);

    sub.bind('message.new', ({ message }: { message: MessageWithReactions }) => {
      if (message.parentMessageId) return; // thread replies stay out of main list
      setMessages((prev) => {
        if (prev.find((m) => m.id === message.id)) return prev;
        return [...prev, message];
      });
    });

    // Update parent's reply count when a thread reply is posted
    sub.bind('thread.reply', ({ parentId, threadReplyCount, threadLastReplyAt }: { parentId: string; threadReplyCount: number; threadLastReplyAt: string }) => {
      setMessages((prev) => prev.map((m) => m.id === parentId ? { ...m, threadReplyCount, threadLastReplyAt: new Date(threadLastReplyAt) } : m));
    });

    sub.bind('message.updated', ({ messageId, content, contentHtml }: { messageId: string; content: string; contentHtml?: string | null }) => {
      setMessages((prev) => prev.map((m) => m.id === messageId ? { ...m, content, contentHtml: contentHtml ?? null } : m));
    });

    sub.bind('message.deleted', ({ messageId }: { messageId: string }) => {
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    });

    sub.bind('message.pinned', ({ messageId }: { messageId: string }) => {
      setMessages((prev) => prev.map((m) => m.id === messageId ? { ...m, isPinned: true } : m));
    });

    sub.bind('message.unpinned', ({ messageId }: { messageId: string }) => {
      setMessages((prev) => prev.map((m) => m.id === messageId ? { ...m, isPinned: false, pinnedAt: null, pinnedBy: null } : m));
    });

    sub.bind('message.reaction', (evt: ReactionEvent) => {
      setMessages((prev) => prev.map((m) => applyReaction(m, evt)));
    });

    sub.bind('claude.thinking', ({ messageId }: { messageId: string }) => {
      setStreamingId(messageId);
      setStreamingContent('');
      setMessages((prev) => {
        if (prev.find((m) => m.id === messageId)) return prev;
        return [...prev, {
          id: messageId, channelId: channel.id, orgId: currentUser.orgId,
          userId: process.env.NEXT_PUBLIC_CLAUDE_BOT_USER_ID ?? 'claude',
          content: '...', isAiResponse: true, aiModel: 'claude-sonnet-5-5',
          createdAt: new Date(), reactions: [],
          contentHtml: null, aiTokensUsed: null, aiCostUsd: null,
          parentMessageId: null, threadReplyCount: 0, threadLastReplyAt: null,
          mentions: null, hasClaudeMention: false,
          hasHereMention: false, hasChannelMention: false,
          forwardedFromMessageId: null, forwardedFromChannelId: null,
          isPinned: false, pinnedAt: null, pinnedBy: null,
          editedAt: null, deletedAt: null, metadata: null, source: 'app',
        } as MessageWithReactions];
      });
    });

    sub.bind('claude.chunk', (_: { messageId: string; chunk: string }) => {
      setStreamingContent((prev) => prev + _.chunk);
    });

    sub.bind('claude.tool_use', ({ messageId, tools }: { messageId: string; tools: string[] }) => {
      const labels: Record<string, string> = {
        create_task: 'Creating task…',
        complete_task: 'Completing task…',
        list_tasks: 'Checking tasks…',
        get_project_status: 'Getting project status…',
      };
      const label = tools.map((t) => labels[t] ?? t).join(', ');
      setMessages((prev) => prev.map((m) =>
        m.id === messageId ? { ...m, metadata: { ...(m.metadata as object ?? {}), toolUseLabel: label } } : m,
      ));
    });

    sub.bind('claude.complete', ({ messageId, content }: { messageId: string; content: string }) => {
      setStreamingId(undefined);
      setStreamingContent('');
      setMessages((prev) => prev.map((m) => m.id === messageId ? { ...m, content, metadata: { streaming: false } } : m));
    });

    sub.bind('typing.update', ({ userId, name, typing }: { userId: string; name: string; typing: boolean }) => {
      if (userId === currentUser.id) return;
      setTypingUsers((prev) => {
        if (typing) {
          if (prev.find((u) => u.userId === userId)) return prev;
          return [...prev, { userId, name }];
        } else {
          return prev.filter((u) => u.userId !== userId);
        }
      });
    });

    return () => {
      sub.unbind_all();
      pusher.unsubscribe(channelName);
    };
  }, [channel.id, currentUser.orgId, currentUser.id]);

  const handleSend = useCallback(async (content: string, parentMessageId?: string, attachments?: AttachmentMeta[]) => {
    await apiFetch(`/api/messaging/channels/${channel.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, parentMessageId, attachments }),
    });
  }, [channel.id]);

  const handleReact = useCallback(async (messageId: string, emoji: string) => {
    await apiFetch(`/api/messaging/messages/${messageId}/reactions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emoji }),
    });
  }, []);

  const handleDelete = useCallback(async (messageId: string) => {
    await apiFetch(`/api/messaging/messages/${messageId}`, { method: 'DELETE' });
  }, []);

  const handleEdit = useCallback((_message: MessageWithReactions) => {
    // inline edit handled inside MessageItem — this is just a no-op placeholder to show the Edit button
  }, []);

  const handlePinToggle = useCallback((messageId: string, isPinned: boolean) => {
    setMessages((prev) => prev.map((m) => m.id === messageId ? { ...m, isPinned } : m));
  }, []);

  const handleCreateTask = useCallback(async (message: MessageWithReactions) => {
    setTaskMessageContent(message.content);
    setTaskMessageId(message.id);
    // Fetch linked projects for this channel
    const res = await apiFetch(`/api/messaging/channels/${channel.id}/projects`);
    const links = await res.json();
    setLinkedProjects(links);
    setShowCreateTask(true);
  }, [channel.id]);

  const handleLoadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    const oldest = messages[0];
    if (!oldest) { setLoadingMore(false); return; }
    const res = await apiFetch(`/api/messaging/channels/${channel.id}/messages?before=${encodeURIComponent(new Date(oldest.createdAt!).toISOString())}&limit=50`);
    const data = await res.json();
    const older: MessageWithReactions[] = data.messages ?? [];
    setMessages((prev) => [...older, ...prev]);
    setHasMore(data.hasMore ?? false);
    setLoadingMore(false);
  }, [channel.id, messages, loadingMore, hasMore]);

  const topLevelMessages = messages.filter((m) => !m.parentMessageId);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <ChannelHeader
        channel={channel}
        memberCount={memberCount}
        onSettings={() => { setSettingsTab('general'); setShowSettings(true); }}
        onMembers={() => { setSettingsTab('members'); setShowSettings(true); }}
        onSearch={() => router.push(`/search?channel=${channel.id}&name=${encodeURIComponent(channel.name)}`)}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        extraActions={
          <SoundManager
            channelId={channel.id}
            currentUserId={currentUser.id}
            orgId={currentUser.orgId}
            currentUserName={currentUser.name}
          />
        }
      />

      <div style={{ flex: 1, overflow: 'hidden', display: 'flex' }}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {activeTab === 'messages' && (
            <>
              <MessageList
                messages={topLevelMessages}
                users={usersMap}
                currentUserId={currentUser.id}
                channelId={channel.id}
                streamingMessageId={streamingId}
                streamingContent={streamingContent}
                onReact={handleReact}
                onReply={(msg) => setThreadMessage(msg)}
                onEdit={handleEdit}
                onDelete={handleDelete}
                onCreateTask={handleCreateTask}
                onPinToggle={handlePinToggle}
                onLoadMore={handleLoadMore}
                hasMore={hasMore}
              />
              <RichComposer
                onSend={handleSend}
                placeholder={`Message #${channel.name}`}
                orgUsers={Object.values(usersMap)}
                channelId={channel.id}
                typingUsers={typingUsers}
              />
            </>
          )}

          {activeTab === 'files' && (
            <FilesTab channelId={channel.id} />
          )}

          {activeTab === 'pins' && (
            <PinsTab channelId={channel.id} currentUserId={currentUser.id} />
          )}
        </div>

        {/* Thread panel */}
        {threadMessage && (
          <ThreadPanel
            message={threadMessage}
            users={usersMap}
            channelId={channel.id}
            currentUser={currentUser}
            onClose={() => setThreadMessage(null)}
            onReact={handleReact}
          />
        )}
      </div>

      {/* Channel settings panel */}
      {showSettings && (
        <ChannelSettingsPanel
          initialTab={settingsTab}
          channel={channel}
          currentUser={currentUser}
          onClose={() => setShowSettings(false)}
          onUpdated={(updated) => setChannel(updated)}
        />
      )}

      {/* Create Task modal */}
      {showCreateTask && (
        <CreateTaskModal
          content={taskMessageContent}
          messageId={taskMessageId}
          channelId={channel.id}
          linkedProjects={linkedProjects}
          currentUser={currentUser}
          onClose={() => setShowCreateTask(false)}
        />
      )}
    </div>
  );
}

/* ─── Reactions ───────────────────────────────────────────────────────── */

type ReactionEvent = { messageId: string; emoji: string; userId: string; action: 'add' | 'remove' };

/** One reaction event applied to one message: the main list and a thread both use it. */
function applyReaction(m: MessageWithReactions, { messageId, emoji, userId, action }: ReactionEvent): MessageWithReactions {
  if (m.id !== messageId) return m;
  const existing = m.reactions ?? [];
  const idx = existing.findIndex((r) => r.emoji === emoji);
  if (action === 'add') {
    if (idx >= 0) {
      if (existing[idx].userIds.includes(userId)) return m;
      const updated = [...existing];
      updated[idx] = { ...updated[idx], count: updated[idx].count + 1, userIds: [...updated[idx].userIds, userId] };
      return { ...m, reactions: updated };
    }
    return { ...m, reactions: [...existing, { emoji, count: 1, userIds: [userId] }] };
  }
  if (idx < 0) return m;
  const updated = [...existing];
  const r = updated[idx];
  if (r.count <= 1) updated.splice(idx, 1);
  else updated[idx] = { ...r, count: r.count - 1, userIds: r.userIds.filter((id) => id !== userId) };
  return { ...m, reactions: updated };
}

/* ─── Thread Panel ────────────────────────────────────────────────────── */

function ThreadPanel({ message, users, channelId, currentUser, onClose, onReact }: {
  message: MessageWithReactions; users: Record<string, User>; channelId: string; currentUser: User; onClose: () => void;
  onReact: (messageId: string, emoji: string) => void;
}) {
  const [replies, setReplies] = useState<MessageWithReactions[]>([]);
  const [parent, setParent] = useState<MessageWithReactions>(message);
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => setParent(message), [message]);

  useEffect(() => {
    apiFetch(`/api/messaging/messages/${message.id}/thread`)
      .then((r) => r.json())
      .then((data: MessageWithReactions[]) => setReplies(data.map((m) => ({ ...m, reactions: m.reactions ?? [] }))));
  }, [message.id]);

  useEffect(() => {
    const pusher = getPusherClient();
    const ch = channelChannel(currentUser.orgId, channelId);
    const sub = pusher.subscribe(ch);
    sub.bind('message.new', (data: { message: MessageWithReactions }) => {
      if (data.message.parentMessageId === message.id) {
        setReplies((prev) => [...prev, { ...data.message, reactions: data.message.reactions ?? [] }]);
      }
    });
    const onReaction = (evt: ReactionEvent) => {
      setReplies((prev) => prev.map((m) => applyReaction(m, evt)));
      setParent((p) => applyReaction(p, evt));
    };
    sub.bind('message.reaction', onReaction);
    return () => { sub.unbind('message.reaction', onReaction); };
  }, [channelId, message.id, currentUser.orgId]);

  async function handleSend(content: string, _parentMessageId?: string, attachments?: AttachmentMeta[]) {
    await apiFetch(`/api/messaging/channels/${channelId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, parentMessageId: message.id, attachments }),
    });
  }

  return (
    <div ref={panelRef} style={{ width: 380, borderLeft: '1px solid var(--border)', display: 'flex', flexDirection: 'column', background: 'var(--bg-elevated)' }}>
      <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border)]">
        <span className="font-semibold text-sm">Thread</span>
        <button onClick={onClose} className="text-[var(--text-muted)] hover:text-[var(--text-primary)] text-xs">✕</button>
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        <MessageList
          messages={[parent, ...replies]}
          users={users}
          currentUserId={currentUser.id}
          channelId={channelId}
          onReact={onReact}
          // Already in the thread: replying means typing in its composer.
          onReply={() => panelRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus()}
        />
      </div>
      <RichComposer onSend={handleSend} placeholder="Reply in thread..." orgUsers={Object.values(users)} parentMessageId={message.id} />
    </div>
  );
}

/* ─── Create Task Modal ────────────────────────────────────────────────── */

function CreateTaskModal({ content, messageId, linkedProjects, currentUser, onClose }: {
  content: string; messageId: string; channelId: string; linkedProjects: { projectId: string }[]; currentUser: User; onClose: () => void;
}) {
  const [title, setTitle] = useState(content.slice(0, 120));
  const [projects, setProjects] = useState<{ id: string; name: string }[] | null>(null);
  const [selectedProject, setSelectedProject] = useState(linkedProjects[0]?.projectId ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ url: string } | null>(null);

  // The projects you can add tasks to, from Projects itself (same origin, your
  // own session). Projects linked to this channel come first. This used to open
  // /tasks/new in Projects, which only redirected home, so the task was lost.
  useEffect(() => {
    fetch(`${PM_URL}/api/pm/projects`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : { projects: [] }))
      .then((d: { projects?: { id: string; name: string }[] }) => {
        const all = d.projects ?? [];
        const linked = new Set(linkedProjects.map((l) => l.projectId));
        const sorted = [...all.filter((p) => linked.has(p.id)), ...all.filter((p) => !linked.has(p.id))];
        setProjects(sorted);
        setSelectedProject((cur) => cur || sorted[0]?.id || '');
      })
      .catch(() => setProjects([]));
  }, [linkedProjects]);

  async function handleCreate() {
    if (!title.trim() || !selectedProject) return;
    setSending(true);
    setError('');
    try {
      const res = await fetch(`${PM_URL}/api/pm/webhooks/messaging`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'create_task',
          payload: { projectId: selectedProject, title: title.trim(), description: content, creatorEmail: currentUser.email },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { taskId?: string; error?: string };
      if (!res.ok || !data.taskId) {
        setError(data.error ?? 'Projects did not accept the task. Check you can add tasks to that project.');
        return;
      }
      // Link it to the message and tell the channel.
      await apiFetch(`/api/messaging/messages/${messageId}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: data.taskId, taskTitle: title.trim() }),
      });
      setCreated({ url: `${PM_URL}/projects/${selectedProject}/tasks/${data.taskId}` });
    } catch {
      setError('Could not reach Projects. Try again in a moment.');
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center"
      style={{ background: 'rgba(0,0,0,0.4)' }}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        className="rounded-2xl shadow-2xl border flex flex-col"
        style={{ width: 440, background: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
      >
        <div className="px-6 py-4 border-b border-[var(--border)]">
          <h2 className="font-bold text-base text-[var(--text-primary)]">Create Task from Message</h2>
        </div>
        <div className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wide mb-1.5">Task Title</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] text-sm text-[var(--text-primary)] px-3 py-2 outline-none focus:border-[var(--accent)]"
            />
          </div>
          {created ? (
            <p className="text-sm text-[var(--text-primary)] bg-[var(--panel-hover)] rounded-lg px-3 py-2">
              Task created in Projects, and noted in this channel.{' '}
              <a href={created.url} className="text-[var(--accent)] hover:underline">Open the task</a>
            </p>
          ) : projects === null ? (
            <p className="text-sm text-[var(--text-muted)]">Loading your projects…</p>
          ) : projects.length > 0 ? (
            <div>
              <label htmlFor="task-project" className="block text-xs font-semibold text-[var(--text-muted)] uppercase tracking-wide mb-1.5">Project</label>
              <select
                id="task-project"
                value={selectedProject}
                onChange={(e) => setSelectedProject(e.target.value)}
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] text-sm text-[var(--text-primary)] px-3 py-2 outline-none"
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
          ) : (
            <p className="text-sm text-[var(--text-muted)] bg-[var(--panel-hover)] rounded-lg px-3 py-2">
              You are not on any project in Projects yet. <a href={`${PM_URL}/projects`} className="text-[var(--accent)] hover:underline">Open Projects</a> to start one.
            </p>
          )}
          {error && <p className="text-sm text-[var(--negative)]">{error}</p>}
        </div>
        <div className="px-6 py-4 border-t border-[var(--border)] flex justify-end gap-3">
          <button onClick={onClose} className="px-4 py-2 text-sm text-[var(--text-secondary)] hover:text-[var(--text-primary)]">
            {created ? 'Close' : 'Cancel'}
          </button>
          {!created && (
            <button
              onClick={handleCreate}
              disabled={!title.trim() || !selectedProject || sending}
              className="px-4 py-2 text-sm bg-[var(--accent)] text-white rounded-lg hover:bg-[var(--accent-hover)] disabled:opacity-50"
            >
              {sending ? 'Creating…' : 'Create Task'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
