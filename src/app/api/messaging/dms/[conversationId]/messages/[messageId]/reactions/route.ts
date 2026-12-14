import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { dmConversations, dmMessages, dmMessageReactions } from '@/lib/db/schema/messaging';
import { requireUser } from '@/lib/auth/session';
import { pusherServer } from '@/lib/pusher/server';
import { dmChannel } from '@/lib/pusher/channels';
import { and, eq, sql } from 'drizzle-orm';

/**
 * Reactions on a direct message. POST { emoji } adds yours; DELETE ?emoji= removes it.
 * Only someone in the conversation can react, and only to a message in it.
 */
async function load(conversationId: string, messageId: string, userId: string) {
  const [row] = await db
    .select({ id: dmMessages.id, orgId: dmMessages.orgId })
    .from(dmMessages)
    .innerJoin(dmConversations, eq(dmConversations.id, dmMessages.conversationId))
    .where(and(
      eq(dmMessages.id, messageId),
      eq(dmMessages.conversationId, conversationId),
      sql`${userId} = ANY(${dmConversations.participantIds})`,
    ));
  return row ?? null;
}

async function broadcast(orgId: string, conversationId: string, messageId: string) {
  const rows = await db.select().from(dmMessageReactions).where(eq(dmMessageReactions.messageId, messageId));
  const by: Record<string, string[]> = {};
  for (const r of rows) (by[r.emoji] ??= []).push(r.userId);
  const reactions = Object.entries(by).map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds }));
  await pusherServer.trigger(dmChannel(orgId, conversationId), 'dm.reactions', { messageId, reactions });
  return reactions;
}

export async function POST(req: NextRequest, { params }: { params: Promise<{ conversationId: string; messageId: string }> }) {
  const user = await requireUser();
  const { conversationId, messageId } = await params;
  const { emoji } = await req.json().catch(() => ({}));
  if (typeof emoji !== 'string' || !emoji || emoji.length > 16) {
    return NextResponse.json({ error: 'emoji required' }, { status: 400 });
  }
  const msg = await load(conversationId, messageId, user.id);
  if (!msg) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await db.insert(dmMessageReactions)
    .values({ messageId, orgId: msg.orgId, userId: user.id, emoji })
    .onConflictDoNothing();
  return NextResponse.json({ reactions: await broadcast(msg.orgId, conversationId, messageId) });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ conversationId: string; messageId: string }> }) {
  const user = await requireUser();
  const { conversationId, messageId } = await params;
  const emoji = req.nextUrl.searchParams.get('emoji') ?? '';
  const msg = await load(conversationId, messageId, user.id);
  if (!msg) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await db.delete(dmMessageReactions).where(and(
    eq(dmMessageReactions.messageId, messageId),
    eq(dmMessageReactions.userId, user.id),
    eq(dmMessageReactions.emoji, emoji),
  ));
  return NextResponse.json({ reactions: await broadcast(msg.orgId, conversationId, messageId) });
}
