import { chicagoToday, incomingDate, type Application, type IncomingRow } from '@tca/school';
import type { DirectoryFamily } from './pages/families.ts';

/**
 * The one thing the office should do next for a prospective family, worked out
 * from what the portal already knows: their inquiries, tour request, application
 * stage and interview booking. The family sheet shows it as a card with one main
 * button; the Families list shows its short label so the office can work down it.
 */
export type StepAction =
	| { kind: 'link'; label: string; href: string; external?: boolean }
	| { kind: 'post'; label: string; action: string; fields: Record<string, string | string[]>; confirm?: string; confirmYes?: string; danger?: boolean };
export type NextStep = {
	/** Short label for the list and its filter. */
	key: StepKey;
	title: string;
	detail: string;
	tone: 'act' | 'wait' | 'done';
	primary?: StepAction;
	secondary?: StepAction;
	/** The inquiry this step is about: only it shows "Needs reply" on the timeline. */
	inquiryId?: string;
};
export const STEP_KEYS = [
	{ value: 'reply', label: 'Reply' },
	{ value: 'propose', label: 'Propose a tour time' },
	{ value: 'invite', label: 'Invite to interview' },
	{ value: 'decide', label: 'Decide after interview' },
	{ value: 'review', label: 'Review application' },
	{ value: 'resend', label: 'Waiting on ClassReach' },
	{ value: 'followup', label: 'Follow up' },
	{ value: 'hiring', label: 'Move to Hiring' },
	{ value: 'waiting', label: 'Waiting on family' },
	{ value: 'none', label: 'Nothing to do' },
] as const;
export type StepKey = (typeof STEP_KEYS)[number]['value'];
export const ACTION_KEYS: StepKey[] = ['reply', 'propose', 'invite', 'decide', 'review', 'followup', 'hiring'];
export const stepLabel = (key: StepKey) => STEP_KEYS.find((item) => item.value === key)?.label ?? '';

const DAY = 86400000;
const first = (name: string) => name.trim().split(/\s+/)[0] || 'there';
/** A starter reply the admin edits in their own email. */
const replyLink = (row: DirectoryFamily, followUp = false) => {
	const subject = followUp ? 'Following up from Trinity Classical Academy' : 'Thank you for reaching out to Trinity Classical Academy';
	const body = followUp
		? `Hi ${first(row.name)},\n\nI wanted to follow up on your interest in Trinity Classical Academy. Is there anything I can answer, or a time that works for a tour or a quick call?\n\n`
		: `Hi ${first(row.name)},\n\nThank you for reaching out to Trinity Classical Academy. \n\n`;
	return `mailto:${encodeURIComponent(row.emails[0])}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
};
/**
 * Staff can start a tour for a prospective family with none to change: no request,
 * proposed time, upcoming booking or upcoming cancelled tour (those open on the
 * tour sheet as they are). A past tour or an email-only family counts as none.
 */
export const canProposeTour = (row: DirectoryFamily) => row.stage !== 'enrolled' && !row.account?.tourId;
/** Opens the tour sheet on this page (?tour=1): a new tour when the family has none. */
const proposeTour: StepAction = { kind: 'link', label: 'Propose a tour time', href: '?tour=1' };
/** The step's own button already opens a new tour: the page needn't offer it again. */
export const stepProposesTour = (step: NextStep | null) => [step?.primary, step?.secondary].some((action) => action === proposeTour);
const openApp = (apps: Application[]) => apps.filter((app) => app.status !== 'declined' && app.status !== 'withdrawn').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];

/**
 * `interview`: the family's booked interview date (YYYY-MM-DD) and when, if any.
 * Most urgent first: a teaching inquiry, then the application's stage, a tour
 * request, unanswered inquiries, a quiet family, then nothing.
 */
export function nextStep(row: DirectoryFamily, interview: { date: string; when: string } | null = null, now = Date.now(), today = chicagoToday()): NextStep {
	const open = row.inquiries.filter((inquiry) => inquiry.status === 'new');
	const replied = { kind: 'post' as const, label: 'Mark replied', action: 'contacted', fields: { id: open.map((inquiry) => inquiry.id) } };

	const teaching = open.find((inquiry) => inquiry.contactType === 'teaching');
	if (teaching) return {
		key: 'hiring', tone: 'act', inquiryId: teaching.id,
		title: 'This is about teaching',
		detail: `${first(row.name || 'They')} asked about teaching at Trinity. Move them to Hiring, where candidates apply and are reviewed.`,
		primary: { kind: 'post', label: 'Move to Hiring', action: 'to-hiring', fields: { id: teaching.id }, confirm: 'Add them to Hiring as a candidate? They aren’t emailed.', confirmYes: 'Move to Hiring' },
	};

	if (row.stage === 'enrolled') return { key: 'none', tone: 'done', title: 'Enrolled', detail: 'Nothing to do here.' };

	const app = openApp(row.applications);
	if (app) {
		// Acting on the application answers the family's open inquiries too (an interview request is answered by the invitation).
		const status = (value: string, label: string, confirm?: string, danger = false): StepAction => ({ kind: 'post', label, action: 'app-status', fields: { id: app.id, status: value, inquiry: open.map((inquiry) => inquiry.id) }, confirm, confirmYes: label, danger });
		const resend: StepAction = { kind: 'post', label: 'Resend the link', action: 'resend-classreach', fields: { id: app.id }, confirm: 'Email them the ClassReach sign-up link again?', confirmYes: 'Resend' };
		if (app.status === 'accepted') return {
			key: 'resend', tone: 'wait',
			title: 'Accepted. Waiting for their ClassReach account',
			detail: row.account ? 'They were emailed the ClassReach sign-up link. Once they’re set up (or if they already attend), mark them enrolled. No email is sent.' : 'They were emailed the ClassReach sign-up link.',
			// Marking enrolled is the step that moves them to Enrolled; resending emails the family again.
			primary: row.account ? { kind: 'link', label: 'Mark as enrolled', href: '?enroll=1' } : resend,
			secondary: row.account ? resend : undefined,
		};
		if (app.status === 'application_submitted') return {
			key: 'review', tone: 'act',
			title: 'Full application in. Review it',
			detail: 'Read their full application, then accept them (which sends the ClassReach link) or decline.',
			primary: { kind: 'link', label: 'Review application', href: `/admin/applications?app=${app.id}` },
		};
		if (app.status === 'approved') return {
			key: 'waiting', tone: 'wait',
			title: 'Approved. Waiting for their full application',
			detail: app.fullApplication ? (app.fullApplication.status === 'draft' ? 'They’ve started it.' : 'They have it in the portal but haven’t started.') : 'Publish a Full application form (Documents → Forms) so they get it.',
			primary: { kind: 'link', label: 'Open application', href: `/admin/applications?app=${app.id}` },
		};
		if (app.status === 'interview') {
			if (interview && interview.date < today) return {
				key: 'decide', tone: 'act',
				title: `Interviewed ${interview.when}. Decide`,
				detail: 'Approve to send their full application, or let them know it isn’t a fit.',
				primary: status('approved', 'Approve', 'Approve them? We email them the full application.'),
				secondary: status('declined', 'Not a fit', 'Mark them not approved? No email is sent. Contact them yourself.', true),
			};
			if (interview) return { key: 'waiting', tone: 'wait', title: `Interview ${interview.when}`, detail: 'After the interview, come back here to approve or decline.' };
			return { key: 'waiting', tone: 'wait', title: 'Invited to interview', detail: 'They were emailed to pick an interview time. Nothing to do until they book.' };
		}
		if (app.status === 'requested') return {
			key: 'invite', tone: 'act',
			title: 'Requested an interview',
			detail: `Invite them to book one of the posted interview times.${app.children.length ? ` For ${app.children.map((child) => child.name).join(', ')}.` : ''}`,
			primary: status('interview', 'Invite to interview', 'Invite them to interview? We email them a link to pick a time.'),
			secondary: status('declined', 'Not a fit', 'Mark them not approved? No email is sent. Contact them yourself.', true),
		};
	}

	// The family's tour (requested, proposed, booked or cancelled): staff propose, book, move or cancel it from the tour sheet, opened on this page (?tour=1).
	const tourSheet = row.account?.tourId ? '?tour=1' : '/admin/calendar/rsvps?show=reply';
	if (row.tour === 'Time requested') return {
		key: 'propose', tone: 'act',
		title: 'Asked for a tour time',
		detail: 'They asked for a tour at a time we don’t offer. Propose one that works, or book it if they’ve already agreed.',
		primary: { kind: 'link', label: 'Propose a time', href: tourSheet },
	};

	// We already proposed a time: the family accepts it on the Tour page. If they write back with another, staff change it here.
	if (row.tour.startsWith('Time proposed')) return {
		key: 'waiting', tone: 'wait',
		title: row.tour === 'Time proposed' ? 'Tour time proposed' : `Tour time proposed: ${row.tour.replace(/^Time proposed:\s*/, '')}`,
		detail: 'Waiting for them to accept it in the portal. If they ask for another time, change it or book it here.',
		primary: { kind: 'link', label: 'Change time', href: tourSheet },
	};

	if (open.length) {
		const newest = open[0];
		return {
			key: 'reply', tone: 'act', inquiryId: newest.id,
			title: open.length > 1 ? `${open.length} messages to answer` : 'Asked a question',
			detail: `${newest.message ? `“${newest.message.slice(0, 140)}${newest.message.length > 140 ? '…' : ''}”` : 'They reached out.'} Reply by email, then mark it replied.`,
			primary: { kind: 'link', label: 'Reply by email', href: replyLink(row), external: true },
			secondary: replied,
		};
	}

	// A booking whose day has passed: they toured. Another visit starts a new tour.
	if (row.tour.startsWith('Booked') && row.account?.tourDate && row.account.tourDate < today && canProposeTour(row)) return {
		key: 'none', tone: 'done', title: `Toured ${row.tour.replace(/^Booked\s*/, '')}`,
		detail: 'If they’d like to visit again, propose another time.',
		secondary: proposeTour,
	};

	if (row.tour.startsWith('Booked')) return {
		key: 'waiting', tone: 'wait', title: row.tour === 'Booked' ? 'Tour booked' : `Tour booked: ${row.tour.replace(/^Booked\s*/, '')}`,
		...(row.account?.tourId
			? { detail: 'Nothing to do until the tour. If they ask for another time, change it here.', primary: { kind: 'link', label: 'Change time', href: '?tour=1' } }
			: { detail: 'Nothing to do until the tour.' }),
	};

	// Their upcoming tour was cancelled: set it up again if they still want to visit (they can also book one themselves).
	if (row.tour.startsWith('Cancelled') && row.account?.tourId) return {
		key: 'waiting', tone: 'wait',
		title: `Tour cancelled: ${row.tour.replace(/^Cancelled:\s*/, '')}`,
		detail: 'If they still want to visit, propose a new time or book one.',
		primary: { kind: 'link', label: 'Propose a time', href: '?tour=1' },
	};

	const last = row.inquiries.filter((inquiry: IncomingRow) => inquiry.contactedAt).sort((a, b) => Date.parse(b.contactedAt!) - Date.parse(a.contactedAt!))[0];
	if (last && row.stage !== 'updates' && now - Date.parse(last.contactedAt!) >= 14 * DAY && now - Date.parse(row.lastAt) >= 14 * DAY) return {
		key: 'followup', tone: 'act',
		title: `No reply since ${incomingDate(last.contactedAt!)}`,
		detail: 'Check in once more by email.',
		primary: { kind: 'link', label: 'Follow up', href: replyLink(row, true), external: true },
		secondary: { kind: 'post', label: 'Mark followed up', action: 'contacted', fields: { id: last.id } },
	};

	// Nothing waits on the office, but staff can still invite them to tour.
	const invite = canProposeTour(row) ? { secondary: proposeTour } : {};
	if (row.stage === 'updates') return { key: 'none', tone: 'done', title: 'On the updates list', detail: 'Nothing to do. They get school updates by email.', ...invite };
	return { key: 'none', tone: 'done', title: 'Nothing to do right now', detail: 'They’ll show here again when they reach out, book a tour or apply.', ...invite };
}
