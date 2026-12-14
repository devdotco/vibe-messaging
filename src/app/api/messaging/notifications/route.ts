import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { notifications, users, channels, messages } from '@/lib/db/schema/messaging';
import { requireUser } from '@/lib/auth/session';
import { eq, and, desc } from 'drizzle-orm';

/** A notification with who did it, where, and a preview of the message, so the list can say what happened. */
export async function GET() {
  const user = await requireUser();

  const rows = await db
    .select({
      id: notifications.id,
      type: notifications.type,
      channelId: notifications.channelId,
      messageId: notifications.messageId,
      isRead: notifications.isRead,
      createdAt: notifications.createdAt,
      actorName: users.name,
      channelName: channels.name,
      preview: messages.content,
    })
    .from(notifications)
    .leftJoin(users, eq(users.id, notifications.triggeredByUserId))
    .leftJoin(channels, eq(channels.id, notifications.channelId))
    .leftJoin(messages, eq(messages.id, notifications.messageId))
    .where(and(eq(notifications.userId, user.id), eq(notifications.orgId, user.orgId)))
    .orderBy(desc(notifications.createdAt))
    .limit(50);

  return NextResponse.json(rows.map((r) => ({ ...r, preview: r.preview ? r.preview.replace(/\s+/g, ' ').slice(0, 160) : null })));
}

/** Mark one notification read ({ id }) or, with no id, all of them. */
export async function PATCH(req: NextRequest) {
  const user = await requireUser();
  const body = await req.json().catch(() => ({}));
  const id = typeof body?.id === 'string' ? body.id : null;

  await db
    .update(notifications)
    .set({ isRead: true, readAt: new Date() })
    .where(and(
      eq(notifications.userId, user.id),
      eq(notifications.isRead, false),
      ...(id ? [eq(notifications.id, id)] : []),
    ));

  return NextResponse.json({ ok: true });
}
