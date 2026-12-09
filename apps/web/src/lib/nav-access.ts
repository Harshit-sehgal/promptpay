/** A workspace nav entry. `roles`, when set, limits who may open it (and the
    pages beneath it); without it every role the layout admits may. */
export type RoleNavItem = { label: string; href: string; section?: string; roles?: string[] };

export function canOpen(item: RoleNavItem, role: string | null | undefined): boolean {
  return !item.roles || (!!role && item.roles.includes(role));
}

/** Whether `role` may open `pathname`, judged by its deepest matching entry. */
export function canOpenPath(
  pathname: string,
  navItems: RoleNavItem[],
  role: string | null | undefined,
): boolean {
  let match: RoleNavItem | undefined;
  for (const item of navItems) {
    const covers = pathname === item.href || pathname.startsWith(`${item.href}/`);
    if (covers && (!match || item.href.length > match.href.length)) match = item;
  }
  return !match || canOpen(match, role);
}
