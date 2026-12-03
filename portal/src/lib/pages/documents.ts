import type { AstroGlobal } from 'astro';
import { runActions, redirectOnSuccess, toastFrom } from '../actions.ts';
import { csrfToken } from '../security.ts';
import { saveFormAction, GRADES } from './forms.ts';
import {
	createDoc, deleteSchoolDocument, listAdminDocuments, listDocs, listFamilies, saveSchoolDocument, versionName,
	categoryLabel, categoryValue, visibilityLabel, formatTag, CATEGORY_LABELS, DOC_CATEGORIES, PAGE_CATEGORY, VISIBILITY_OPTIONS,
	type DocKind,
} from '@tca/school';

/** One row of the admin list: a written document (page) or an uploaded file, read from either table. */
export type DocRow = {
	key: string; kind: DocKind; id: string; title: string; tag: 'Page' | 'PDF' | 'File'; category: string; visibility: string;
	status: 'published' | 'draft'; note: string; updatedAt: string; href: string;
};

/**
 * Admin › Documents: one list of everything families and staff read, whatever its format.
 * Written documents (`documents`, edited and reviewed at /staff/documents/<slug>) and uploaded
 * files (`school_documents`, edited in a sheet here) share the columns, categories and words for
 * who can see them (document-access.ts). Forms moved to Admin › Forms; old ?tab= links redirect.
 *
 * Sheets: ?sheet=new chooses Write it here or Upload a file; ?sheet=write and ?sheet=upload
 * are the two forms; ?doc=<id> edits an uploaded file.
 */
export async function loadDocuments(Astro: AstroGlobal, family: NonNullable<AstroGlobal['locals']['family']>) {
	const params = Astro.url.searchParams;
	// Old tab links: Forms has its own page now, and Files/Handbooks are this one list.
	if (Astro.request.method === 'GET' && params.has('tab')) {
		const rest = new URLSearchParams(params);
		const tab = rest.get('tab');
		rest.delete('tab');
		const query = rest.toString();
		return Astro.redirect(`${tab === 'forms' ? '/admin/forms' : '/admin/documents'}${query ? `?${query}` : ''}`, 301);
	}
	const csrf = csrfToken(Astro.cookies, Astro.url.protocol === 'https:');
	const actionResult = await runActions(Astro, {
		'delete-doc': async (form) => {
			await deleteSchoolDocument(String(form.get('id') ?? ''));
			return { redirect: '/admin/documents?removed=1' };
		},
		// Write it here: a new written document starts as a draft and opens in the editor.
		'new-document': async (form) => {
			const outcome = await createDoc({ title: String(form.get('title') ?? ''), description: '', audience: String(form.get('audience') ?? ''), by: Astro.locals.sessionEmail || family.email });
			return outcome.ok ? { redirect: `/staff/documents/${outcome.slug}?edit=new#s-new` } : { error: outcome.error, fields: outcome.fields };
		},
		// A form posted from a page cached before Forms moved.
		form: saveFormAction,
	}, {
		// Upload a file (new, or edit with id).
		fallback: async (form) => {
			const file = form.get('file');
			const upload = file instanceof File && file.size ? { bytes: new Uint8Array(await file.arrayBuffer()), name: file.name, contentType: file.type || 'application/pdf' } : undefined;
			const audience = String(form.get('audience') ?? 'everyone');
			const publish = String(form.get('publish') ?? '') === 'yes';
			const result = await saveSchoolDocument({
				id: String(form.get('id') ?? '') || undefined,
				title: String(form.get('title') ?? ''),
				category: categoryValue(String(form.get('category') ?? 'Letters')),
				audience: audience === 'grade' || audience === 'family' ? audience : 'everyone',
				grade: String(form.get('grade') ?? ''),
				familyId: String(form.get('familyId') ?? ''),
				publish,
				// Only when the admin ticks the box and publishes; never on a draft.
				email: publish && form.get('email') === 'on',
				file: upload,
			});
			return redirectOnSuccess(result, (saved) => `/admin/documents?${publish ? 'saved' : 'drafted'}=${saved.id}`);
		},
	});
	if ('redirect' in actionResult) return Astro.redirect(actionResult.redirect, actionResult.status);
	const { error, fields } = actionResult;
	const uploading = params.get('sheet') === 'upload' || params.has('doc');
	const [pages, files, families] = await Promise.all([listDocs(), listAdminDocuments(), uploading ? listFamilies('') : Promise.resolve([])]);

	const rows: DocRow[] = [
		...pages.map((doc): DocRow => ({
			key: `page-${doc.id}`, kind: 'page', id: doc.id, title: doc.title, tag: 'Page', category: PAGE_CATEGORY,
			visibility: visibilityLabel({ kind: 'page', audience: doc.audience }),
			status: doc.published ? 'published' : 'draft',
			// A published document with a new version in review says so beside its status.
			note: doc.published && doc.draft ? `${versionName(doc.draft)} in review` : '',
			updatedAt: [doc.updatedAt, doc.draft?.updatedAt ?? '', doc.published?.publishedAt ?? ''].sort().at(-1) ?? '',
			href: `/staff/documents/${doc.slug}`,
		})),
		...files.map((doc): DocRow => ({
			key: `file-${doc.id}`, kind: 'file', id: doc.id, title: doc.title, tag: formatTag({ kind: 'file', contentType: doc.contentType, fileName: doc.fileName }), category: categoryLabel(doc.category),
			visibility: visibilityLabel({ kind: 'file', audience: doc.audience, grade: doc.grade }),
			status: doc.status === 'published' ? 'published' : 'draft', note: '', updatedAt: doc.updatedAt,
			href: `/admin/documents?doc=${doc.id}`,
		})),
	].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

	const used = new Set(rows.map((row) => row.category));
	const categories = CATEGORY_LABELS.filter((label) => used.has(label));
	const category = categories.find((label) => label === params.get('category')) ?? '';
	const needle = (params.get('q') || '').trim().toLowerCase();
	const shown = rows.filter((row) => (!category || row.category === category) && (!needle || `${row.title} ${row.category} ${row.visibility}`.toLowerCase().includes(needle)));

	const editing = files.find((doc) => doc.id === params.get('doc'));
	// A post goes to the sheet's own URL, so a failed one reopens the same sheet.
	const sheet = params.get('sheet');
	const toast = toastFrom(Astro.url, { saved: 'Document published.', drafted: 'Draft saved.', removed: 'Document deleted.' });
	return {
		family, csrf, error, fields, rows, shown, categories, category, families, editing, sheet, toast,
		grades: GRADES, fileCategories: DOC_CATEGORIES, pageCategory: PAGE_CATEGORY, visibility: VISIBILITY_OPTIONS,
		highlight: params.get('saved') || params.get('drafted') || '',
	};
}

export type DocumentsView = Exclude<Awaited<ReturnType<typeof loadDocuments>>, Response>;
