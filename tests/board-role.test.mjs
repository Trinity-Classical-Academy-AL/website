import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';

// The Board role (docs/board-role-design.md): a narrow slice of Admin for board members.
// Default deny: every /admin route needs an explicit verdict, and only the notes and Contacted
// actions get through for someone whose only access is Board.

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const dbtest = (name, fn) => test(name, { skip: !process.env.DATABASE_URL }, fn);
after(async () => { if (process.env.DATABASE_URL) { const { db } = await import('@tca/school'); await db().end({ timeout: 1 }); } });

const access = () => import('../portal/src/lib/board-access.ts');
const BOARD = ['prospect', 'board'];

/** Every route file under portal/src/pages/admin, as its URL pattern (/admin/families/[id]). */
function adminRoutes() {
	const pages = join(root, 'portal/src/pages');
	const out = [];
	const walk = (dir) => {
		for (const name of readdirSync(dir)) {
			const path = join(dir, name);
			if (statSync(path).isDirectory()) walk(path);
			else if (/\.(astro|ts)$/.test(name)) out.push(`/${relative(pages, path)}`.replace(/\.(astro|ts)$/, '').replace(/\/index$/, ''));
		}
	};
	walk(join(pages, 'admin'));
	return out.sort();
}

test('every admin route has an explicit Board verdict (a new route without one fails here)', async () => {
	const { BOARD_ROUTES } = await access();
	const routes = adminRoutes();
	assert.ok(routes.length > 30, 'found the admin routes');
	const missing = routes.filter((route) => !Object.hasOwn(BOARD_ROUTES, route));
	assert.deepEqual(missing, [], `routes with no Board verdict: ${missing.join(', ')}`);
	const stale = Object.keys(BOARD_ROUTES).filter((route) => !routes.includes(route));
	assert.deepEqual(stale, [], `verdicts for routes that no longer exist: ${stale.join(', ')}`);
	for (const [route, rule] of Object.entries(BOARD_ROUTES)) {
		assert.ok(['read', 'action', 'deny'].includes(rule.verdict), route);
		if (rule.verdict !== 'action') assert.equal(rule.actions, undefined, `${route}: only action routes list actions`);
	}
});

test('Board may open Families, a family, Applications, Inquiries, the schedule and the email preview; nothing else in Admin', async () => {
	const { boardAllows } = await access();
	const get = (path, search = '') => boardAllows({ path, method: 'GET', search: new URLSearchParams(search) });
	for (const path of ['/admin/families', `/admin/families/${randomUUID()}`, '/admin/applications', '/admin/inquiries', '/admin/board', '/admin/board/outbox', '/admin/prospects', `/admin/prospects/${randomUUID()}`]) {
		assert.equal(get(path), true, `${path} should open`);
	}
	for (const path of ['/admin', '/admin/people', '/admin/people/merge', '/admin/staff', '/admin/hiring', '/admin/hiring-file', '/admin/announcements', `/admin/announcements/${randomUUID()}`,
		`/admin/announcements/${randomUUID()}/flyer`, '/admin/announcements/preview', '/admin/website', '/admin/website/flyer', '/admin/calendar', '/admin/calendar/abc', '/admin/calendar/rsvps',
		'/admin/classes', '/admin/classreach', '/admin/documents', '/admin/forms', `/admin/forms/${randomUUID()}`, '/admin/groups', '/admin/reenrollment', '/admin/events', '/admin/tours',
		'/admin/board/members', '/admin/families/merge', '/admin/families/remove', '/admin/api/places', '/admin/applications-export', '/admin/inquiries-export', '/admin/tours-export',
		'/admin/event-guests-export', '/admin/nope', '/admin/families/x/y', '/adminx', '/admin/board/members/x']) {
		assert.equal(get(path), false, `${path} should be refused`);
	}
	// The families CSV export is a GET on an allowed page: refused.
	assert.equal(get('/admin/families', 'export=1&tab=all'), false);
	assert.equal(get('/admin/families', 'tab=prospects&family=abc'), true);
	// Trailing slash is the same page.
	assert.equal(get('/admin/families/'), true);
	assert.equal(get('/admin/people/'), false);
});

test('Board posts only notes and Contacted on Families and a family; every other action and page is refused', async () => {
	const { boardAllows, BOARD_ACTIONS } = await access();
	const post = (path, action) => boardAllows({ path, method: 'POST', action, search: new URLSearchParams() });
	assert.deepEqual([...BOARD_ACTIONS].sort(), ['contacted', 'contacted-note', 'note', 'note-delete', 'note-edit']);
	for (const path of ['/admin/families', `/admin/families/${randomUUID()}`]) {
		for (const action of BOARD_ACTIONS) assert.equal(post(path, action), true, `${path} ${action}`);
		for (const action of ['mark-enrolled', 'child', 'remove-child', 'student', 'remove-student', 'guardian', 'family-name', 'join-answer', 'app-status', 'resend-classreach', 'to-hiring',
			'tour-start', 'tour-reply', 'tour-decline', 'tour-cancel', 'emailed', 'email-account', '', 'constructor', '__proto__', 'toString']) {
			assert.equal(post(path, action), false, `${path} ${action || '(none)'} should be refused`);
		}
	}
	for (const [path, action] of [['/admin/board', 'order'], ['/admin/board', 'override'], ['/admin/board/outbox', 'summary'], ['/admin/board/members', 'add'], ['/admin/board/members', 'switch'],
		['/admin/board/members', 'remove'], ['/admin/applications', 'status'], ['/admin/applications', 'notes'], ['/admin/inquiries', 'autoreply'], ['/admin/inquiries', 'note'],
		['/admin/people', 'toggle'], ['/admin/people', 'add'], ['/admin/families/merge', 'merge'], ['/admin/families/remove', 'remove'], ['/admin/announcements/preview', 'note'], ['/admin/calendar', 'note']]) {
		assert.equal(post(path, action), false, `${path} ${action} should be refused`);
	}
	// Review fix: the CSV export is refused for every method (a POST with an allowed action used to fall through to it).
	assert.equal(boardAllows({ path: '/admin/families', method: 'POST', action: 'note', search: new URLSearchParams('export=1&tab=all') }), false);
	assert.equal(boardAllows({ path: '/admin/families', method: 'HEAD', search: new URLSearchParams('export=1') }), false);
	assert.match(read('portal/src/pages/admin/families.astro'), /if \(Astro\.url\.searchParams\.get\('export'\) === '1' && Astro\.request\.method === 'GET' && !limited\) return page\.exportResponse\(\);/);
	// Other methods are refused outright.
	assert.equal(boardAllows({ path: '/admin/families', method: 'PUT', action: 'note', search: new URLSearchParams() }), false);
	assert.equal(boardAllows({ path: '/admin/families', method: 'DELETE', action: 'note', search: new URLSearchParams() }), false);
});

test('boardOnly: Board without Admin; Admin (or super admin) is never limited; Board on a teacher adds, never unlocks Admin', async () => {
	const { boardOnly } = await access();
	assert.equal(boardOnly(['prospect', 'board']), true);
	assert.equal(boardOnly(['guardian', 'staff', 'board']), true);
	assert.equal(boardOnly(['prospect', 'admin', 'board']), false);
	assert.equal(boardOnly(['prospect', 'admin', 'super_admin']), false);
	assert.equal(boardOnly(['prospect', 'staff']), false);
	assert.equal(boardOnly([]), false);
});

test('boardActions keeps only the notes and Contacted handlers for a board-only person', async () => {
	const { boardActions } = await access();
	const handlers = { note: 1, 'note-edit': 2, 'note-delete': 3, 'contacted-note': 4, contacted: 5, 'mark-enrolled': 6, 'family-name': 7, 'tour-start': 8 };
	assert.deepEqual(Object.keys(boardActions(BOARD, handlers)).sort(), ['contacted', 'contacted-note', 'note', 'note-delete', 'note-edit']);
	assert.deepEqual(Object.keys(boardActions(['prospect', 'admin', 'board'], handlers)).sort(), Object.keys(handlers).sort());
});

test('the middleware sends every board-only /admin request through boardAllows and answers a 403, not a redirect', () => {
	const middleware = read('portal/src/middleware.ts');
		assert.match(middleware, /boardAllows\(\{ path, method: context\.request\.method, action, search: context\.url\.searchParams \}\)/);
	assert.match(middleware, /status: 403/);
	// The action is read from a copy of the body, so the page still gets the original.
	assert.match(middleware, /await postedAction\(context\.request\)/);
	assert.match(middleware, /request\.clone\(\)\.formData\(\)/);
	// The board check comes before the Admin redirect, and Admin keeps its own rules.
	assert.ok(middleware.indexOf('boardAllows(') < middleware.indexOf("if (path.startsWith('/admin') && !adminSession && !(boardSession && adminPath)) return context.redirect('/no-access')"));
	// Review fix: the Admin gate's board exception covers /admin and /admin/… only, not /adminX.
	assert.match(middleware, /const adminPath = path === '\/admin' \|\| path\.startsWith\('\/admin\/'\);/);
	// boardSession is boardOnly: a Board+Admin person is never in the Board branch.
	assert.match(middleware, /const boardSession = boardOnly\(context\.locals\.roles\);/);
	// The 403 page: no-access sets the status when it is shown for a refused page.
	assert.match(read('portal/src/pages/no-access.astro'), /Astro\.response\.status = 403/);
});

test('the pages board can open keep only the allowed handlers, and the schedule and members pages check roles themselves', () => {
	assert.match(read('portal/src/lib/pages/families.ts'), /runActions\(Astro, boardActions\(Astro\.locals\.roles \?\? \[\], \{/);
	assert.match(read('portal/src/lib/pages/family.ts'), /runActions\(Astro, boardActions\(Astro\.locals\.roles \?\? \[\], \{/);
	const board = read('portal/src/pages/admin/board.astro');
	assert.match(board, /const canEdit = roles\.includes\('admin'\)/);
	assert.match(board, /if \(!canEdit\) return \{ error: /);
	const members = read('portal/src/pages/admin/board/members.astro');
	for (const call of ['addBoardMember', 'switchBoardMemberToBoard', 'removeBoardMember']) assert.match(members, new RegExp(`${call}\\(\\{.*superAdmin \\}\\)`), `${call} gets superAdmin`);
	assert.match(members, /Add as board member/);
	assert.match(members, /Switch to Board/);
	assert.match(members, /This removes their Admin access/);
	// Super admins: no Switch button, a note instead (the server refuses too).
	assert.match(members, /member\.admin && !member\.superAdmin && member\.email !== me/);
	assert.match(members, /Super admins keep their access/);
	assert.doesNotMatch(members, /\(and Super admin\)/);
	assert.doesNotMatch(members, /Make admin|Remove admin|name="admin"/);
});

test('PERSON_ROLES has Board, and only People (super admin) and Board members (super admin) grant it', async () => {
	const { PERSON_ROLES } = await import('../packages/school/src/access.ts');
	const board = PERSON_ROLES.find((role) => role.value === 'board');
	assert.ok(board);
	assert.equal(board.label, 'Board');
	// Nothing else in the portal calls grantAccess or setPersonAccess with a role from the request.
	const middleware = read('portal/src/middleware.ts');
	assert.match(middleware, /\['\/admin\/people', '\/admin\/staff', '\/admin\/hiring'\]/);
	assert.match(read('portal/src/pages/admin/people.astro'), /grantAccess\(/);
});

test('nav: board-only sees one Board section (Families, Applications, Board); board + admin keeps all of Admin', async () => {
	const { navSections } = await import('../portal/src/lib/nav.ts');
	const sections = navSections({ roles: BOARD });
	const admin = sections.find((section) => section.key === 'admin');
	assert.ok(admin);
	assert.equal(admin.label, 'Board');
	assert.deepEqual(admin.items.map((item) => item.href), ['/admin/families', '/admin/applications', '/admin/board']);
	const hrefs = sections.flatMap((section) => section.items.map((item) => item.href));
	for (const href of ['/admin', '/admin/people', '/admin/hiring', '/admin/announcements', '/admin/website', '/admin/classes', '/admin/calendar', '/admin/documents', '/admin/forms', '/admin/classreach', '/admin/reenrollment', '/staff', '/finance']) {
		assert.ok(!hrefs.includes(href), `${href} hidden`);
	}
	const both = navSections({ roles: ['prospect', 'admin', 'super_admin', 'board'] }).find((section) => section.key === 'admin');
	assert.equal(both.label, 'Admin');
	assert.ok(both.items.some((item) => item.href === '/admin/people'));
	// Board on a teacher: Teacher section plus the Board section, still no Admin.
	const teacher = navSections({ roles: ['prospect', 'staff', 'board'] });
	assert.deepEqual(teacher.map((section) => section.label), ['Family', 'Teacher', 'Board']);
	// Board alone has no school inbox.
	const { inboxes } = await import('../portal/src/lib/nav.ts');
	assert.equal(inboxes({ roles: BOARD }).school, false);
});

test('board-only people land on Families', async () => {
	const { roleHome } = await import('../portal/src/lib/security.ts');
	assert.equal(roleHome(BOARD), '/admin/families');
	assert.equal(roleHome(['prospect', 'admin', 'board']), '/admin');
	assert.equal(roleHome(['prospect', 'staff', 'board']), '/admin/families');
});

test('the dev roles menu has a fake board account (example.com), seeded only by the local dev seed', async () => {
	const { DEV_ACCOUNTS } = await import('../packages/school/src/dev/accounts.ts');
	assert.ok(DEV_ACCOUNTS.board);
	assert.match(DEV_ACCOUNTS.board.email, /@example\.com$/);
	assert.deepEqual(DEV_ACCOUNTS.board.roles, ['board']);
	assert.match(read('scripts/dev/seed-rich.mjs'), /'board'/);
	// Production code never imports the dev accounts except the dev-only login.
	assert.doesNotMatch(read('portal/src/middleware.ts'), /dev\/accounts/);
});

test('notes: a board member edits and deletes only their own (mayChangeNote)', async () => {
	const { mayChangeNote } = await import('../packages/school/src/note-access.ts');
	const me = { email: 'Board1@Example.com', roles: BOARD };
	assert.equal(mayChangeNote('board1@example.com', me), true);
	assert.equal(mayChangeNote('someone@example.com', me), false);
	assert.equal(mayChangeNote('', { email: '', roles: BOARD }), false);
});

// ---- Database: Board members page actions and the invite ----

dbtest('Board members: add grants Board (not Admin), logs one invite with Board wording; switch, remove and the guards', async (t) => {
	if (!['localhost', '127.0.0.1', '::1'].includes(new URL(process.env.DATABASE_URL).hostname)) return t.skip('not a loopback database');
	const saved = { ...process.env };
	Object.assign(process.env, { DEV_LOCAL: '1', INQUIRY_AUTOREPLY: 'off' });
	delete process.env.RESEND_API_KEY;
	const realFetch = globalThis.fetch;
	globalThis.fetch = async (url) => { throw new Error(`no network in this test: ${url}`); };
	const school = await import('@tca/school');
	const { db, dbReady, addBoardMember, switchBoardMemberToBoard, removeBoardMember, listBoardMembers, sessionAccess, setPersonAccess, grantAccess, saveRotationOrder, currentOnCall, deliverOutbox } = school;
	await dbReady();
	const sql = db();
	const stamp = randomUUID().slice(0, 8);
	const fresh = `board-role-new-${stamp}@example.com`, adminMember = `board-role-admin-${stamp}@example.com`, superMe = `board-role-super-${stamp}@example.com`, superMember = `board-role-keep-${stamp}@example.com`;
	let savedRotation;
	const emailsBefore = (await sql`select count(*)::int as n from email_log`)[0].n;
	try {
		// Not a super admin: refused, nothing written.
		const refused = await addBoardMember({ name: 'Nope', email: fresh, by: 'admin@example.com', superAdmin: false });
		assert.equal(refused.ok, false);
		assert.equal((await sql`select count(*)::int as n from board_members where email = ${fresh}`)[0].n, 0);

		const added = await addBoardMember({ name: 'Quinn Fresh', email: fresh, by: superMe, superAdmin: true });
		assert.ok(added.ok);
		const [row] = await sql`select roles from family_emails where email = ${fresh}`;
		assert.deepEqual(row.roles, ['board'], 'Board only: never Admin');
		const member = (await listBoardMembers()).find((item) => item.email === fresh);
		assert.deepEqual([member.board, member.admin], [true, false]);
		// The invite: one outbox row, logged (local mode), Board wording, nothing sent.
		const invites = await sql`select subject, body_text, status from board_outbox where dedupe_key = ${`board-invite:${fresh}`}`;
		assert.equal(invites.length, 1);
		assert.equal(invites[0].status, 'logged');
		assert.equal(invites[0].subject, 'You’re on the TCA portal as a board member');
		assert.match(invites[0].body_text, /Board access/);
		assert.doesNotMatch(invites[0].body_text, /Admin access/);
		// Their session: Board, so the middleware limits them.
		const familyId = String((await sql`select family_id from family_emails where email = ${fresh}`)[0].family_id);
		assert.ok((await sessionAccess(familyId, fresh)).person.includes('board'));
		// Adding again sends no second invite.
		assert.ok((await addBoardMember({ name: 'Quinn Fresh', email: fresh, by: superMe, superAdmin: true })).ok);
		assert.equal((await sql`select count(*)::int as n from board_outbox where dedupe_key = ${`board-invite:${fresh}`}`)[0].n, 1);

		// An admin on the board (the earlier flow): Switch to Board replaces Admin with Board.
		await grantAccess({ email: adminMember, roles: ['admin', 'staff'], by: 'test', notify: false });
		const adminId = randomUUID();
		await sql`insert into board_members (id, email, name) values (${adminId}, ${adminMember}, 'Drew Admin')`;
		const notSuper = await switchBoardMemberToBoard({ id: adminId, by: 'admin@example.com', superAdmin: false });
		assert.equal(notSuper.ok, false);
		assert.ok((await sql`select roles from family_emails where email = ${adminMember}`)[0].roles.includes('admin'), 'unchanged when refused');
		// They are on the rotation and on call this week before the switch.
		const [rotationBefore] = await sql`select value from settings where key = 'board_rotation'`;
		savedRotation = rotationBefore ? rotationBefore.value : null;
		await saveRotationOrder([adminId]);
		const rotationValue = (await sql`select value from settings where key = 'board_rotation'`)[0].value;
		assert.equal((await currentOnCall())?.id, adminId);
		const switched = await switchBoardMemberToBoard({ id: adminId, by: superMe, superAdmin: true });
		assert.ok(switched.ok);
		assert.deepEqual([...(await sql`select roles from family_emails where email = ${adminMember}`)[0].roles].sort(), ['board', 'staff'], 'Teacher stays; Admin goes');
		// The switch touches access only: board list row, rotation and on-call are as they were.
		assert.deepEqual((await sql`select id, email, name from board_members where id = ${adminId}`).map((row) => ({ ...row })), [{ id: adminId, email: adminMember, name: 'Drew Admin' }]);
		assert.deepEqual((await sql`select value from settings where key = 'board_rotation'`)[0].value, rotationValue);
		assert.equal((await currentOnCall())?.id, adminId, 'still on call');
		// And board emails still go to them: the send path accepts them (logged here, local mode).
		const outboxId = randomUUID();
		await sql`insert into board_outbox (id, kind, dedupe_key, to_email, to_name, subject, body_text, status) values (${outboxId}, 'oncall-interview', ${`board-role-switch:${stamp}`}, ${adminMember}, 'Drew Admin', 'Test', 'Test', 'queued')`;
		assert.equal(await deliverOutbox(outboxId), 'logged', 'a switched member still receives board emails');

		// A super admin on the board is never switched: Super admin is kept; remove it on People first.
		await grantAccess({ email: superMember, roles: ['super_admin', 'staff'], by: 'test', notify: false });
		const superId = randomUUID();
		await sql`insert into board_members (id, email, name) values (${superId}, ${superMember}, 'Dana Super')`;
		const keepSuper = await switchBoardMemberToBoard({ id: superId, by: superMe, superAdmin: true });
		assert.equal(keepSuper.ok, false);
		assert.match(keepSuper.error, /Super admins keep their access/);
		assert.match(keepSuper.error, /People/);
		assert.deepEqual([...(await sql`select roles from family_emails where email = ${superMember}`)[0].roles].sort(), ['admin', 'staff', 'super_admin'], 'unchanged when refused');
		// Once Super admin is removed on People (Admin stays), Switch to Board works.
		assert.ok((await setPersonAccess({ email: superMember, role: 'super_admin', on: false, by: superMe })).ok);
		assert.ok((await switchBoardMemberToBoard({ id: superId, by: superMe, superAdmin: true })).ok);
		assert.deepEqual([...(await sql`select roles from family_emails where email = ${superMember}`)[0].roles].sort(), ['board', 'staff']);

		// A super admin can't switch themselves.
		await grantAccess({ email: superMe, roles: ['super_admin'], by: 'test', notify: false });
		const selfId = randomUUID();
		await sql`insert into board_members (id, email, name) values (${selfId}, ${superMe}, 'Sam Super')`;
		const self = await switchBoardMemberToBoard({ id: selfId, by: superMe.toUpperCase(), superAdmin: true });
		assert.equal(self.ok, false);
		assert.match(self.error, /your own/i);
		assert.deepEqual([...(await sql`select roles from family_emails where email = ${superMe}`)[0].roles].sort(), ['admin', 'super_admin']);

		// Remove: super admins only; takes Board away, leaves other access alone.
		await setPersonAccess({ email: adminMember, role: 'staff', on: true, by: 'test' });
		const removeRefused = await removeBoardMember({ id: adminId, by: 'admin@example.com', superAdmin: false });
		assert.equal(removeRefused.ok, false);
		assert.equal((await sql`select count(*)::int as n from board_members where id = ${adminId}`)[0].n, 1);
		assert.ok((await removeBoardMember({ id: adminId, by: superMe, superAdmin: true })).ok);
		assert.equal((await sql`select count(*)::int as n from board_members where id = ${adminId}`)[0].n, 0);
		assert.deepEqual([...(await sql`select roles from family_emails where email = ${adminMember}`)[0].roles].sort(), ['staff']);

		// People: Board is a role like the others.
		assert.ok((await setPersonAccess({ email: adminMember, role: 'board', on: true, by: superMe })).ok);
		assert.ok((await sql`select roles from family_emails where email = ${adminMember}`)[0].roles.includes('board'));

		assert.equal((await sql`select count(*)::int as n from email_log`)[0].n, emailsBefore, 'no email was sent or logged as sent');
	} finally {
		globalThis.fetch = realFetch;
		for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
		Object.assign(process.env, saved);
		const emails = [fresh, adminMember, superMe, superMember];
		await sql`delete from board_outbox where dedupe_key in ${sql([...emails.map((email) => `board-invite:${email}`), `board-role-switch:${stamp}`])}`;
		if (savedRotation === null) await sql`delete from settings where key = 'board_rotation'`;
		else if (savedRotation !== undefined) await sql`update settings set value = ${sql.json(savedRotation)} where key = 'board_rotation'`;
		await sql`delete from board_members where email in ${sql(emails)}`;
		await sql`update family_emails set roles = '{}' where email in ${sql(emails)}`;
	}
});

dbtest('family notes: a board member edits and deletes only their own; an admin any', async () => {
	const { db, dbReady, addFamilyNote, editFamilyNote, deleteFamilyNote } = await import('@tca/school');
	await dbReady();
	const sql = db();
	const familyId = randomUUID(), stamp = randomUUID().slice(0, 8);
	await sql`insert into families (id, name, email, phone, password_hash, roles) values (${familyId}, 'Note Family', ${`note-family-${stamp}@example.com`}, '', '', ${['prospect']})`;
	try {
		const board = { email: `board-a-${stamp}@example.com`, roles: BOARD };
		const other = `board-b-${stamp}@example.com`;
		const mine = await addFamilyNote(familyId, board.email, 'Called them.');
		const theirs = await addFamilyNote(familyId, other, 'Left a message.');
		const ids = await sql`select id, by from family_activity where family_id = ${familyId} order by at`;
		const mineId = String(ids.find((row) => row.by === board.email).id), theirsId = String(ids.find((row) => row.by === other).id);
		assert.ok(!('error' in mine) && !('error' in theirs));
		assert.ok(!('error' in await editFamilyNote({ id: mineId, familyId, note: 'Called them back.', actor: board })));
		assert.ok('error' in await editFamilyNote({ id: theirsId, familyId, note: 'Hijacked', actor: board }), 'another member’s note is refused');
		assert.ok('error' in await deleteFamilyNote({ id: theirsId, familyId, actor: board }), 'another member’s note is refused');
		assert.equal((await sql`select note from family_activity where id = ${theirsId}`)[0].note, 'Left a message.');
		assert.ok(!('error' in await deleteFamilyNote({ id: mineId, familyId, actor: board })));
		assert.equal((await sql`select count(*)::int as n from family_activity where id = ${mineId}`)[0].n, 0);
		assert.ok(!('error' in await deleteFamilyNote({ id: theirsId, familyId, actor: { email: 'admin@example.com', roles: ['admin'] } })));
	} finally {
		await sql`delete from family_activity where family_id = ${familyId}`;
		await sql`delete from family_emails where family_id = ${familyId}`;
		await sql`delete from families where id = ${familyId}`;
	}
});
