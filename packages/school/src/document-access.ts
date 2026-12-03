/**
 * One rule for who can see a document, and one set of words for it, whether the document
 * is written in the portal (a "page", table `documents`) or an uploaded file (table
 * `school_documents`). Pure: no database, so pages, routes and tests share it.
 *
 * Stored values are unchanged (Phase 1 has no schema change); only labels and this rule are new.
 *
 *   kind  stored audience  label                 who sees it (admins always see everything)
 *   page  families         Families and staff    guardians, staff, students (as before)
 *   page  staff            Staff only            staff
 *   file  everyone         Families and staff    guardians, staff
 *   file  grade            <Grade> families      guardians with a student in that grade
 *   file  family           One family            that household's guardians
 *
 * Prospects, applicants and other sign-ins without one of those roles see none of them.
 */
export type DocKind = 'page' | 'file';
export type DocViewer = {
	/** The household (families.id) signed in. */
	id: string;
	roles: readonly string[];
	/** Grades of the household's students (for grade files). */
	grades?: readonly string[];
};
export type AccessDoc = { kind: DocKind; audience: string; grade?: string; familyId?: string };

const has = (viewer: DocViewer, role: string) => viewer.roles.includes(role);

/** May this person open this document? Admins always may. */
export function canSee(doc: AccessDoc, viewer: DocViewer): boolean {
	if (has(viewer, 'admin')) return true;
	const guardian = has(viewer, 'guardian'), staff = has(viewer, 'staff');
	if (doc.kind === 'page') {
		if (doc.audience === 'staff') return staff;
		// "Families and staff". Students read the family handbook as they always could.
		if (doc.audience === 'families') return guardian || staff || has(viewer, 'student');
		return false;
	}
	if (doc.audience === 'everyone') return guardian || staff;
	if (doc.audience === 'grade') return guardian && !!doc.grade && (viewer.grades ?? []).includes(doc.grade);
	if (doc.audience === 'family') return guardian && !!doc.familyId && doc.familyId === viewer.id;
	return false;
}

/**
 * Should it be listed on this person's Documents page? What they can see, minus other
 * households' private files: an admin may open those, but they are managed from Admin,
 * not read as the admin's own.
 */
export function inReadingList(doc: AccessDoc, viewer: DocViewer): boolean {
	if (doc.kind === 'file' && doc.audience === 'family' && doc.familyId !== viewer.id) return false;
	return canSee(doc, viewer);
}

export const ADMINS_SEE_EVERYTHING = 'Admins always see everything.';

/** "3rd grade", "Kindergarten" (as on the Classes pages). */
const gradeLabel = (grade: string) => grade === 'K' ? 'Kindergarten' : grade ? `${grade}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<string, string>)[grade] ?? 'th'} grade` : 'One grade';

/** The one label for who can see a document, for either kind. */
export function visibilityLabel(doc: Pick<AccessDoc, 'kind' | 'audience' | 'grade'>): string {
	if (doc.kind === 'page') return doc.audience === 'staff' ? 'Staff only' : 'Families and staff';
	if (doc.audience === 'grade') return `${gradeLabel(doc.grade ?? '')} families`;
	if (doc.audience === 'family') return 'One family';
	return 'Families and staff';
}

/** "Who can see it" choices per kind: stored value, label, helper line. */
export const VISIBILITY_OPTIONS: Record<DocKind, readonly { value: string; label: string; hint: string }[]> = {
	page: [
		{ value: 'families', label: 'Families and staff', hint: 'Every family and all staff, after signing in.' },
		{ value: 'staff', label: 'Staff only', hint: 'Teachers and admins. Families can’t see it.' },
	],
	file: [
		{ value: 'everyone', label: 'Families and staff', hint: 'Every family and all staff, after signing in.' },
		{ value: 'grade', label: 'One grade', hint: 'Families with a student in this grade.' },
		{ value: 'family', label: 'One family', hint: 'Only this family. No other families or teachers.' },
	],
};

/**
 * Categories organise both kinds. `value` is what's stored on uploaded files (unchanged);
 * `label` is what people read. "Forms and info" reads as "General info" so it doesn't
 * collide with Forms.
 */
export const DOC_CATEGORIES = [
	{ value: 'Handbooks and policies', label: 'Handbooks & policies' },
	{ value: 'Calendars', label: 'Calendars' },
	{ value: 'Supply lists', label: 'Supply lists' },
	{ value: 'Report cards', label: 'Report cards' },
	{ value: 'Letters', label: 'Letters' },
	{ value: 'Forms and info', label: 'General info' },
] as const;
export type DocCategoryLabel = (typeof DOC_CATEGORIES)[number]['label'];
export const CATEGORY_LABELS: readonly DocCategoryLabel[] = DOC_CATEGORIES.map((item) => item.label);
/** Written documents have no stored category yet; they are handbooks and policies. */
export const PAGE_CATEGORY: DocCategoryLabel = 'Handbooks & policies';

const squash = (value: string) => value.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]+/g, ' ').trim();
const BY_KEY = new Map<string, DocCategoryLabel>(DOC_CATEGORIES.flatMap((item) => [[squash(item.value), item.label], [squash(item.label), item.label]]));
// Older or hand-typed values, mapped to the nearest category.
for (const [value, label] of [['Handbook', 'Handbooks & policies'], ['Handbooks', 'Handbooks & policies'], ['Policies', 'Handbooks & policies'], ['Policy', 'Handbooks & policies'], ['Calendar', 'Calendars'], ['Supply list', 'Supply lists'], ['Supplies', 'Supply lists'], ['Report card', 'Report cards'], ['Letter', 'Letters'], ['Newsletters', 'Letters'], ['Forms', 'General info'], ['Info', 'General info']] as const) BY_KEY.set(squash(value), label);

/** The category label for a stored value; anything unrecognised is General info. */
export function categoryLabel(stored: string): DocCategoryLabel {
	return BY_KEY.get(squash(String(stored ?? ''))) ?? 'General info';
}

/** The stored value to write for a label or stored value (uploads keep the existing vocabulary). */
export function categoryValue(input: string): string {
	const label = categoryLabel(input);
	return DOC_CATEGORIES.find((item) => item.label === label)!.value;
}

/** The small format tag beside a title: Page for written documents, PDF or File for uploads. */
export function formatTag(doc: { kind: DocKind; contentType?: string; fileName?: string }): 'Page' | 'PDF' | 'File' {
	if (doc.kind === 'page') return 'Page';
	return doc.contentType === 'application/pdf' || /\.pdf$/i.test(doc.fileName ?? '') ? 'PDF' : 'File';
}
