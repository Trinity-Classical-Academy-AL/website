// The Board role over HTTP (docs/board-role-design.md). Run against a portal dev server on a
// disposable database (PORTAL_E2E_URL, DATABASE_URL and FAMILY_SESSION_SECRET shared with it).
// Seeds its own fake people (example.com) and removes them after. Sends nothing.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseHTML } from 'linkedom';
import { db, dbReady, issueFamilySession, getFamily } from '@tca/school';
import { BOARD_ROUTES } from '../../portal/src/lib/board-access.ts';

const base = process.env.PORTAL_E2E_URL || 'http://127.0.0.1:4323';
assert.match(base, /^http:\/\/(127\.0\.0\.1|localhost):\d+$/);
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(process.env.DATABASE_URL).hostname), 'a local database only');
await dbReady();
const sql = db();
const stamp = randomUUID().slice(0, 8);
const people = {};
const cleanup = [];
const emailsBefore = (await sql`select count(*)::int as n from email_log`)[0].n;

async function person(key, name, roles) {
	const id = randomUUID(), email = `br-${key}-${stamp}@example.com`;
	await sql`insert into families (id, name, email, phone, password_hash, roles) values (${id}, ${name}, ${email}, '', '', ${['prospect']})`;
	await getFamily(id);
	await sql`update family_emails set roles = ${roles}, verified_at = now() where email = ${email}`;
	people[key] = { id, email, cookie: issueFamilySession(id, email) };
	cleanup.push(async () => { await sql`delete from family_activity where family_id = ${id} or by = ${email}`; await sql`delete from family_emails where family_id = ${id}`; await sql`delete from families where id = ${id}`; });
	return people[key];
}

function client(key) {
	const jar = new Map([['tca_family_session', people[key].cookie]]);
	return async (path, data) => {
		const response = await fetch(base + path, { method: data ? 'POST' : 'GET', redirect: 'manual', headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') }, ...(data ? { body: new URLSearchParams(data) } : {}) });
		for (const cookie of response.headers.getSetCookie()) { const [name, value] = cookie.split(';')[0].split('='); jar.set(name, value); }
		const html = await response.text();
		const doc = parseHTML(html.includes('<html') ? html : `<html><body>${html}</body></html>`).document;
		return { status: response.status, location: response.headers.get('location'), type: response.headers.get('content-type') || '', html, doc, text: doc.body?.textContent.replace(/\s+/g, ' ').trim() ?? '', csrf: jar.get('tca_csrf') };
	};
}

let subject, boardMemberId, adminMemberId;
before(async () => {
	await person('board', 'Avery Board', ['board']);
	await person('board2', 'Blair Board', ['board']);
	await person('teacherboard', 'Toni Teacher', ['staff', 'board']);
	await person('admin', 'Alex Admin', ['admin']);
	await person('super', 'Sasha Super', ['admin', 'super_admin']);
	await person('onboard', 'Olly Onboard', ['admin', 'staff']);
	subject = await person('family', 'Fake Family', []);
	boardMemberId = randomUUID(); adminMemberId = randomUUID();
	await sql`insert into board_members (id, email, name) values (${boardMemberId}, ${people.board.email}, 'Avery Board'), (${adminMemberId}, ${people.onboard.email}, 'Olly Onboard')`;
	cleanup.push(async () => { await sql`delete from board_members where id in ${sql([boardMemberId, adminMemberId])} or email like ${`%-${stamp}@example.com`}`; await sql`delete from board_outbox where to_email like ${`%-${stamp}@example.com`}`; });
});
after(async () => { for (const fn of cleanup.reverse()) await fn(); await sql.end({ timeout: 1 }); });

const sample = (route) => route.replace('[id]', route.startsWith('/admin/families') || route.startsWith('/admin/prospects') ? subject.id : randomUUID()).replace('[key]', 'tour:nope');

test('board: every admin route answers by its verdict; refused pages are a 403 with the no-access page, never a redirect', async () => {
	const c = client('board');
	for (const [route, rule] of Object.entries(BOARD_ROUTES)) {
		const path = sample(route);
		const page = await c(path);
		if (rule.verdict === 'deny') {
			assert.equal(page.status, 403, `${path} should be 403, got ${page.status} ${page.location ?? ''}`);
			if (!path.startsWith('/admin/api/')) assert.ok(page.text.includes('You don’t have access to this page'), `${path} shows the no-access page`);
		} else if (route.startsWith('/admin/prospects')) {
			assert.equal(page.status, 301, path);
			assert.match(page.location, /\/admin\/families/);
		} else {
			assert.equal(page.status, 200, `${path} should open, got ${page.status} ${page.location ?? ''}`);
		}
	}
	const api = await c('/admin/api/places?q=x');
	assert.equal(api.status, 403);
	assert.match(api.type, /json/);
	assert.equal((await c('/admin/families?export=1')).status, 403, 'no CSV');
	// Board on a teacher: still no Admin page.
	const teacher = client('teacherboard');
	for (const path of ['/admin', '/admin/people', '/admin/announcements', '/admin/classes']) assert.equal((await teacher(path)).status, 403, path);
	assert.equal((await teacher('/admin/families')).status, 200);
});

test('board: nav shows Families, Applications and Board only; schedule and email preview are read only', async () => {
	const c = client('board');
	const page = await c('/admin/families');
	const links = [...page.doc.querySelectorAll('.shell-d nav a, .shell-d .nav a')].map((a) => a.getAttribute('href'));
	for (const href of ['/admin/families', '/admin/applications', '/admin/board']) assert.ok(links.includes(href), `nav has ${href}: ${links.join(' ')}`);
	for (const href of ['/admin', '/admin/people', '/admin/hiring', '/admin/announcements', '/admin/website', '/admin/classes', '/admin/calendar', '/admin/documents', '/admin/forms', '/admin/reenrollment', '/admin/classreach']) {
		assert.ok(!links.includes(href), `nav hides ${href}`);
	}
	assert.ok(!page.html.includes('Export CSV'));
	const schedule = await c('/admin/board');
	assert.equal(schedule.status, 200);
	assert.equal(schedule.doc.querySelectorAll('input[name="action"][value="order"], input[name="action"][value="override"]').length, 0, 'no rotation forms');
	assert.equal(schedule.doc.querySelector('a[href="/admin/board/members"]'), null, 'no Board members tab');
	const outbox = await c('/admin/board/outbox');
	assert.equal(outbox.status, 200);
	assert.ok(!outbox.html.includes('Preview today’s summary'));
	// Sign-in lands on Families.
	const landing = await c('/');
	assert.equal(landing.status, 303);
	assert.equal(new URL(landing.location, base).pathname, '/admin/families');
});

test('board: direct posts outside notes and Contacted are refused (403) and change nothing', async () => {
	const c = client('board');
	const { csrf } = await c(`/admin/families/${subject.id}`);
	const nameBefore = (await sql`select household_name from families where id = ${subject.id}`)[0].household_name;
	for (const [path, data] of [
		[`/admin/families/${subject.id}`, { action: 'family-name', name: 'Hijacked' }],
		[`/admin/families/${subject.id}`, { action: 'guardian', email: `x-${stamp}@example.com` }],
		[`/admin/families/${subject.id}`, { action: 'mark-enrolled', family: subject.id, year: '2027-28' }],
		[`/admin/families/${subject.id}`, { action: 'tour-start', family: subject.id }],
		[`/admin/families/${subject.id}`, { action: 'app-status', id: randomUUID(), status: 'accepted' }],
		[`/admin/families/${subject.id}`, { action: 'emailed', id: subject.id }],
		[`/admin/families/${subject.id}`, {}],
		['/admin/families', { action: 'child', family: subject.id, name: 'Kid' }],
		['/admin/families/merge', { action: 'merge' }],
		['/admin/families/remove', { action: 'remove' }],
		['/admin/board', { action: 'order', move: `in:${boardMemberId}` }],
		['/admin/board', { action: 'override', week: '2026-12-07', member: boardMemberId }],
		['/admin/board/outbox', { action: 'summary' }],
		['/admin/board/members', { action: 'add', name: 'Evil', email: `evil-${stamp}@example.com` }],
		['/admin/board/members', { action: 'switch', id: adminMemberId }],
		['/admin/board/members', { action: 'remove', id: adminMemberId }],
		['/admin/people', { action: 'toggle', email: people.board.email, role: 'admin', on: 'yes' }],
		['/admin/people', { action: 'add', email: `evil-${stamp}@example.com`, roles: 'admin' }],
		['/admin/applications', { action: 'status', id: randomUUID(), status: 'accepted' }],
		['/admin/inquiries', { action: 'autoreply', enabled: 'on' }],
		['/admin/announcements/preview', { action: 'note' }],
		// Review fix: an allowed action on the export URL must not return the CSV.
		['/admin/families?export=1&tab=all', { action: 'note', family: subject.id, note: '' }],
		['/admin/families?export=1', { action: 'note-edit', id: randomUUID(), note: 'x' }],
	]) {
		const result = await c(path, { csrf, ...data });
		assert.equal(result.status, 403, `${path} ${data.action ?? '(none)'} should be 403, got ${result.status}`);
	}
	assert.equal((await sql`select household_name from families where id = ${subject.id}`)[0].household_name, nameBefore);
	assert.deepEqual([...(await sql`select roles from family_emails where email = ${people.board.email}`)[0].roles], ['board'], 'no role change');
	assert.equal((await sql`select count(*)::int as n from board_members where email = ${`evil-${stamp}@example.com`}`)[0].n, 0);
	assert.equal((await sql`select count(*)::int as n from board_members where id = ${adminMemberId}`)[0].n, 1);
	assert.ok((await sql`select roles from family_emails where email = ${people.onboard.email}`)[0].roles.includes('admin'));
});

test('board: adds notes, edits and deletes only their own, and clicks Contacted', async () => {
	const c = client('board'), other = client('board2');
	const self = `/admin/families/${subject.id}`;
	const { csrf } = await c(self);
	const added = await c(self, { csrf, action: 'note', family: subject.id, note: 'Called, left a voicemail.' });
	assert.equal(added.status, 302);
	const [mine] = await sql`select id from family_activity where family_id = ${subject.id} and by = ${people.board.email} and kind = 'note'`;
	assert.ok(mine);
	const theirsCsrf = (await other(self)).csrf;
	assert.equal((await other(self, { csrf: theirsCsrf, action: 'note', family: subject.id, note: 'Their note.' })).status, 302);
	const [theirs] = await sql`select id from family_activity where family_id = ${subject.id} and by = ${people.board2.email} and kind = 'note'`;
	// Own: edit and delete work.
	assert.equal((await c(self, { csrf, action: 'note-edit', id: mine.id, note: 'Called back.' })).status, 302);
	assert.equal((await sql`select note from family_activity where id = ${mine.id}`)[0].note, 'Called back.');
	// Another board member's: refused (an error on the page), unchanged. A forged parent id doesn't help.
	const edit = await c(self, { csrf, action: 'note-edit', id: theirs.id, note: 'Hijacked' });
	assert.equal(edit.status, 200);
	assert.equal((await sql`select note from family_activity where id = ${theirs.id}`)[0].note, 'Their note.');
	const del = await c('/admin/families', { csrf, action: 'note-delete', id: theirs.id, parent: subject.id });
	assert.equal(del.status, 200);
	assert.equal((await sql`select count(*)::int as n from family_activity where id = ${theirs.id}`)[0].n, 1);
	assert.equal((await c(self, { csrf, action: 'note-delete', id: mine.id })).status, 302);
	assert.equal((await sql`select count(*)::int as n from family_activity where id = ${mine.id}`)[0].n, 0);
	// Contacted: the note names them; no email.
	const contacted = await c(self, { csrf, action: 'contacted-note', family: subject.id });
	assert.equal(contacted.status, 302);
	const [note] = await sql`select note from family_activity where family_id = ${subject.id} and by = ${people.board.email} and note like 'Contacted by %'`;
	assert.match(note.note, /^Contacted by Avery Board on /);
});

test('admin (not super): rotation editing works; adding, switching and removing board members is refused', async () => {
	const c = client('admin');
	const page = await c('/admin/board/members');
	assert.equal(page.status, 200);
	assert.ok(!page.html.includes('Switch to Board'));
	const csrf = page.csrf;
	const add = await c('/admin/board/members', { csrf, action: 'add', name: 'Nope', email: `nope-${stamp}@example.com` });
	assert.equal(add.status, 200);
	assert.ok(add.text.includes('Only a super admin can add board members.'));
	const sw = await c('/admin/board/members', { csrf, action: 'switch', id: adminMemberId });
	assert.ok(sw.text.includes('Only a super admin'));
	const rm = await c('/admin/board/members', { csrf, action: 'remove', id: boardMemberId });
	assert.ok(rm.text.includes('Only a super admin'));
	assert.equal((await sql`select count(*)::int as n from board_members where id in ${sql([boardMemberId, adminMemberId])}`)[0].n, 2);
	assert.ok((await sql`select roles from family_emails where email = ${people.onboard.email}`)[0].roles.includes('admin'));
	// People (where any role is granted) stays super admin only.
	const peoplePage = await c('/admin/people');
	assert.equal(peoplePage.status, 302);
	assert.equal(peoplePage.location, '/no-access');
	const grant = await c('/admin/people', { csrf, action: 'toggle', email: people.family.email, role: 'board', on: 'yes' });
	assert.equal(grant.status, 302);
	assert.deepEqual([...(await sql`select roles from family_emails where email = ${people.family.email}`)[0].roles], []);
	// The schedule: admins edit it.
	const [rotation] = await sql`select value from settings where key = 'board_rotation'`;
	const schedule = await c('/admin/board');
	assert.ok(schedule.doc.querySelector('input[name="action"][value="order"]'));
	const saved = await c('/admin/board', { csrf, action: 'order', move: `in:${boardMemberId}` });
	assert.equal(saved.status, 302);
	if (rotation) await sql`update settings set value = ${sql.json(rotation.value)} where key = 'board_rotation'`; else await sql`delete from settings where key = 'board_rotation'`;
});

test('super admin: Add as board member grants Board and logs the invite; Switch to Board; never themselves', async () => {
	const c = client('super');
	const page = await c('/admin/board/members');
	assert.ok(page.text.includes('Add as board member'));
	assert.ok(page.text.includes('Switch to Board'));
	assert.ok(page.doc.querySelector('[data-confirm*="This removes their Admin access"]'));
	const csrf = page.csrf;
	const newEmail = `br-new-${stamp}@example.com`;
	cleanup.push(async () => { await sql`delete from family_emails where email = ${newEmail}`; await sql`delete from families where email = ${newEmail}`; });
	const added = await c('/admin/board/members', { csrf, action: 'add', name: 'Nico New', email: newEmail });
	assert.equal(added.status, 302);
	assert.deepEqual([...(await sql`select roles from family_emails where email = ${newEmail}`)[0].roles], ['board']);
	const [invite] = await sql`select subject, body_text, status from board_outbox where dedupe_key = ${`board-invite:${newEmail}`}`;
	assert.equal(invite.status, 'logged', 'local: logged, not sent');
	assert.match(invite.body_text, /with Board access/);
	// Switch to Board for an admin on the board: Teacher stays, Admin goes.
	assert.equal((await c('/admin/board/members', { csrf, action: 'switch', id: adminMemberId })).status, 302);
	assert.deepEqual([...(await sql`select roles from family_emails where email = ${people.onboard.email}`)[0].roles].sort(), ['board', 'staff']);
	// Themselves: refused, nothing changes.
	const selfId = randomUUID();
	await sql`insert into board_members (id, email, name) values (${selfId}, ${people.super.email}, 'Sasha Super')`;
	const self = await c('/admin/board/members', { csrf, action: 'switch', id: selfId });
	assert.equal(self.status, 200);
	assert.ok(self.text.includes('You can’t remove your own admin access'));
	assert.ok((await sql`select roles from family_emails where email = ${people.super.email}`)[0].roles.includes('admin'));
	// The member who just switched now gets the Board limits.
	people.onboard.cookie = issueFamilySession(people.onboard.id, people.onboard.email);
	assert.equal((await client('onboard')('/admin/announcements')).status, 403);
	assert.equal((await sql`select count(*)::int as n from email_log`)[0].n, emailsBefore, 'no email sent');
});
