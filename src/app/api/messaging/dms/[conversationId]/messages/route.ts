import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { dmConversations, dmMessages, dmMessageReactions, users } from '@/lib/db/schema/messaging';
import { requireUser } from '@/lib/auth/session';
import { pusherServer } from '@/lib/pusher/server';
import { parseMentions } from '@/lib/claude/mention-parser';
import { runClaudePipeline } from '@/lib/claude/pipeline';
import { sendMentionEmail, sendDmEmail } from '@/lib/email/notifications';
import { rateLimit } from '@/lib/rate-limit';
import { validate, z } from '@/lib/validate';
import { eq, and, isNull, asc, desc, sql, inArray } from 'drizzle-orm';
import { dmChannel } from '@/lib/pusher/channels';

const DmMessageSchema = z.object({
  content: z.string().min(1).max(40_000),
  parentMessageId: z.string().uuid().optional(),
});

export async function GET(_req: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const user = await requireUser();
  const { conversationId } = await params;

  const [convo] = await db.select().from(dmConversations)
    .where(and(eq(dmConversations.id, conversationId), sql`${user.id} = ANY(${dmConversations.participantIds})`));

  if (!convo) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  const msgs = await db.select().from(dmMessages)
    .where(and(eq(dmMessages.conversationId, conversationId), isNull(dmMessages.deletedAt)))
    .orderBy(asc(dmMessages.createdAt));

  // Same shape as channel messages: reactions grouped by emoji, with who reacted.
  const ids = msgs.map((m) => m.id);
  const rx = ids.length
    ? await db.select().from(dmMessageReactions).where(inArray(dmMessageReactions.messageId, ids))
    : [];
  const byMsg: Record<string, Record<string, string[]>> = {};
  for (const r of rx) ((byMsg[r.messageId] ??= {})[r.emoji] ??= []).push(r.userId);

  return NextResponse.json(msgs.map((m) => ({
    ...m,
    reactions: Object.entries(byMsg[m.id] ?? {}).map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds })),
  })));
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const user = await requireUser();
  const { conversationId } = await params;

  if (!rateLimit(`dm:${user.id}`, 30, 60_000)) {
    return NextResponse.json({ error: 'Too many messages. Slow down.' }, { status: 429 });
  }

  const parsed_body = validate(DmMessageSchema, await req.json());
  if (!parsed_body.success) return parsed_body.response;
  const body = parsed_body.data;

  const [convo] = await db.select().from(dmConversations)
    .where(and(eq(dmConversations.id, conversationId), sql`${user.id} = ANY(${dmConversations.participantIds})`));

  if (!convo) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  // Build userMap for @mention resolution
  const orgUsers = await db.select().from(users).where(eq(users.orgId, user.orgId));
  const userMap = Object.fromEntries(orgUsers.map((u) => [u.name.toLowerCase().replace(/\s+/g, ''), u.id]));

  const parsed = parseMentions(body.content, userMap);

  const [message] = await db.insert(dmMessages).values({
    conversationId,
    orgId: user.orgId,
    userId: user.id,
    content: body.content,
    parentMessageId: body.parentMessageId ?? null,
    hasClaudeMention: parsed.hasClaude,
  }).returning();

  await pusherServer.trigger(dmChannel(user.orgId, conversationId), 'dm.new', { message });

  const appUrl = process.env.NEXT_PUBLIC_APP_URL ?? 'https://app.erp.io/chat';
  const mentionedSet = new Set(parsed.mentionedUserIds);

  // Notify all other conversation participants (fire and forget)
  for (const participantId of (convo.participantIds ?? [])) {
    if (participantId === user.id) continue;
    const recipient = orgUsers.find((u) => u.id === participantId);
    if (!recipient?.email) continue;

    if (mentionedSet.has(participantId)) {
      // Already mentioned — use the richer mention email
      sendMentionEmail({
        channelId: conversationId,
        channelName: 'direct message',
        messageText: body.content,
        senderName: user.name,
        recipientEmail: recipient.email,
        recipientName: recipient.name,
        channelUrl: `${appUrl}/dms/${conversationId}`,
      }).catch(() => {});
    } else {
      // Regular DM notification
      sendDmEmail({
        conversationId,
        messageText: body.content,
        senderName: user.name,
        recipientEmail: recipient.email,
        recipientName: recipient.name,
        dmUrl: `${appUrl}/dms/${conversationId}`,
      }).catch(() => {});
    }
  }

  if (parsed.hasClaude) {
    // The conversation so far, so a follow-up question keeps its context.
    const earlier = await db.select().from(dmMessages)
      .where(and(eq(dmMessages.conversationId, conversationId), isNull(dmMessages.deletedAt)))
      .orderBy(desc(dmMessages.createdAt))
      .limit(13);
    const names = Object.fromEntries(orgUsers.map((u) => [u.id, u.name]));
    const recentMessages = earlier
      .filter((m) => m.id !== message.id && m.content !== '...')
      .reverse()
      .map((m) => ({
        role: (m.isAiResponse ? 'assistant' : 'user') as 'user' | 'assistant',
        content: m.content,
        userName: m.isAiResponse ? 'Claude' : (names[m.userId] ?? 'Someone'),
      }));
    // The conversation sent to Claude has to open with a person speaking.
    while (recentMessages[0]?.role === 'assistant') recentMessages.shift();
    runClaudePipeline({
      orgId: user.orgId,
      userId: user.id,
      userRole: user.role,
      userName: user.name,
      channelId: conversationId,
      channelName: 'direct message',
      dmConversationId: conversationId,
      parentMessageId: body.parentMessageId,
      triggeringMessage: body.content,
      recentMessages,
    }).catch((err) => console.error('Claude DM pipeline failed:', err));
  }

  return NextResponse.json(message, { status: 201 });
}
