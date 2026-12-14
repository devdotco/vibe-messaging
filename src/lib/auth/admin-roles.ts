/** Roles a Chat user can hold, lowest first. */
export const CHAT_ROLES = ['TEAM_MEMBER', 'MANAGER', 'ENTITY_ADMIN', 'PLATFORM_ADMIN'] as const;
export type ChatRole = (typeof CHAT_ROLES)[number];

export const ROLE_LABELS: Record<ChatRole, string> = {
  TEAM_MEMBER: 'Member',
  MANAGER: 'Manager',
  ENTITY_ADMIN: 'Admin',
  PLATFORM_ADMIN: 'Platform admin',
};

export function isChatAdmin(role: string): boolean {
  return role === 'ENTITY_ADMIN' || role === 'PLATFORM_ADMIN';
}

/**
 * What an admin may hand out. Platform admin is staff-only: an organization's
 * own admin can never grant it, nor change or remove someone who holds it.
 */
export function assignableRoles(actorRole: string): ChatRole[] {
  return actorRole === 'PLATFORM_ADMIN' ? [...CHAT_ROLES] : CHAT_ROLES.filter((r) => r !== 'PLATFORM_ADMIN');
}
