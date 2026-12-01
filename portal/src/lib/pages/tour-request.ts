import { declineTourRequest, getTourRequest, replyToTourRequest, staffCancelHold } from '@tca/school';
import type { ActionOutcome } from '../actions.ts';

/**
 * A family's tour, from any admin page that shows it (Calendar → RSVPs, the
 * Families sheet, a family's page). One form: propose a time (the family accepts
 * it in the portal) or book it outright (they already agreed by email). The same
 * form changes a proposed time, moves a booked tour, and sets up a cancelled one
 * again. A booked tour can be cancelled (no email); a request can be declined.
 *
 * `done(sent)` is where to go after. `draft` keeps what was typed when the server says no.
 */
type Sent = 'proposed' | 'booked' | 'moved' | 'declined' | 'cancelled';
export function tourRequestActions(done: (sent: Sent) => string, draft: Record<string, string>) {
	return {
		'tour-reply': async (form: FormData): Promise<ActionOutcome<never>> => {
			for (const key of ['id', 'date', 'start', 'end', 'message', 'mode']) draft[key] = String(form.get(key) ?? '');
			const mode = draft.mode === 'confirmed' ? 'confirmed' : 'proposed';
			const sent = await replyToTourRequest({ id: draft.id, date: draft.date, start: draft.start, end: draft.end, mode, message: draft.message });
			return sent.ok ? { redirect: done(mode === 'proposed' ? 'proposed' : form.get('booked') ? 'moved' : 'booked') } : { error: sent.error };
		},
		'tour-decline': async (form: FormData): Promise<ActionOutcome<never>> => {
			await declineTourRequest(String(form.get('id') ?? ''));
			return { redirect: done('declined') };
		},
		// Staff cancel a booked tour: the time opens up and no email is sent (as Cancel on the calendar).
		'tour-cancel': async (form: FormData): Promise<ActionOutcome<never>> => {
			const id = String(form.get('id') ?? '');
			if ((await getTourRequest(id))?.state !== 'booked' || !(await staffCancelHold(id))) return { error: 'That tour can’t be cancelled: it has already happened or was cancelled.' };
			return { redirect: done('cancelled') };
		},
	};
}

const SENT: Record<string, string> = {
	booked: 'Tour booked. They were emailed the confirmation.',
	moved: 'Tour moved. They were emailed the new time.',
	declined: 'Request declined.',
	cancelled: 'Tour cancelled. No email was sent.',
};
export const TOUR_REQUEST_TOASTS = { 'tour-sent': (value: string) => SENT[value] ?? 'Time proposed. They were emailed it to accept.' };

/** `url` with `changes` applied (empty value removes the key). */
export function withParams(url: URL, changes: Record<string, string>): string {
	const next = new URL(url);
	for (const [key, value] of Object.entries(changes)) value ? next.searchParams.set(key, value) : next.searchParams.delete(key);
	return next.pathname + next.search;
}
