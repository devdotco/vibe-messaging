import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { users, channels, channelMembers } from '@/lib/db/schema/messaging';
import { getCurrentUser } from '@/lib/auth/session';
import { eq, desc, and } from 'drizzle-orm';
import { assignableRoles } from '@/lib/auth/admin-roles';
import { buildMagicToken } from '@/app/api/auth/magic/route';
import sgMail from '@sendgrid/mail';

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!['PLATFORM_ADMIN', 'ENTITY_ADMIN'].includes(user.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const allUsers = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      status: users.status,
      orgId: users.orgId,
      createdAt: users.createdAt,
    })
    .from(users)
    // Your own organization only. This listed every user of every organization.
    .where(eq(users.orgId, user.orgId))
    .orderBy(desc(users.createdAt));

  return NextResponse.json(allUsers);
}

export async function POST(req: NextRequest) {
  const currentUser = await getCurrentUser();
  if (!currentUser) return NextResponse.json({ error: 'Unauthenticated' }, { status: 401 });
  if (!['PLATFORM_ADMIN', 'ENTITY_ADMIN'].includes(currentUser.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const body = await req.json();
  const { name, role } = body as { name: string; email: string; role: string };
  const email = String(body.email ?? '').trim().toLowerCase();

  if (!name || !email || !role) {
    return NextResponse.json({ error: 'name, email and role are required' }, { status: 400 });
  }

  if (!(assignableRoles(currentUser.role) as string[]).includes(role)) {
    return NextResponse.json({ error: 'You cannot give that role' }, { status: 403 });
  }
  // Always into the inviter's own organization; the body no longer chooses one.
  const resolvedOrgId = currentUser.orgId;
  const [already] = await db.select({ id: users.id }).from(users)
    .where(and(eq(users.orgId, resolvedOrgId), eq(users.email, email)));
  if (already) return NextResponse.json({ error: 'That person is already here' }, { status: 409 });

  const [newUser] = await db
    .insert(users)
    .values({ name, email, role, orgId: resolvedOrgId, status: 'active' })
    .returning();

  // Auto-join all default channels for this org
  const defaultChannels = await db
    .select()
    .from(channels)
    .where(and(eq(channels.orgId, resolvedOrgId), eq(channels.isDefault, true)));

  for (const ch of defaultChannels) {
    await db.insert(channelMembers).values({
      channelId: ch.id,
      userId: newUser.id,
      orgId: resolvedOrgId,
      role: 'member',
    }).onConflictDoNothing();
  }

  // Send invite email
  try {
    const apiKey = process.env.SENDGRID_API_KEY;
    if (apiKey) {
      sgMail.setApiKey(apiKey);
      // A signed sign-in link for this address, good for 7 days. The old link
      // carried an unset "secret" to a route that never read it, so it never worked.
      const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? 'https://app.erp.io/chat').replace(/\/$/, '');
      const magicLink = `${appUrl}/api/auth/magic/verify?token=${encodeURIComponent(buildMagicToken(email, '/', 7 * 24 * 60 * 60 * 1000))}`;
      await sgMail.send({
        from: { email: 'noreply@vb.co', name: 'erp.io' },
        to: email,
        subject: `You've been invited to erp.io Messaging`,
        html: `<p>Hi ${name},</p><p>You've been invited to join erp.io Messaging.</p><p><a href="${magicLink}" style="background:#2563eb;color:white;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block">Accept Invite &amp; Sign In</a></p><p>Or copy this link: ${magicLink}</p>`,
      });
    }
  } catch (err) {
    console.error('Failed to send invite email:', err);
    // Non-fatal — user was still created
  }

  return NextResponse.json(newUser, { status: 201 });
}
