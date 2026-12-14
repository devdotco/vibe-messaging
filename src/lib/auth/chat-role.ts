/**
 * Chat's role for someone arriving from the shell. Workspace and super admins
 * administer Chat (ENTITY_ADMIN), everyone else is a TEAM_MEMBER. Without this
 * the workspace owner arrived as a TEAM_MEMBER and never saw Chat's admin pages.
 * PLATFORM_ADMIN is granted here by hand to staff and never taken away by a
 * sign-in; a token with no role claim leaves the stored role alone.
 */
export function chatRoleFor(shellRole: string | undefined, current: string | undefined): string {
  if (current === 'PLATFORM_ADMIN') return current;
  if (!shellRole) return current ?? 'TEAM_MEMBER';
  if (shellRole === 'SUPER_ADMIN' || shellRole === 'WORKSPACE_ADMIN') return 'ENTITY_ADMIN';
  // MANAGER is a Chat-only grade an admin sets here; a member sign-in keeps it.
  return current === 'MANAGER' ? current : 'TEAM_MEMBER';
}
