import { createHash } from 'node:crypto';
import { db, dbReady } from './db.ts';
import { isLocalDev } from './dev/local-guard.ts';
import type { StaffAlertKind } from './email-kinds.ts';

export type EmailResult = { delivered: boolean; reason?: string };

function fromAddress(): string {
	return process.env.EMAIL_FROM || 'Trinity Classical Academy <noreply@trinityclassical.academy>';
}

export function portalOrigin(): string {
	return (process.env.PORTAL_ORIGIN || 'https://portal.trinityclassical.academy').replace(/\/$/, '');
}

export function siteOrigin(): string {
	return (process.env.PUBLIC_SITE_URL || 'https://trinityclassical.academy').replace(/\/$/, '');
}

export function staffNotifyEmail(): string {
	return process.env.STAFF_NOTIFY_EMAIL || 'michelle.taylor@trinityclassical.academy';
}

/** Formaloo application. Updates come from Formaloo, not this app. */
export const FORMALOO_APPLY_URL = 'https://trinity-classicalalabama.formaloo.me/tqo8fo';

/**
 * Where "Request an interview" goes: Formaloo while admissions still run there,
 * the portal's own form once INTERVIEW_FORM=portal (the website's links.ts changes then too).
 */
export function interviewRequestUrl(): string {
	return process.env.INTERVIEW_FORM === 'portal' ? '/interview' : FORMALOO_APPLY_URL;
}

/** Bodies are kept for the audit log, cut to this many characters each so the table stays lean. */
export const EMAIL_BODY_CAP = 100_000;
const capBody = (value?: string) => (value ? value.slice(0, EMAIL_BODY_CAP) : null);

export type EmailLogEntry = {
	template: string; to: string; subject: string; fingerprint?: string; delivered: boolean; reason?: string;
	resendId?: string; text?: string; html?: string;
};

/**
 * Record one attempt in email_log. Logging never blocks or breaks a send: any failure is
 * written to the console only. If the audit columns can't be written (an older schema), the
 * row is still logged without them.
 */
export async function recordEmail(entry: EmailLogEntry): Promise<void> {
	try {
		await dbReady();
		const subject = entry.subject.slice(0, 300), reason = entry.reason ?? '', fingerprint = entry.fingerprint ?? '';
		try {
			await db()`insert into email_log (template, recipient, subject, fingerprint, delivered, reason, resend_id, body_text, body_html)
				values (${entry.template}, ${entry.to}, ${subject}, ${fingerprint}, ${entry.delivered}, ${reason}, ${entry.resendId || null}, ${capBody(entry.text)}, ${capBody(entry.html)})`;
		} catch (error) {
			console.error('[email] could not log the full entry; logging without the body', error);
			await db()`insert into email_log (template, recipient, subject, fingerprint, delivered, reason) values (${entry.template}, ${entry.to}, ${subject}, ${fingerprint}, ${entry.delivered}, ${reason})`;
		}
	} catch (error) { console.error('[email] could not log', error); }
}

/** The same email to the same people in the last two minutes (a double click, a retry). */
async function sentJustNow(to: string, fingerprint: string): Promise<boolean> {
	try {
		await dbReady();
		const [row] = await db()`select 1 from email_log where recipient = ${to} and fingerprint = ${fingerprint} and delivered and at > now() - interval '2 minutes' limit 1`;
		return !!row;
	} catch { return false; }
}

/**
 * Send one email through Resend and log it. `template` names what this email is (a catalog key
 * or a key from email-kinds.ts) so the audit log can label and count it; it is required.
 */
export async function sendEmail(input: { to: string; subject: string; text: string; html?: string; replyTo?: string; template: string }): Promise<EmailResult> {
	const fingerprint = createHash('sha256').update(`${input.subject}\n${input.text}`).digest('hex').slice(0, 32);
	if (!input.template) console.warn('[email] sendEmail called without a template key', input.subject);
	const { resendId, ...result } = await deliver(input, fingerprint);
	await recordEmail({ template: input.template ?? '', to: input.to, subject: input.subject, fingerprint, delivered: result.delivered, reason: result.reason, resendId, text: input.text, html: input.html });
	return result;
}

/** Resend's message id from a 2xx response body ({ id }); '' when it can't be read. */
async function resendMessageId(response: Response): Promise<string> {
	try {
		const body = JSON.parse(await response.text()) as { id?: unknown };
		return typeof body?.id === 'string' ? body.id.slice(0, 200) : '';
	} catch { return ''; }
}

async function deliver(input: { to: string; subject: string; text: string; html?: string; replyTo?: string }, fingerprint: string): Promise<EmailResult & { resendId?: string }> {
	if (!input.to.trim()) return { delivered: false, reason: 'no-recipient' };
	if (await sentJustNow(input.to, fingerprint)) return { delivered: false, reason: 'duplicate' };
	if (isLocalDev()) {
		console.info(`[dev email] ${JSON.stringify({ to: input.to, subject: input.subject })}`);
		return { delivered: false, reason: 'dev-local' };
	}
	const key = process.env.RESEND_API_KEY ?? '';
	if (!key) {
		console.info(`[email] RESEND_API_KEY is not set. Not sent.\nTo: ${input.to}\nSubject: ${input.subject}\n${input.text}`);
		return { delivered: false, reason: 'resend-not-configured' };
	}
	const response = await fetch('https://api.resend.com/emails', {
		method: 'POST',
		headers: {
			authorization: `Bearer ${key}`,
			'content-type': 'application/json',
		},
		body: JSON.stringify({
			from: fromAddress(),
			// One message to everyone a family routes it to ("a@x, b@y").
			to: input.to.split(',').map((address) => address.trim()).filter(Boolean),
			subject: input.subject,
			text: input.text,
			...(input.html ? { html: input.html } : {}),
			...(input.replyTo ? { reply_to: input.replyTo } : {}),
		}),
	});
	if (!response.ok) {
		const detail = await response.text();
		console.error('[email] Resend rejected the message', response.status, detail.slice(0, 500));
		return { delivered: false, reason: 'resend-rejected' };
	}
	const resendId = await resendMessageId(response);
	return resendId ? { delivered: true, resendId } : { delivered: true };
}

/**
 * Alert school staff. `except` drops addresses that already got the family's own copy
 * of this news (a staff member booking or cancelling their own tour gets one email, not two).
 */
export async function notifyStaff(subject: string, text: string, options: { kind: StaffAlertKind; except?: string[] }): Promise<EmailResult> {
	const targets = new Set<string>([staffNotifyEmail().toLowerCase()]);
	try {
		await dbReady();
		// Admins by household (older accounts) and by person (People).
		const rows = await db()`
			select id from families where 'admin' = any(roles) and merged_into_id is null
		`;
		for (const row of await db()`select lower(email) as email from family_emails where 'admin' = any(roles) and child_id is null`) targets.add(String(row.email));
		const { routeEmail } = await import('./accounts.ts');
		for (const row of rows) {
			for (const email of (await routeEmail(String(row.id), 'admin', '')).split(',')) if (email.trim()) targets.add(email.trim().toLowerCase());
		}
	} catch (error) {
		console.error('[email] Could not read admin alert addresses', error);
	}
	for (const address of options?.except ?? []) for (const email of address.split(',')) targets.delete(email.trim().toLowerCase());
	let result: EmailResult = { delivered: false };
	for (const to of targets) result = await sendEmail({ to, subject, text, template: options?.kind ?? '' });
	const webhook = process.env.SCHOOL_NOTIFY_WEBHOOK_URL;
	if (webhook && isLocalDev()) {
		console.info(`[dev webhook] ${JSON.stringify({ to: 'school notify webhook', subject })}`);
	} else if (webhook) {
		try {
			const headers: Record<string, string> = { 'content-type': 'application/json' };
			if (process.env.SCHOOL_NOTIFY_WEBHOOK_TOKEN) headers.authorization = `Bearer ${process.env.SCHOOL_NOTIFY_WEBHOOK_TOKEN}`;
			await fetch(webhook, {
				method: 'POST',
				headers,
				body: JSON.stringify({ type: subject, text, data: { subject, text } }),
				signal: AbortSignal.timeout(5000),
			});
		} catch (error) {
			console.error('[email] SCHOOL_NOTIFY_WEBHOOK_URL failed', error);
		}
	}
	return result;
}
