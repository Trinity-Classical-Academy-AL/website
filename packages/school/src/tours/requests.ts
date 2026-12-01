import { CAMPUS } from '../campus.ts';
import { sendTemplate } from '../email-catalog.ts';
import { portalOrigin } from '../email.ts';
import { reserve, type ReservationParty } from '../scheduling/reserve.ts';
import { cancelHolds } from '../scheduling/cancel.ts';
import { chicagoToday } from '../scheduling/schedule-series.ts';
import type { Result } from '../result.ts';
import { randomUUID } from 'node:crypto';
import { db, dbReady, type Sql } from '../db.ts';
import { fieldErrorMessage } from '../result.ts';
import { sendEmail, notifyStaff } from '../email.ts';
import { routeEmail } from '../accounts.ts';
import { cleanGrades, clip } from '../contact-input.ts';
import { formatTourWhen } from './model.ts';
import { slotStarted } from '../time.ts';
import type { SlotFields } from './slots.ts';

export async function requestOtherTourTime(input: {
	familyId: string;
	familyName: string;
	email: string;
	phone: string;
	otherTime: string;
	grades: string[];
	note: string;
	days?: string[];
	dayParts?: string[];
	earliest?: string;
	headCount?: number;
}): Promise<Result> {
	await dbReady();
	const days = (input.days ?? []).filter((day) => ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(day));
	const dayParts = (input.dayParts ?? []).filter((part) => ['Morning', 'Midday', 'Afternoon'].includes(part));
	const earliest = /^\d{4}-\d{2}-\d{2}$/.test(input.earliest ?? '') ? input.earliest! : null;
	const headCount = Math.max(1, Math.trunc(input.headCount ?? 1) || 1);
	const composed = [days.join(', '), dayParts.join(', '), earliest ? `after ${earliest}` : ''].filter(Boolean).join(' · ');
	const otherTime = clip(input.otherTime || composed, 500);
	if (otherTime.length < 3 && days.length === 0 && dayParts.length === 0) return { ok: false, error: 'Choose a time to continue.' };
	const grades = cleanGrades(input.grades);
	const note = clip(input.note, 2000);
	const phone = clip(input.phone, 40);
	const name = clip(input.familyName, 160) || input.email;
	await db()`
		insert into tour_holds (id, family_id, kind, status, family_name, email, phone, grades, note, other_time, head_count, days, day_parts, earliest_date)
		values (${randomUUID()}, ${input.familyId}, 'other', 'new', ${name}, ${input.email}, ${phone}, ${grades}, ${note}, ${otherTime || composed}, ${headCount}, ${days}, ${dayParts}, ${earliest})
	`;
	const inbox = await routeEmail(input.familyId, 'tours', input.email);
	await sendTemplate('tour.request-received', inbox, { name, time: otherTime || composed, campus: CAMPUS });
	// Staff alert (the family gets their own receipt above). One request sends one of each.
	await notifyStaff(`Tour request from ${name}: propose a time`, `${name} would like to tour: ${otherTime}.\nParty of ${headCount} · ${input.email}${phone ? ` · ${phone}` : ''}${grades.length ? `\nGrades: ${grades.join(', ')}` : ''}${note ? `\nNote: ${note}` : ''}\n\nPropose a time: ${portalOrigin()}/admin/calendar/rsvps?show=reply`, { except: [inbox, input.email] });
	return { ok: true };
}

export type OpenTourRequest = {
	id: string; familyId: string; name: string; email: string; phone: string; headCount: number; note: string;
	otherTime: string; createdAt: string; status: 'new' | 'contacted' | 'proposed';
	/** The time staff proposed (YYYY-MM-DD, HH:MM), when status is 'proposed'. */
	proposed: { date: string; start: string; end: string; when: string } | null;
};

/** One request for another tour time that staff can still answer: needs a time, or a time is proposed and not yet accepted. */
export async function getTourRequest(id: string): Promise<OpenTourRequest | null> {
	await dbReady();
	if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
	const [row] = await db()`
		select id, family_id, family_name, email, phone, head_count, note, other_time, created_at, status,
			proposed_date::text as proposed_date, proposed_start, proposed_end
		from tour_holds where id = ${id} and kind = 'other' and status in ('new', 'contacted', 'proposed')
	`;
	if (!row) return null;
	const proposed = row.status === 'proposed' && row.proposed_date
		? { date: String(row.proposed_date), start: String(row.proposed_start || '').slice(0, 5), end: String(row.proposed_end || '').slice(0, 5), when: '' }
		: null;
	if (proposed) proposed.when = formatTourWhen(proposed.date, proposed.start, proposed.end);
	return {
		id: String(row.id), familyId: String(row.family_id ?? ''), name: String(row.family_name || row.email), email: String(row.email), phone: String(row.phone ?? ''),
		headCount: Number(row.head_count ?? 1), note: String(row.note ?? ''), otherTime: String(row.other_time ?? ''),
		createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ''),
		status: String(row.status) as OpenTourRequest['status'], proposed,
	};
}

export async function replyToTourRequest(input: {
	id: string;
	date: string;
	start: string;
	end: string;
	mode: 'confirmed' | 'proposed';
	message: string;
}): Promise<Result<{}, { fields?: SlotFields }>> {
	await dbReady();
	const fields: SlotFields = {};
	if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) fields.date = 'Enter a date.';
	if (!/^\d{2}:\d{2}$/.test(input.start) || !/^\d{2}:\d{2}$/.test(input.end) || input.start >= input.end) fields.end = 'End must be after start.';
	else if (!fields.date && slotStarted(input.date, input.start)) fields.date = 'That time has already passed. Choose a later one.';
	if (Object.keys(fields).length) return { ok: false, error: fieldErrorMessage(fields, { plural: true }), fields };
	const rows = await db()`select id, family_id, family_name, email, phone, head_count, grades, note from tour_holds where id = ${input.id} and kind = 'other' and status <> 'cancelled'`;
	const hold = rows[0];
	if (!hold) return { ok: false, error: 'That request is no longer open.' };
	const when = formatTourWhen(input.date, input.start, input.end);
	const message = input.message.trim().slice(0, 1000);
	if (input.mode === 'proposed') {
		await db()`
			update tour_holds
			set status = 'proposed', proposed_date = ${input.date}::date, proposed_start = ${input.start}, proposed_end = ${input.end}, reply_message = ${message}
			where id = ${input.id}
		`;
		await sendTemplate('tour.proposed', await routeEmail(String(hold.family_id), 'tours', String(hold.email)), { name: String(hold.family_name), when, message, link: `${portalOrigin()}/tour` });
		return { ok: true };
	}
	const confirmed = await confirmRequestedTime({ id: input.id, party: requestParty(hold), date: input.date, start: input.start, end: input.end, message });
	if (!confirmed.ok) return confirmed;
	await sendTemplate('tour.confirmed', await routeEmail(String(hold.family_id), 'tours', String(hold.email)), { name: String(hold.family_name), when, message, campus: CAMPUS });
	return { ok: true };
}

export async function declineTourRequest(id: string): Promise<boolean> {
	await dbReady();
	const rows = await cancelHolds(db(), { id, kind: 'other' });
	const row = rows[0];
	if (!row) return false;
	await sendTemplate('tour.declined', await routeEmail(String(row.family_id), 'tours', String(row.email)), { name: String(row.family_name), time: String(row.other_time || 'that time'), link: `${portalOrigin()}/tour` });
	return true;
}

export async function acceptProposedHold(id: string, familyId: string): Promise<Result> {
	await dbReady();
	const rows = await db()`
		select id, family_id, family_name, email, phone, head_count, grades, note, proposed_date::text as proposed_date, proposed_start, proposed_end
		from tour_holds
		where id = ${id} and family_id = ${familyId} and status = 'proposed'
	`;
	const hold = rows[0];
	if (!hold?.proposed_date) return { ok: false, error: 'That proposal is no longer open.' };
	return confirmRequestedTime({ id, party: requestParty(hold), date: String(hold.proposed_date), start: String(hold.proposed_start), end: String(hold.proposed_end) });
}

/** Replies and accepted proposals obey the same slot lock and capacity as bookings. */
async function confirmRequestedTime(input: { id: string; party: ReservationParty; date: string; start: string; end: string; message?: string }): Promise<Result> {
	if (slotStarted(input.date, input.start)) return { ok: false, error: 'That time has already passed. Ask the school for another.' };
	return await db().begin(async tx => {
		// Serialize creation at a requested time; a rule may also occupy the unique time key.
		await tx`select pg_advisory_xact_lock(hashtext(${`tour-time:${input.date}:${input.start}:${input.end}`}))`;
		// The family's own time: a private tour, never published or open to other families.
		// (If an open tour already sits at that exact time, the family joins it instead.)
		await tx`insert into tour_slots (id, slot_date, start_time, end_time, capacity, capacity_unit, slot_type, published)
			values (${randomUUID()}, ${input.date}::date, ${input.start}, ${input.end}, 1, 'families', 'private_tour', false)
			on conflict (slot_date, start_time, end_time) do nothing`;
		const [found] = await tx`select id from tour_slots where slot_date = ${input.date}::date and start_time = ${input.start} and end_time = ${input.end}`;
		if (!found) return { ok: false as const, error: 'That time is already gone.' };
		const slotId = String(found.id);
		const result = await reserve(tx as unknown as Sql, { slotId, party: input.party, today: chicagoToday(), source: { kind: 'confirmation', holdId: input.id, message: input.message } });
		return result.ok ? { ok: true as const } : result;
	});
}

function requestParty(hold: Record<string, unknown>): ReservationParty {
	return { familyId: String(hold.family_id), name: String(hold.family_name), email: String(hold.email), phone: String(hold.phone),
		headCount: Number(hold.head_count), grades: Array.isArray(hold.grades) ? hold.grades.map(String) : [], note: String(hold.note) };
}
