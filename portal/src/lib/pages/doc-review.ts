import type { AstroGlobal } from 'astro';
import { runActions, toastFrom } from '../actions.ts';
import { csrfToken } from '../security.ts';
import {
	addDocComment, currentGuardian, deleteDocDraft, deleteDocSection, docBySlug, docChanges, docVersions, docSections, docThreads, versionName,
	commentLock, moveDocSection, publishDocVersion, setDocVersionLabel, publishedDocSection, saveDocSection, setDocThreadStatus, startDocDraft, type DocChange,
	documentRecipientCounts, notifyDocument, portalOrigin, setDocAudience, VISIBILITY_OPTIONS,
} from '@tca/school';
import { emailedParam, emailedToast } from './documents.ts';

/**
 * The review workspace for one document (/staff/documents/<slug>): staff and admins
 * read any version and comment on passages; admins also edit the draft in place,
 * start a new draft and publish. State lives in the query string:
 *   ?version=<id>              which version (default: the draft, else the published one)
 *   &filter=open|resolved|all  which threads the rail shows (and highlights)
 *   &edit=<sectionId>|new      the section being edited (admins, drafts only)
 *   &label=1                   edit the version's optional label (admins)
 *   &confirm=publish|delete-draft|delete-section|visibility
 * Publishing emails no one unless the admin ticks "Email families that it's available" (or "Email
 * staff") in the publish confirm, right then; changing who can see it never emails.
 * Every change below is checked on the server; staff get 403 for admin actions. Comments
 * (new, reply, resolve, reopen) work on the draft only; published and archived versions are
 * a clean read-only view with no comments loaded.
 */
export async function loadDocReview(Astro: AstroGlobal, family: NonNullable<AstroGlobal['locals']['family']>) {
	const secure = Astro.url.protocol === 'https:';
	const csrf = csrfToken(Astro.cookies, secure);
	const roles = (Astro.locals.roles ?? family.roles) as string[];
	const admin = roles.includes('admin');
	const email = Astro.locals.sessionEmail || family.email;
	const params = Astro.url.searchParams;
	const doc = await docBySlug(String(Astro.params.slug ?? ''));
	if (!doc) return new Response(null, { status: 404 });
	const root = `/staff/documents/${doc.slug}`;
	const at = (versionId: string) => `${root}?version=${versionId}`;
	const needAdmin = () => ({ error: 'Only admins can change documents.', status: 403 });
	const author = async () => ({ name: (await currentGuardian(family.id, email))?.name || family.name || email, email });
	// Actions name a version; it must belong to this document.
	const versions0 = await docVersions(doc.id);
	const own = (form: FormData) => { const id = String(form.get('version') ?? ''); return versions0.some((item) => item.id === id) ? id : ''; };
	// Comments are for drafts only: a comment action naming a published or archived version is refused
	// here, and again in school-docs (addDocComment, setDocThreadStatus) for anything that gets past this.
	const draftOnly = (form: FormData) => { const lock = commentLock(versions0.find((item) => item.id === own(form))?.status); return lock ? { error: lock, status: 409 } : null; };

	const result = await runActions(Astro, {
		'start-draft': async () => {
			if (!admin) return needAdmin();
			const outcome = await startDocDraft(doc.id, email);
			return outcome.ok ? { redirect: `${at(outcome.id)}&started=1` } : { error: outcome.error };
		},
		label: async (form) => {
			if (!admin) return needAdmin();
			const id = own(form);
			const outcome = await setDocVersionLabel(id, String(form.get('label') ?? ''));
			return outcome.ok ? { redirect: `${at(id)}&labeled=1` } : { error: outcome.error };
		},
		publish: async (form) => {
			if (!admin) return needAdmin();
			const id = own(form);
			const outcome = await publishDocVersion(id, email);
			if (!outcome.ok) return { error: outcome.error };
			// Only when ticked in this confirm, and only after the publish went through.
			const emailed = form.get('email') === 'on'
				? await notifyDocument({ kind: 'page', audience: doc.audience, title: doc.title, link: `${portalOrigin()}/documents/${doc.slug}` })
				: null;
			return { redirect: `${at(id)}&published=1${emailed ? `&emailed=${emailedParam(emailed)}` : ''}` };
		},
		visibility: async (form) => {
			if (!admin) return needAdmin();
			const outcome = await setDocAudience(doc.id, String(form.get('audience') ?? ''));
			const versionId = own(form);
			return outcome.ok ? { redirect: `${versionId ? `${at(versionId)}&` : `${root}?`}visible=1` } : { error: outcome.error };
		},
		'delete-draft': async (form) => {
			if (!admin) return needAdmin();
			const outcome = await deleteDocDraft(own(form));
			return outcome.ok ? { redirect: `${root}?discarded=1` } : { error: outcome.error };
		},
		'save-section': async (form) => {
			if (!admin) return needAdmin();
			const versionId = own(form);
			const outcome = await saveDocSection({ versionId, id: String(form.get('id') ?? '') || undefined, title: String(form.get('title') ?? ''), body: String(form.get('body') ?? ''), by: email });
			return outcome.ok ? { redirect: `${at(versionId)}&saved=1&at=${outcome.slug}` } : { error: outcome.error, fields: outcome.fields };
		},
		'move-section': async (form) => {
			if (!admin) return needAdmin();
			const outcome = await moveDocSection(String(form.get('id') ?? ''), form.get('direction') === 'up' ? 'up' : 'down');
			return outcome.ok ? { redirect: `${at(own(form))}&moved=1` } : { error: outcome.error };
		},
		'delete-section': async (form) => {
			if (!admin) return needAdmin();
			const outcome = await deleteDocSection(String(form.get('id') ?? ''));
			return outcome.ok ? { redirect: `${at(own(form))}&removed=1` } : { error: outcome.error };
		},
		comment: async (form) => {
			const locked = draftOnly(form);
			if (locked) return locked;
			const occurrence = String(form.get('occurrence') ?? '');
			const outcome = await addDocComment({
				sectionId: String(form.get('section') ?? ''), parentId: String(form.get('parent') ?? '') || undefined, body: String(form.get('body') ?? ''),
				quote: String(form.get('quote') ?? ''), occurrence: occurrence === '' ? null : Number(occurrence), author: await author(),
			});
			return outcome.ok ? { redirect: `${at(own(form))}&commented=1&thread=${outcome.threadId}` } : { error: outcome.error, fields: outcome.fields };
		},
		'thread-status': async (form) => {
			const locked = draftOnly(form);
			if (locked) return locked;
			const status = form.get('status') === 'resolved' ? 'resolved' : 'open';
			const outcome = await setDocThreadStatus(String(form.get('id') ?? ''), status, email);
			const back = String(form.get('back') ?? '');
			const target = back.startsWith(`${root}?`) ? back : at(own(form));
			return outcome.ok ? { redirect: `${target}&${status === 'resolved' ? 'resolved' : 'reopened'}=1` } : { error: outcome.error };
		},
	});
	if ('redirect' in result) return Astro.redirect(result.redirect, 303);
	if (result.status) Astro.response.status = result.status;

	const versions = Astro.request.method === 'POST' ? await docVersions(doc.id) : versions0;
	const version = versions.find((item) => item.id === params.get('version'))
		?? versions.find((item) => item.status === 'draft') ?? versions.find((item) => item.status === 'published') ?? versions[0] ?? null;
	const draft = versions.find((item) => item.status === 'draft') ?? null;
	const published = versions.find((item) => item.status === 'published') ?? null;
	const sections = version ? await docSections(version.id) : [];
	const filter = (['open', 'resolved', 'all'] as const).find((value) => value === params.get('filter')) ?? 'open';
	// Published and archived versions are read-only: their comments aren't loaded or shown.
	const commenting = version?.status === 'draft';
	const allThreads = version && commenting ? await docThreads(version.id) : [];
	const threads = allThreads.filter((thread) => filter === 'all' || thread.status === filter);
	const counts = { open: allThreads.filter((thread) => thread.status === 'open').length, resolved: allThreads.filter((thread) => thread.status === 'resolved').length };
	const editable = admin && version?.status === 'draft';
	const changes = new Map<string, DocChange['kind']>();
	let removed: DocChange[] = [];
	if (version?.status === 'draft' && published) {
		const list = await docChanges(version.id);
		for (const change of list) changes.set(change.slug, change.kind);
		removed = list.filter((change) => change.kind === 'removed');
	}
	const href = (extra: Record<string, string> = {}) => {
		const query = new URLSearchParams({ ...(version ? { version: version.id } : {}), ...extra });
		return `${root}${query.size ? `?${query}` : ''}`;
	};
	// The section being edited, in place (admins, drafts only).
	const editParam = params.get('edit') ?? '';
	const editingSection = editable && editParam && editParam !== 'new' ? sections.find((item) => item.id === editParam) ?? null : null;
	const editingNew = editable && editParam === 'new';
	const before = editingSection ? (await publishedDocSection(doc.id, editingSection.slug))?.body ?? null : null;
	const edit = editingSection || editingNew ? {
		sectionId: editingSection ? editingSection.id : 'new', before, compareLabel: published ? versionName(published) : 'published',
		error: result.error, fieldError: result.fields?.title ?? '',
		cancelHref: `${href()}${editingSection ? `#s-${editingSection.slug}` : ''}`,
		deleteHref: editingSection ? href({ edit: editingSection.id, confirm: 'delete-section' }) : '',
	} : null;
	const toast = toastFrom(Astro.url, {
		started: 'New draft started.', labeled: 'Label saved.', visible: 'Saved. No one is emailed.',
		published: (_value, url) => `Published. Readers now see this version.${url.searchParams.has('emailed') ? emailedToast(url.searchParams.get('emailed')) : ''}`, discarded: 'Draft deleted.',
		saved: 'Section saved.', moved: 'Order saved.', removed: 'Section deleted.', commented: 'Comment added.', resolved: 'Comment resolved.', reopened: 'Comment reopened.',
	});
	const confirmParam = params.get('confirm') ?? '';
	// The publish confirm's opt-in email shows its exact reach. The confirm is rendered (hidden) on every
	// editable draft so it opens without a request, so the counts load with it.
	const recipients = editable ? await documentRecipientCounts('page') : null;
	return {
		labeling: admin && params.get('label') === '1', recipients, visibilityOptions: VISIBILITY_OPTIONS.page,
		family, csrf, admin, editable, commenting, doc, versions, version, draft, published, sections, threads, counts, filter, changes, removed,
		href, edit, editingSection, confirm: confirmParam, toast, error: edit ? '' : result.error, active: params.get('thread') ?? '', focus: params.get('at') ?? (editParam ? (editingSection?.slug ?? 'new') : ''),
	};
}

export type DocReviewView = Exclude<Awaited<ReturnType<typeof loadDocReview>>, Response>;
