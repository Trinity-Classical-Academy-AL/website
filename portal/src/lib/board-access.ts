/**
 * The Board role (docs/board-role-design.md): what someone whose only staff access is Board may do
 * in Admin. Pure, so the middleware, the pages and the tests share it.
 *
 * Default deny. Every route under portal/src/pages/admin has an entry here (a test fails when a new
 * one has none); a path that matches no entry is refused. Admins are never limited by this file.
 */
export type BoardVerdict = 'read' | 'action' | 'deny';
export type BoardRule = { verdict: BoardVerdict; actions?: readonly string[] };

/** The only POST actions Board has: notes (their own, see mayChangeNote) and Contacted. No email is sent by any of them. */
export const BOARD_ACTIONS = ['note', 'note-edit', 'note-delete', 'contacted-note', 'contacted'] as const;

const read: BoardRule = { verdict: 'read' };
const deny: BoardRule = { verdict: 'deny' };
const notes: BoardRule = { verdict: 'action', actions: BOARD_ACTIONS };

/** Keyed by route pattern, as the file sits under portal/src/pages (index dropped, [param] one segment). */
export const BOARD_ROUTES: Record<string, BoardRule> = {
	'/admin': deny,
	'/admin/families': notes,
	'/admin/families/[id]': notes,
	'/admin/families/merge': deny,
	'/admin/families/remove': deny,
	'/admin/prospects': read,
	'/admin/prospects/[id]': read,
	'/admin/applications': read,
	'/admin/applications-export': deny,
	'/admin/inquiries': read,
	'/admin/inquiries-export': deny,
	'/admin/board': read,
	'/admin/board/outbox': read,
	'/admin/board/members': deny,
	'/admin/people': deny,
	'/admin/people/merge': deny,
	'/admin/staff': deny,
	'/admin/hiring': deny,
	'/admin/hiring-file': deny,
	'/admin/announcements': deny,
	'/admin/announcements/[id]': deny,
	'/admin/announcements/[id]/flyer': deny,
	'/admin/announcements/preview': deny,
	'/admin/website': deny,
	'/admin/website/flyer': deny,
	'/admin/calendar': deny,
	'/admin/calendar/[key]': deny,
	'/admin/calendar/rsvps': deny,
	'/admin/events': deny,
	'/admin/event-guests-export': deny,
	'/admin/tours': deny,
	'/admin/tours-export': deny,
	'/admin/classes': deny,
	'/admin/classreach': deny,
	'/admin/documents': deny,
	'/admin/forms': deny,
	'/admin/forms/[id]': deny,
	'/admin/groups': deny,
	'/admin/reenrollment': deny,
	'/admin/api/places': deny,
};

/** Board without Admin. Admin (and super admin, which rides on it) is never limited by Board. */
export const boardOnly = (roles: readonly string[]): boolean => roles.includes('board') && !roles.includes('admin');

/** The rule for a path: an exact route first, else one whose [param] segments match. Null when nothing matches. */
export function boardRule(pathInput: string): BoardRule | null {
	const path = pathInput.replace(/\/+$/, '') || '/';
	if (Object.hasOwn(BOARD_ROUTES, path)) return BOARD_ROUTES[path];
	const parts = path.split('/');
	for (const [route, rule] of Object.entries(BOARD_ROUTES)) {
		const pattern = route.split('/');
		if (pattern.length === parts.length && pattern.every((segment, index) => /^\[[^\]]+\]$/.test(segment) ? parts[index] !== '' : segment === parts[index])) return rule;
	}
	return null;
}

/**
 * May a board-only person make this request? GET/HEAD on read and action routes; never a CSV
 * export (?export, any method); POST only on action routes, with an action on that route's list. Everything else: no.
 */
export function boardAllows(input: { path: string; method: string; action?: string; search?: URLSearchParams }): boolean {
	const rule = boardRule(input.path);
	if (!rule || rule.verdict === 'deny') return false;
	// No CSV export, whatever the method (a page may honour ?export=1 after handling a post).
	if (input.search?.has('export')) return false;
	const method = input.method.toUpperCase();
	if (method === 'GET' || method === 'HEAD') return true;
	if (method !== 'POST' || rule.verdict !== 'action') return false;
	return !!input.action && (rule.actions ?? []).includes(input.action);
}

/** A page's POST handlers, cut down to Board's for a board-only person (the middleware already refused the rest). */
export function boardActions<T extends Record<string, unknown>>(roles: readonly string[], handlers: T): T {
	if (!boardOnly(roles)) return handlers;
	return Object.fromEntries(Object.entries(handlers).filter(([action]) => (BOARD_ACTIONS as readonly string[]).includes(action))) as T;
}
