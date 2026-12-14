import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { users, sessions, channelMembers, notifications, userPresence } from '@/lib/db/schema/messaging';
import { getCurrentUser } from '@/lib/auth/session';
import { and, eq } from 'drizzle-orm';
import { assignableRoles } from '@/lib/auth/admin-roles';

/** The target, but only inside the admin's own organization, and never staff unless you are staff. */
async function target(userId: string, orgId: string, actorRole: string) {
  const [u] = await db.select().from(users).where(and(eq(users.id, userId), eq(users.orgId, orgId)));
  if (!u) return null;
  if (u.role === 'PLATFORM_ADMIN' && actorRole !== 'PLATFORM_ADMIN') return null;
  return u;
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const currentUser = await getCurrentUser();
  if (!currentUser) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!['PLATFORM_ADMIN', 'ENTITY_ADMIN'].includes(currentUser.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { userId } = await params;
  const body = await req.json();
  const updates: Partial<{ role: string; status: string }> = {};
  if (body.role !== undefined) {
    if (!(assignableRoles(currentUser.role) as string[]).includes(body.role)) {
      return NextResponse.json({ error: 'You cannot give that role' }, { status: 403 });
    }
    updates.role = body.role;
  }
  if (body.status !== undefined && !['active', 'suspended'].includes(body.status)) {
    return NextResponse.json({ error: 'Unknown status' }, { status: 400 });
  }
  if (body.status !== undefined) updates.status = body.status;

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: 'Nothing to update' }, { status: 400 });
  }

  if (!(await target(userId, currentUser.orgId, currentUser.role))) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }

  const [updated] = await db
    .update(users)
    .set(updates)
    .where(eq(users.id, userId))
    .returning();

  if (!updated) return NextResponse.json({ error: 'User not found' }, { status: 404 });
  return NextResponse.json(updated);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  const currentUser = await getCurrentUser();
  if (!currentUser) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!['PLATFORM_ADMIN', 'ENTITY_ADMIN'].includes(currentUser.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const { userId } = await params;

  if (userId === currentUser.id) {
    return NextResponse.json({ error: 'Cannot delete your own account' }, { status: 400 });
  }

  if (!(await target(userId, currentUser.orgId, currentUser.role))) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }

  // Clean up related rows before deleting the user
  await db.delete(sessions).where(eq(sessions.userId, userId));
  await db.delete(channelMembers).where(eq(channelMembers.userId, userId));
  await db.delete(notifications).where(eq(notifications.userId, userId));
  await db.delete(userPresence).where(eq(userPresence.userId, userId));

  const [deleted] = await db.delete(users).where(eq(users.id, userId)).returning();
  if (!deleted) return NextResponse.json({ error: 'User not found' }, { status: 404 });

  return NextResponse.json({ ok: true });
}
