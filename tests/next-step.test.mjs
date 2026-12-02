import { test } from 'node:test';
import assert from 'node:assert/strict';

const DAY = 86400000;
const now = Date.parse('2026-11-24T18:00:00Z');
const at = (days) => new Date(now - days * DAY).toISOString();
const row = (over = {}) => ({ key: 'k', account: null, name: 'Daniel Parker', emails: ['dp@example.com'], phone: '', stage: 'inquired', children: [], tour: '', inquiries: [], applications: [], updates: [], firstAt: at(30), lastAt: at(1), followUp: '', contactedAt: null, contactedBy: null, priorYear: false, alreadyFamily: false, ...over });
const inquiry = (over = {}) => ({ id: 'i1', contactType: 'inquiry', status: 'new', message: 'Tell us about next steps.', createdAt: at(1), contactedAt: null, ...over });
const app = (status, over = {}) => ({ id: 'a1', status, children: [{ name: 'Evelyn' }], updatedAt: at(1), fullApplication: null, ...over });

test('next step: one clear action per situation', async () => {
	const { nextStep } = await import('../portal/src/lib/next-step.ts');
	const step = (r, interview = null) => nextStep(r, interview, now, '2026-11-24');

	const reply = step(row({ inquiries: [inquiry()] }));
	assert.equal(reply.key, 'reply');
	assert.equal(reply.inquiryId, 'i1');
	assert.match(reply.primary.href, /^mailto:dp%40example\.com\?subject=/);
	assert.equal(reply.secondary.action, 'contacted');

	assert.equal(step(row({ inquiries: [inquiry({ contactType: 'teaching' })] })).key, 'hiring', 'teaching inquiries go to Hiring first');
	assert.equal(step(row({ stage: 'applied', applications: [app('requested')], inquiries: [inquiry()] })).key, 'invite', 'the application outranks a loose inquiry');
	assert.equal(step(row({ stage: 'applied', applications: [app('interview')] })).key, 'waiting');
	assert.equal(step(row({ stage: 'applied', applications: [app('interview')] }), { date: '2026-12-03', when: 'Dec 3' }).title, 'Interview Dec 3');
	const decide = step(row({ stage: 'applied', applications: [app('interview')] }), { date: '2026-11-20', when: 'Nov 20' });
	assert.equal(decide.key, 'decide');
	assert.deepEqual([decide.primary.fields.status, decide.secondary.fields.status], ['approved', 'declined']);
	assert.equal(step(row({ stage: 'applied', applications: [app('application_submitted')] })).key, 'review');
	assert.equal(step(row({ stage: 'applied', applications: [app('accepted')] })).key, 'resend');
	// Accepted with a portal account: the main button moves them to Enrolled (no email); resending the link is secondary.
	const accepted = step(row({ stage: 'applied', account: { id: 'f1', tour: '' }, applications: [app('accepted')] }));
	assert.deepEqual([accepted.key, accepted.primary.label, accepted.primary.href, accepted.secondary.action], ['resend', 'Mark as enrolled', '?enroll=1', 'resend-classreach']);
	assert.equal(step(row({ stage: 'applied', applications: [app('accepted')] })).primary.action, 'resend-classreach', 'no account: nothing to enroll yet');
	assert.equal(step(row({ stage: 'applied', applications: [app('declined')] })).key, 'none', 'closed applications ask nothing');
	assert.equal(step(row({ stage: 'account', tour: 'Time requested' })).key, 'propose');
	assert.equal(step(row({ stage: 'account', tour: 'Time proposed: Thursday, December 3, 2026, 9:00 AM–10:00 AM' })).key, 'waiting', 'once we propose a time, it waits on the family');
	// The office can always change a proposed time (the family wrote back with another) or book it, from the family's own tour sheet.
	const account = { id: 'f1', tourId: 'h1' };
	assert.deepEqual(step(row({ stage: 'account', account, tour: 'Time proposed: Thursday, December 3, 2026, 9:00 AM–10:00 AM' })).primary, { kind: 'link', label: 'Change time', href: '?tour=1' });
	assert.deepEqual(step(row({ stage: 'account', account, tour: 'Time requested' })).primary, { kind: 'link', label: 'Propose a time', href: '?tour=1' });
	assert.equal(step(row({ stage: 'account', tour: 'Time proposed' })).primary.href, '/admin/calendar/rsvps?show=reply', 'no request id: the RSVPs list');
	assert.equal(step(row({ stage: 'tour', tour: 'Booked Thu, Dec 3 · 9:00 AM' })).title, 'Tour booked: Thu, Dec 3 · 9:00 AM');
	assert.equal(step(row({ stage: 'tour', tour: 'Booked Thu, Dec 3 · 9:00 AM' })).primary, undefined, 'a past or unknown booking has nothing to change');
	// A booked tour can be moved (the family asked for another time) from the same sheet.
	const booked = step(row({ stage: 'tour', account, tour: 'Booked Thursday, December 3, 2026, 9:00 AM–10:00 AM' }));
	assert.deepEqual([booked.key, booked.tone, booked.primary], ['waiting', 'wait', { kind: 'link', label: 'Change time', href: '?tour=1' }]);
	// A cancelled upcoming tour isn't a dead end: the office can propose or book again.
	const cancelled = step(row({ stage: 'account', account, tour: 'Cancelled: Thursday, December 3, 2026, 9:00 AM–10:00 AM' }));
	assert.deepEqual([cancelled.key, cancelled.tone], ['waiting', 'wait'], 'shown on the card, not counted as office work');
	assert.deepEqual([cancelled.title, cancelled.primary], ['Tour cancelled: Thursday, December 3, 2026, 9:00 AM–10:00 AM', { kind: 'link', label: 'Propose a time', href: '?tour=1' }]);
	assert.equal(step(row({ stage: 'account', inquiries: [inquiry()], account, tour: 'Cancelled: Thursday, December 3, 2026' })).key, 'reply', 'an unanswered message comes first');
	assert.equal(step(row({ inquiries: [inquiry({ status: 'contacted', contactedAt: at(20) })], lastAt: at(20) })).key, 'followup');
	assert.equal(step(row({ inquiries: [inquiry({ status: 'contacted', contactedAt: at(3) })], lastAt: at(3) })).key, 'none', 'recently contacted: wait');
	assert.equal(step(row({ stage: 'updates' })).title, 'On the updates list');
	assert.equal(step(row({ stage: 'enrolled', inquiries: [inquiry()] })).key, 'none');
});
