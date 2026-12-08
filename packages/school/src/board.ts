import { randomUUID } from 'node:crypto';
import { db, dbReady } from './db.ts';
import { portalOrigin } from './email.ts';
import { grantAccess, setPersonAccess } from './access.ts';
import { addDays, chicagoToday, formatChicago, formatLongDate } from './time.ts';
import { incomingDetailsText, object } from './incoming/model.ts';
import { inquiryDetailsText } from './interview.ts';

/**
 * The board's weekly on-call rotation and the emails it would get. Nothing here sends:
 * every board email is composed, logged to the console as "not sent" and kept in
 * board_outbox, which admins read at /admin/board/outbox. Weeks start Monday 00:00
 * America/Chicago. See docs/board-rotation-design.md.
 */

export type BoardMember = { id: string; email: string; name: string; admin: boolean; hasAccount: boolean };
export type BoardWeek = { weekStart: string; member: BoardMember | null; override: boolean };
export type OutboxEmail = { id: string; createdAt: string; kind: string; toEmail: string; toName: string; subject: string; body: string; relatedId: string; status: string };
type Rotation = { order: string[]; anchor: string };

const ROTATION_KEY = 'board_rotation';
const uuid = (value: string) => /^[\da-f-]{36}$/i.test(value);
const iso = (value: unknown) => value instanceof Date ? value.toISOString() : String(value || '');

/** The Monday (America/Chicago) of the week holding `now`, as YYYY-MM-DD. */
export function weekStartOf(now = new Date()): string {
	const today = chicagoToday(now);
	const [y, m, d] = today.split('-').map(Number);
	const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
	return addDays(today, -((weekday + 6) % 7));
}

/** Who is on call the week starting `weekStart`: an override, else order[weeks since anchor mod n]. Pure. */
export function onCallFor<T extends { id: string }>(weekStart: string, rotation: Rotation, members: T[], overrides: Map<string, string>): { member: T | null; override: boolean } {
	const byId = new Map(members.map((member) => [member.id, member]));
	const swapped = overrides.get(weekStart);
	if (swapped && byId.has(swapped)) return { member: byId.get(swapped)!, override: true };
	const order = rotation.order.filter((id) => byId.has(id));
	if (!order.length || !rotation.anchor) return { member: null, override: false };
	const weeks = Math.round((Date.parse(`${weekStart}T00:00:00Z`) - Date.parse(`${rotation.anchor}T00:00:00Z`)) / (7 * 86400000));
	return { member: byId.get(order[((weeks % order.length) + order.length) % order.length])!, override: false };
}

export async function listBoardMembers(): Promise<BoardMember[]> {
	await dbReady();
	const rows = await db()`
		select b.id, b.email, b.name, e.roles, e.email is not null as has_account
		from board_members b left join family_emails e on e.email = b.email
		order by lower(coalesce(nullif(b.name, ''), b.email))`;
	return rows.map((row) => ({ id: String(row.id), email: String(row.email), name: String(row.name), admin: Array.isArray(row.roles) && row.roles.includes('admin'), hasAccount: Boolean(row.has_account) }));
}

async function readRotation(): Promise<Rotation> {
	const [row] = await db()`select value from settings where key = ${ROTATION_KEY}`;
	const value = object(row?.value);
	return { order: Array.isArray(value.order) ? value.order.map(String) : [], anchor: typeof value.anchor === 'string' ? value.anchor : '' };
}

async function readOverrides(): Promise<Map<string, string>> {
	const rows = await db()`select week_start, member_id from board_oncall_overrides where week_start >= ${addDays(weekStartOf(), -7)}`;
	return new Map(rows.map((row) => [String(row.week_start), String(row.member_id)]));
}

/** The rotation order (members in it), everyone else on the board, and the next `weeks` weeks from this one. */
export async function boardSchedule(weeks = 8, now = new Date()) {
	await dbReady();
	const [members, rotation, overrides] = await Promise.all([listBoardMembers(), readRotation(), readOverrides()]);
	const byId = new Map(members.map((member) => [member.id, member]));
	const order = rotation.order.filter((id) => byId.has(id)).map((id) => byId.get(id)!);
	const start = weekStartOf(now);
	const upcoming: BoardWeek[] = Array.from({ length: weeks }, (_, index) => {
		const weekStart = addDays(start, index * 7);
		return { weekStart, ...onCallFor(weekStart, rotation, members, overrides) };
	});
	return { members, order, outside: members.filter((member) => !order.includes(member)), upcoming, current: upcoming[0], next: upcoming[1] };
}

/** Save the rotation order; the first person is on call this week, then down the list. */
export async function saveRotationOrder(ids: string[], now = new Date()): Promise<void> {
	await dbReady();
	const known = new Set((await db()`select id from board_members`).map((row) => String(row.id)));
	const order = [...new Set(ids.filter((id) => known.has(id)))];
	const value = { order, anchor: weekStartOf(now) };
	await db()`insert into settings (key, value) values (${ROTATION_KEY}, ${db().json(value)}) on conflict (key) do update set value = excluded.value`;
}

/** One week's swap (memberId '' clears it). */
export async function setOnCallOverride(input: { weekStart: string; memberId: string; by: string }): Promise<{ ok: true } | { ok: false; error: string }> {
	await dbReady();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(input.weekStart) || weekStartOf(new Date(`${input.weekStart}T12:00:00Z`)) !== input.weekStart) return { ok: false, error: 'Pick a week that starts on a Monday.' };
	if (!input.memberId) { await db()`delete from board_oncall_overrides where week_start = ${input.weekStart}`; return { ok: true }; }
	if (!uuid(input.memberId)) return { ok: false, error: 'Pick a board member.' };
	const [found] = await db()`select 1 from board_members where id = ${input.memberId}`;
	if (!found) return { ok: false, error: 'That board member is gone. Reload and try again.' };
	await db()`insert into board_oncall_overrides (week_start, member_id, set_by) values (${input.weekStart}, ${input.memberId}, ${input.by.slice(0, 254)})
		on conflict (week_start) do update set member_id = excluded.member_id, set_by = excluded.set_by, set_at = now()`;
	return { ok: true };
}

/** The person on call right now (null when no rotation is set). */
export async function currentOnCall(now = new Date()): Promise<BoardMember | null> {
	return (await boardSchedule(1, now)).current.member;
}

// ---- Outbox: saved, never sent ----

async function saveOutbox(input: { kind: string; dedupeKey: string; toEmail: string; toName: string; subject: string; body: string; relatedId?: string; replace?: boolean }): Promise<{ saved: boolean; id: string }> {
	await dbReady();
	const id = randomUUID();
	const rows = input.replace
		? await db()`insert into board_outbox (id, kind, dedupe_key, to_email, to_name, subject, body_text, related_id) values (${id}, ${input.kind}, ${input.dedupeKey}, ${input.toEmail}, ${input.toName}, ${input.subject}, ${input.body}, ${input.relatedId ?? ''})
			on conflict (dedupe_key) do update set to_email = excluded.to_email, to_name = excluded.to_name, subject = excluded.subject, body_text = excluded.body_text, created_at = now() returning id`
		: await db()`insert into board_outbox (id, kind, dedupe_key, to_email, to_name, subject, body_text, related_id) values (${id}, ${input.kind}, ${input.dedupeKey}, ${input.toEmail}, ${input.toName}, ${input.subject}, ${input.body}, ${input.relatedId ?? ''})
			on conflict (dedupe_key) do nothing returning id`;
	if (!rows.length) return { saved: false, id: '' };
	console.info(`[board outbox] saved, not sent ${JSON.stringify({ to: input.toEmail || '(no on-call member)', subject: input.subject })}`);
	return { saved: true, id: String(rows[0].id) };
}

export async function listOutbox(limit = 100): Promise<OutboxEmail[]> {
	await dbReady();
	const rows = await db()`select * from board_outbox order by created_at desc, id limit ${limit}`;
	return rows.map((row) => ({ id: String(row.id), createdAt: iso(row.created_at), kind: String(row.kind), toEmail: String(row.to_email), toName: String(row.to_name), subject: String(row.subject), body: String(row.body_text), relatedId: String(row.related_id), status: String(row.status) }));
}

const firstName = (member: { name: string; email: string }) => (member.name.trim().split(/\s+/)[0] || member.email);
const isNew = (status: string) => status === 'new';

/**
 * Email the on-call board member about one new interview request (saved to the outbox, not sent).
 * Called right after an interview request is saved, from every entry point. One request, one email:
 * the outbox key is the inquiry id. Old, prior-year, already-handled and current-family rows are skipped.
 */
export async function notifyOnCallOfInterview(inquiryId: string, now = new Date()): Promise<{ saved: boolean; reason?: string }> {
	if (!uuid(inquiryId)) return { saved: false, reason: 'bad-id' };
	await dbReady();
	const [row] = await db()`select * from inquiries where id = ${inquiryId}`;
	if (!row) return { saved: false, reason: 'missing' };
	if (row.contact_type !== 'interview' && !['interview', 'formaloo_interview'].includes(row.source)) return { saved: false, reason: 'not-interview' };
	if (row.prior_year || row.already_family || !isNew(String(row.status))) return { saved: false, reason: 'not-new' };
	if (now.getTime() - Date.parse(iso(row.created_at)) > 7 * 86400000) return { saved: false, reason: 'old' };
	const member = await currentOnCall(now);
	const details = object(row.details);
	const asked = (row.external_source ? incomingDetailsText(details) : inquiryDetailsText(details as never)).trim();
	const name = String(row.name || row.email);
	const subject = `Call today: ${name} requested an interview`;
	const body = [
		`Hi ${member ? firstName(member) : 'there'},`,
		'',
		member ? `You’re the on-call board member this week (week of ${formatLongDate(weekStartOf(now))}). A family just requested an interview.`
			: 'No board member is on call this week, so this went nowhere. Set the rotation at /admin/board.',
		'',
		`Family: ${name}`,
		`Asked for: An interview${row.external_source === 'formaloo' ? ' (Formaloo “Request an Interview” form)' : ' (portal interview form)'}`,
		...(asked ? asked.split('\n').map((line) => `  ${line}`) : []),
		...(row.message ? [`Message: ${row.message}`] : []),
		`Email: ${row.email || '—'}`,
		`Phone: ${row.phone || '—'}`,
		`Received: ${formatChicago(iso(row.created_at))}`,
		'',
		`Their record: ${portalOrigin()}/admin/families?family=${row.id}`,
		'',
		'Please call them today, then click Contacted on their record so the rest of the board knows.',
	].join('\n');
	const result = await saveOutbox({ kind: 'oncall-interview', dedupeKey: `oncall-interview:${row.id}`, toEmail: member?.email ?? '', toName: member?.name ?? '', subject, body, relatedId: String(row.id) });
	return result.saved ? { saved: true } : { saved: false, reason: 'duplicate' };
}

/** Never let a board email break saving a family's request. */
export async function notifyOnCallSafely(inquiryId: string): Promise<void> {
	try { await notifyOnCallOfInterview(inquiryId); }
	catch (error) { console.error('[board] on-call email could not be composed; request saved.', inquiryId, error); }
}

const LABELS: Record<string, string> = { interview: 'Interview request', inquiry: 'Inquiry', visit: 'Visit request', teaching: 'Teaching inquiry', newsletter: 'Newsletter sign-up', other: 'Other inquiry' };

/** The last 24 hours of interest, as the on-call member's short daily summary. */
export async function composeBoardDailySummary(now = new Date()): Promise<{ subject: string; body: string; toEmail: string; toName: string; count: number }> {
	await dbReady();
	const since = new Date(now.getTime() - 86400000), until = now;
	const [inquiries, signups, accounts, tours, member] = await Promise.all([
		db()`select id, name, email, phone, contact_type, source, created_at from inquiries where created_at > ${since} and created_at <= ${until} and not prior_year and not already_family order by created_at`,
		db()`select email, source, created_at from updates_list where created_at > ${since} and created_at <= ${until} order by created_at`,
		db()`select f.id, f.name, f.email, f.created_at from families f where f.created_at > ${since} and f.created_at <= ${until} and f.merged_into_id is null and not ('guardian' = any(f.roles))
			and not exists (select 1 from family_emails e where e.family_id = f.id and cardinality(e.roles) > 0) and not exists (select 1 from board_members b where b.email = lower(f.email)) order by f.created_at`,
		db()`select family_id, family_name, email, kind, created_at from tour_holds where created_at > ${since} and created_at <= ${until} and status <> 'cancelled' order by created_at`,
		currentOnCall(now),
	]);
	const link = (key: string) => `${portalOrigin()}/admin/families?family=${key}`;
	const section = (title: string, lines: string[]) => lines.length ? [`${title} (${lines.length})`, ...lines.map((line) => `• ${line}`), ''] : [];
	const interviews = inquiries.filter((row) => row.contact_type === 'interview');
	const other = inquiries.filter((row) => row.contact_type !== 'interview');
	const lines = [
		...section('Interview requests', interviews.map((row) => `${row.name || row.email} · ${row.email}${row.phone ? ` · ${row.phone}` : ''} · ${link(row.id)}`)),
		...section('Other inquiries and sign-ups', other.map((row) => `${LABELS[row.contact_type] ?? 'Inquiry'}: ${row.name || row.email} · ${row.email} · ${link(row.id)}`)),
		...section('Tour requests', tours.map((row) => `${row.family_name || row.email} · ${row.email} · ${link(String(row.family_id))}`)),
		...section('New portal accounts', accounts.map((row) => `${row.name || row.email} · ${row.email} · ${link(String(row.id))}`)),
		...section('Updates list sign-ups', signups.map((row) => `${row.email}${row.source ? ` · ${row.source}` : ''}`)),
	];
	const count = interviews.length + other.length + tours.length + accounts.length + signups.length;
	const day = formatLongDate(chicagoToday(now));
	const body = [
		`Hi ${member ? firstName(member) : 'there'},`,
		'',
		count ? `Here’s who showed interest in the last 24 hours (to ${formatChicago(now.toISOString())}). Reach out to anyone you think should hear from the board.` : 'No new interest in the last 24 hours.',
		'',
		...lines,
		`All families: ${portalOrigin()}/admin/families`,
		'When you reach someone, click Contacted on their record.',
	].join('\n');
	return { subject: `Daily summary, ${day}: ${count} new`, body, toEmail: member?.email ?? '', toName: member?.name ?? '', count };
}

/** What a daily scheduled job would call (none is wired): compose today's summary into the outbox, never send. */
export async function runBoardDailySummary(now = new Date()): Promise<{ saved: boolean; id: string }> {
	const summary = await composeBoardDailySummary(now);
	return saveOutbox({ kind: 'daily-summary', dedupeKey: `daily-summary:${chicagoToday(now)}`, toEmail: summary.toEmail, toName: summary.toName, subject: summary.subject, body: summary.body, replace: true });
}

// ---- Board members ----

/**
 * Add a board member (and, by default, Admin access). Makes a portal account when they have none,
 * like People's Add person, but sends nothing: the invite they would get is saved to the outbox.
 */
export async function addBoardMember(input: { name: string; email: string; admin: boolean; by: string }): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
	await dbReady();
	const email = input.email.trim().toLowerCase(), name = input.name.trim().slice(0, 120);
	if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: 'Enter an email address like name@example.com.' };
	if (!name) return { ok: false, error: 'Enter their name.' };
	const [existing] = await db()`select id from board_members where email = ${email}`;
	const id = existing ? String(existing.id) : randomUUID();
	if (existing) await db()`update board_members set name = ${name} where id = ${id}`;
	else await db()`insert into board_members (id, email, name, created_by) values (${id}, ${email}, ${name}, ${input.by.slice(0, 254)})`;
	if (input.admin) {
		const granted = await grantAccess({ email, roles: ['admin'], by: input.by, notify: false });
		if (!granted.ok) return granted;
		// A new account gets their name; an existing one keeps its own.
		await db()`update families f set name = ${name} from family_emails e where e.email = ${email} and e.family_id = f.id and f.name = ''`;
		await saveOutbox({
			kind: 'board-invite', dedupeKey: `board-invite:${email}`, toEmail: email, toName: name,
			subject: 'You’re an admin on the TCA portal',
			body: [
				`Hi ${firstName({ name, email })},`, '',
				'You’ve been added to the Trinity Classical Academy portal as a board member with Admin access.',
				'You can see every family who has reached out, their requests and notes, and the board’s on-call schedule.', '',
				`Sign in with this email (${email}) at ${portalOrigin()}. Use “Continue with Google” or we’ll email you a sign-in link.`, '',
				`On-call schedule: ${portalOrigin()}/admin/board`,
				'When it’s your week, you’ll get an email for each interview request. Call the family that day, then click Contacted on their record.',
			].join('\n'),
		});
	}
	return { ok: true, id };
}

/** Admin on or off for a board member, through People's own rule (no one removes their own admin). */
export async function setBoardMemberAdmin(input: { id: string; on: boolean; by: string }): Promise<{ ok: true } | { ok: false; error: string }> {
	if (!uuid(input.id)) return { ok: false, error: 'That board member is gone. Reload and try again.' };
	await dbReady();
	const [member] = await db()`select email, name from board_members where id = ${input.id}`;
	if (!member) return { ok: false, error: 'That board member is gone. Reload and try again.' };
	if (input.on) {
		const added = await addBoardMember({ name: String(member.name), email: String(member.email), admin: true, by: input.by });
		return added.ok ? { ok: true } : added;
	}
	return setPersonAccess({ email: String(member.email), role: 'admin', on: false, by: input.by });
}

/** Off the board list and the rotation. Their portal account and access stay (remove admin first if needed). */
export async function removeBoardMember(id: string): Promise<void> {
	if (!uuid(id)) return;
	await dbReady();
	await db()`delete from board_members where id = ${id}`;
}

/** "Contacted by Morgan Ellis on Dec 8, 2026": the note the Contacted button adds. */
export function contactedNote(name: string, now = new Date()): string {
	return `Contacted by ${name.trim() || 'staff'} on ${formatChicago(now.toISOString(), false)}`;
}

/** A board member's name for this sign-in email, else ''. */
export async function boardMemberName(email: string): Promise<string> {
	await dbReady();
	const [row] = await db()`select name from board_members where email = ${email.trim().toLowerCase()}`;
	return row ? String(row.name) : '';
}
