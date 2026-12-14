import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { dmConversations, users } from '@/lib/db/schema/messaging';
import { requireUser } from '@/lib/auth/session';
import { eq, and, inArray } from 'drizzle-orm';
import { sql } from 'drizzle-orm';

export async function GET() {
  const user = await requireUser();

  const convos = await db
    .select()
    .from(dmConversations)
    .where(
      and(
        eq(dmConversations.orgId, user.orgId),
        sql`${user.id} = ANY(${dmConversations.participantIds})`,
      ),
    );

  return NextResponse.json(convos);
}

export async function POST(req: NextRequest) {
  const user = await requireUser();
  const { participantIds }: { participantIds: string[] } = await req.json();

  const allIds = [...new Set([user.id, ...(Array.isArray(participantIds) ? participantIds : [])])].sort();

  // Only people in the caller's own organization can be in a conversation.
  const known = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.orgId, user.orgId), inArray(users.id, allIds)));
  if (known.length !== allIds.length) {
    return NextResponse.json({ error: 'Unknown participant' }, { status: 400 });
  }
  // A real uuid[] literal. Interpolating the JS array directly expands it into a
  // parameter list, which made `participant_ids = (...)` fail and New DM 500.
  const idArray = sql`ARRAY[${sql.join(allIds.map((id) => sql`${id}`), sql`, `)}]::uuid[]`;

  const existing = await db
    .select()
    .from(dmConversations)
    .where(
      and(
        eq(dmConversations.orgId, user.orgId),
        sql`${dmConversations.participantIds} = ${idArray}`,
      ),
    )
    .limit(1);

  if (existing.length > 0) return NextResponse.json(existing[0]);

  const [convo] = await db
    .insert(dmConversations)
    .values({ orgId: user.orgId, participantIds: allIds })
    .returning();

  return NextResponse.json(convo, { status: 201 });
}
