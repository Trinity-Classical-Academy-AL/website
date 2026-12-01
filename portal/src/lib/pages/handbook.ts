import type { AstroGlobal } from 'astro';
import { runActions, toastFrom } from '../actions.ts';
import { csrfToken } from '../security.ts';
import {
	addHandbookComment, currentGuardian, deleteHandbookDraft, deleteHandbookSection, handbookChanges, handbookSections, handbookThreads, listHandbookEditions,
	moveHandbookSection, publishHandbookEdition, publishedSectionBySlug, saveHandbookSection, setHandbookThreadStatus, startHandbookDraft, type HandbookChange,
} from '@tca/school';

/**
 * Handbook review (/staff/handbook): staff and admins read any edition and comment on
 * its sections; admins also edit the draft, start next year's draft and publish it.
 * Everything opens in side sheets through the query string:
 *   ?edition=<id>               which edition (default: the draft, else the published one)
 *   &section=<id>[&filter=…]    that section's comment threads (open, resolved or all)
 *   &comments=1                 every open thread in the edition, to step through
 *   &edit=<id>|new              the section editor (admins, drafts only)
 *   &confirm=publish|delete-draft|delete-section
 */
export async function loadHandbookReview(Astro: AstroGlobal, family: NonNullable<AstroGlobal['locals']['family']>) {
	const secure = Astro.url.protocol === 'https:';
	const csrf = csrfToken(Astro.cookies, secure);
	const roles = (Astro.locals.roles ?? family.roles) as string[];
	const admin = roles.includes('admin');
	const email = Astro.locals.sessionEmail || family.email;
	const params = Astro.url.searchParams;
	const by = email;
	const author = async () => ({ name: (await currentGuardian(family.id, email))?.name || family.name || email, email });
	const base = (editionId: string) => `/staff/handbook?edition=${editionId}`;
	const needAdmin = () => ({ error: 'Only admins can change the handbook.', status: 403 });

	const result = await runActions(Astro, {
		'start-draft': async () => {
			if (!admin) return needAdmin();
			const outcome = await startHandbookDraft(by);
			return outcome.ok ? { redirect: `${base(outcome.id)}&started=1` } : { error: outcome.error };
		},
		publish: async (form) => {
			if (!admin) return needAdmin();
			const id = String(form.get('edition') ?? '');
			const outcome = await publishHandbookEdition(id, by);
			return outcome.ok ? { redirect: `${base(id)}&published=1` } : { error: outcome.error };
		},
		'delete-draft': async (form) => {
			if (!admin) return needAdmin();
			const outcome = await deleteHandbookDraft(String(form.get('edition') ?? ''));
			return outcome.ok ? { redirect: '/staff/handbook?discarded=1' } : { error: outcome.error };
		},
		'save-section': async (form) => {
			if (!admin) return needAdmin();
			const editionId = String(form.get('edition') ?? '');
			const outcome = await saveHandbookSection({ editionId, id: String(form.get('id') ?? '') || undefined, title: String(form.get('title') ?? ''), body: String(form.get('body') ?? ''), by });
			return outcome.ok ? { redirect: `${base(editionId)}&saved=1#s-${outcome.slug}` } : { error: outcome.error, fields: outcome.fields };
		},
		'move-section': async (form) => {
			if (!admin) return needAdmin();
			const outcome = await moveHandbookSection(String(form.get('id') ?? ''), form.get('direction') === 'up' ? 'up' : 'down');
			return outcome.ok ? { redirect: `${base(String(form.get('edition') ?? ''))}&moved=1` } : { error: outcome.error };
		},
		'delete-section': async (form) => {
			if (!admin) return needAdmin();
			const outcome = await deleteHandbookSection(String(form.get('id') ?? ''));
			return outcome.ok ? { redirect: `${base(String(form.get('edition') ?? ''))}&removed=1` } : { error: outcome.error };
		},
		comment: async (form) => {
			const sectionId = String(form.get('section') ?? '');
			const outcome = await addHandbookComment({ sectionId, parentId: String(form.get('parent') ?? '') || undefined, body: String(form.get('body') ?? ''), author: await author() });
			return outcome.ok ? { redirect: `${base(String(form.get('edition') ?? ''))}&section=${sectionId}&commented=1#t-${outcome.threadId}` } : { error: outcome.error, fields: outcome.fields };
		},
		'thread-status': async (form) => {
			const status = form.get('status') === 'resolved' ? 'resolved' : 'open';
			const outcome = await setHandbookThreadStatus(String(form.get('id') ?? ''), status, by);
			const back = String(form.get('back') ?? '');
			const target = back.startsWith('/staff/handbook?') ? back : base(String(form.get('edition') ?? ''));
			return outcome.ok ? { redirect: `${target}&${status === 'resolved' ? 'resolved' : 'reopened'}=1` } : { error: outcome.error };
		},
	});
	if ('redirect' in result) return Astro.redirect(result.redirect, 303);
	if (result.status) Astro.response.status = result.status;

	const editions = await listHandbookEditions();
	const edition = editions.find((item) => item.id === params.get('edition'))
		?? editions.find((item) => item.status === 'draft') ?? editions.find((item) => item.status === 'published') ?? editions[0] ?? null;
	const draft = editions.find((item) => item.status === 'draft') ?? null;
	const published = editions.find((item) => item.status === 'published') ?? null;
	const sections = edition ? await handbookSections(edition.id) : [];
	const openThreads = edition ? await handbookThreads({ editionId: edition.id }, 'open') : [];
	const editable = admin && edition?.status === 'draft';
	const changes = new Map<string, HandbookChange['kind']>();
	let removed: HandbookChange[] = [];
	if (edition?.status === 'draft' && published) {
		const list = await handbookChanges(edition.id);
		for (const change of list) changes.set(change.slug, change.kind);
		removed = list.filter((change) => change.kind === 'removed');
	}

	const href = (extra: Record<string, string> = {}) => {
		const query = new URLSearchParams({ ...(edition ? { edition: edition.id } : {}), ...extra });
		return `/staff/handbook${query.size ? `?${query}` : ''}`;
	};
	// Comment sheet: one section's threads.
	const filter = (['open', 'resolved', 'all'] as const).find((value) => value === params.get('filter')) ?? 'open';
	const section = sections.find((item) => item.id === params.get('section')) ?? null;
	const threads = section ? await handbookThreads({ sectionId: section.id }, filter) : [];
	// Step through: the next section after this one with open threads (wrapping around).
	const withOpen = sections.filter((item) => item.openComments > 0);
	const nextOpen = section && withOpen.length ? (withOpen.find((item) => item.sortOrder > section.sortOrder) ?? withOpen[0]) : null;
	// Editor sheet (admin, draft only): an existing section or a new one.
	const editParam = params.get('edit');
	const editing = editable && editParam ? (editParam === 'new' ? 'new' as const : sections.find((item) => item.id === editParam) ?? null) : null;
	const before = editing && editing !== 'new' ? await publishedSectionBySlug(editing.slug) : null;
	const confirm = params.get('confirm') ?? '';
	const toast = toastFrom(Astro.url, {
		started: 'Draft started from the published edition.', published: 'Edition published. Families now see it.', discarded: 'Draft deleted.',
		saved: 'Section saved.', moved: 'Order saved.', removed: 'Section deleted.', commented: 'Comment added.', resolved: 'Thread resolved.', reopened: 'Thread reopened.',
	});
	return {
		family, csrf, admin, editable, editions, edition, draft, published, sections, openThreads, changes, removed,
		href, filter, section, threads, nextOpen, editing, before, confirm, toast, error: result.error, fields: result.fields,
		comments: params.get('comments') === '1',
	};
}

export type HandbookReviewView = Exclude<Awaited<ReturnType<typeof loadHandbookReview>>, Response>;
