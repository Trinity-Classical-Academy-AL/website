import { declineTourRequest, replyToTourRequest } from '@tca/school';
import type { ActionOutcome } from '../actions.ts';

/**
 * Answering a family's request for another tour time, from any admin page that
 * shows it (Calendar → RSVPs, the Families sheet, a family's page). One form:
 * propose a time (the family accepts it in the portal) or book it outright
 * (they already agreed by email). Proposing again replaces the earlier time.
 *
 * `done(sent)` is where to go after: 'proposed', 'booked' or 'declined'.
 * `draft` keeps what was typed when the server says no.
 */
export function tourRequestActions(done: (sent: 'proposed' | 'booked' | 'declined') => string, draft: Record<string, string>) {
	return {
		'tour-reply': async (form: FormData): Promise<ActionOutcome<never>> => {
			for (const key of ['id', 'date', 'start', 'end', 'message', 'mode']) draft[key] = String(form.get(key) ?? '');
			const mode = draft.mode === 'confirmed' ? 'confirmed' : 'proposed';
			const sent = await replyToTourRequest({ id: draft.id, date: draft.date, start: draft.start, end: draft.end, mode, message: draft.message });
			return sent.ok ? { redirect: done(mode === 'confirmed' ? 'booked' : 'proposed') } : { error: sent.error };
		},
		'tour-decline': async (form: FormData): Promise<ActionOutcome<never>> => {
			await declineTourRequest(String(form.get('id') ?? ''));
			return { redirect: done('declined') };
		},
	};
}

export const TOUR_REQUEST_TOASTS = { 'tour-sent': (value: string) => value === 'booked' ? 'Tour booked. They were emailed the confirmation.' : value === 'declined' ? 'Request declined.' : 'Time proposed. They were emailed it to accept.' };

/** `url` with `changes` applied (empty value removes the key). */
export function withParams(url: URL, changes: Record<string, string>): string {
	const next = new URL(url);
	for (const [key, value] of Object.entries(changes)) value ? next.searchParams.set(key, value) : next.searchParams.delete(key);
	return next.pathname + next.search;
}
