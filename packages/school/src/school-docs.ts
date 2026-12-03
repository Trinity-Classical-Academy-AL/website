import { randomUUID } from 'node:crypto';
import { db, dbReady, type Sql } from './db.ts';
import type { Result } from './result.ts';
import { docPlainText, findQuote, quoteIndexes, slugify } from './doc-text.ts';
import { pageAudience, type PageAudience } from './document-access.ts';

/**
 * School documents with one lifecycle (the Family Handbook, Field Trip Policy, staff
 * procedures…): numbered versions (v1, v2…) made of Markdown sections, drafted and
 * published as often as needed (no school-year coupling; an optional free-text label
 * like "2026–27 School Year" is just metadata). Families read the published version of
 * family documents. Staff comment on passages; admins edit the draft and publish it,
 * which archives the previous version. Nothing here emails (an admin's opt-in email at
 * publish is document-notify.ts, called by the page after publishing).
 */
export type DocAudience = PageAudience;
export type DocStatus = 'draft' | 'published' | 'archived';
export type SchoolDoc = { id: string; slug: string; title: string; description: string; audience: DocAudience; createdAt: string; updatedAt: string };
export type DocSummary = SchoolDoc & { published: DocVersion | null; draft: DocVersion | null; openComments: number };
export type DocVersion = {
	id: string; documentId: string; number: number; label: string; status: DocStatus; createdFromId: string;
	publishedAt: string; publishedBy: string; createdAt: string; updatedAt: string;
};
export type DocSection = {
	id: string; versionId: string; slug: string; title: string; sortOrder: number; body: string;
	updatedAt: string; updatedBy: string; openComments: number;
};
export type DocComment = {
	id: string; sectionId: string; parentId: string; authorName: string; authorEmail: string; body: string;
	quote: string; quoteOccurrence: number | null;
	status: 'open' | 'resolved'; resolvedBy: string; resolvedAt: string; source: string; createdAt: string;
};
/** A thread with its replies. `anchored`: its quote is still found in the section's text. */
export type DocThread = DocComment & { replies: DocComment[]; sectionTitle: string; sectionSlug: string; sortOrder: number; anchored: boolean };
export type DocAuthor = { name: string; email: string };

const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value ? String(value) : '';
const clip = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const doc = (row: Record<string, unknown>): SchoolDoc => ({
	id: String(row.id), slug: String(row.slug), title: String(row.title), description: String(row.description ?? ''),
	audience: pageAudience(row.audience), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
});
const version = (row: Record<string, unknown>): DocVersion => ({
	id: String(row.id), documentId: String(row.document_id), number: Number(row.version_number ?? 0), label: String(row.label ?? ''),
	status: String(row.status) as DocStatus, createdFromId: row.created_from_version_id ? String(row.created_from_version_id) : '',
	publishedAt: iso(row.published_at), publishedBy: String(row.published_by ?? ''), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
});
const section = (row: Record<string, unknown>): DocSection => ({
	id: String(row.id), versionId: String(row.version_id), slug: String(row.slug), title: String(row.title), sortOrder: Number(row.sort_order ?? 0),
	body: String(row.body_markdown ?? ''), updatedAt: iso(row.updated_at), updatedBy: String(row.updated_by ?? ''), openComments: Number(row.open_comments ?? 0),
});
const comment = (row: Record<string, unknown>): DocComment => ({
	id: String(row.id), sectionId: String(row.section_id), parentId: row.parent_id ? String(row.parent_id) : '',
	authorName: String(row.author_name ?? ''), authorEmail: String(row.author_email ?? ''), body: String(row.body ?? ''),
	quote: String(row.quote ?? ''), quoteOccurrence: row.quote_occurrence == null ? null : Number(row.quote_occurrence),
	status: row.status === 'resolved' ? 'resolved' : 'open', resolvedBy: String(row.resolved_by ?? ''), resolvedAt: iso(row.resolved_at),
	source: String(row.source ?? 'portal'), createdAt: iso(row.created_at),
});

/** "v3": how a version is named everywhere. */
export const versionName = (item: Pick<DocVersion, 'number'>) => `v${item.number}`;

// ---- Documents ----

/** Every document with its published and draft versions and open thread count (staff list). */
export async function listDocs(): Promise<DocSummary[]> {
	await dbReady();
	const sql = db();
	const [docs, versions, counts] = await Promise.all([
		sql`select * from documents order by audience, title`,
		sql`select * from document_versions where status in ('published', 'draft')`,
		sql`select e.document_id, count(*)::int as n from document_comments c join document_sections s on s.id = c.section_id join document_versions e on e.id = s.version_id
			where c.parent_id is null and c.status = 'open' and e.status = 'draft' group by e.document_id`,
	]);
	return docs.map((row) => {
		const id = String(row.id);
		const mine = versions.filter((item) => String(item.document_id) === id).map(version);
		return { ...doc(row), published: mine.find((item) => item.status === 'published') ?? null, draft: mine.find((item) => item.status === 'draft') ?? null, openComments: Number(counts.find((item) => String(item.document_id) === id)?.n ?? 0) };
	});
}

/** Published documents a reader may see: family documents, plus staff documents for staff. */
export async function listPublishedDocs(audiences: DocAudience[] = ['families']): Promise<(SchoolDoc & { version: DocVersion })[]> {
	await dbReady();
	const rows = await db()`
		select d.*, row_to_json(e) as version from documents d join document_versions e on e.document_id = d.id and e.status = 'published'
		where d.audience in ${db()(audiences)} order by d.title`;
	return rows.map((row) => ({ ...doc(row), version: version(row.version as Record<string, unknown>) }));
}

export async function docBySlug(slug: string): Promise<SchoolDoc | null> {
	await dbReady();
	const [row] = await db()`select * from documents where slug = ${String(slug ?? '').slice(0, 80)}`;
	return row ? doc(row) : null;
}

/** A new document starts as an empty draft, v1. */
export async function createDoc(input: { title: string; description?: string; audience: string; by: string }): Promise<Result<{ id: string; slug: string; versionId: string }>> {
	await dbReady();
	const title = clip(input.title, 160);
	if (!title) return { ok: false, error: 'Give the document a title.', fields: { title: 'Required' } };
	const audience: DocAudience = pageAudience(input.audience);
	return db().begin(async (tx) => {
		const sql = tx as unknown as Sql;
		const taken = new Set((await sql`select slug from documents`).map((row) => String(row.slug)));
		const base = slugify(title);
		let slug = base;
		for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
		const id = randomUUID(), versionId = randomUUID();
		await sql`insert into documents (id, slug, title, description, audience) values (${id}, ${slug}, ${title}, ${clip(input.description, 500)}, ${audience})`;
		await sql`insert into document_versions (id, document_id, version_number, status) values (${versionId}, ${id}, 1, 'draft')`;
		return { ok: true as const, id, slug, versionId };
	});
}

/** Rename a document or change who it's for (admins). */
export async function saveDocDetails(id: string, input: { title: string; description: string; audience: string }): Promise<Result> {
	await dbReady();
	const title = clip(input.title, 160);
	if (!title) return { ok: false, error: 'Give the document a title.', fields: { title: 'Required' } };
	const rows = await db()`update documents set title = ${title}, description = ${clip(input.description, 500)}, audience = ${pageAudience(input.audience)}, updated_at = now() where id = ${id} returning id`;
	return rows.length ? { ok: true } : { ok: false, error: 'That document is gone.' };
}

/** Change who can see a document (admins). A standing property: it never emails. */
export async function setDocAudience(id: string, audience: string): Promise<Result> {
	await dbReady();
	if (!UUID.test(id)) return { ok: false, error: 'That document is gone.' };
	const rows = await db()`update documents set audience = ${pageAudience(audience)}, updated_at = now() where id = ${id} returning id`;
	return rows.length ? { ok: true } : { ok: false, error: 'That document is gone.' };
}

// ---- Versions and sections ----

export async function docVersions(documentId: string): Promise<DocVersion[]> {
	await dbReady();
	const rows = await db()`select * from document_versions where document_id = ${documentId}
		order by case status when 'draft' then 0 when 'published' then 1 else 2 end, version_number desc`;
	return rows.map(version);
}

/** A version's sections in order, each with its open thread count. */
export async function docSections(versionId: string): Promise<DocSection[]> {
	await dbReady();
	if (!UUID.test(versionId)) return [];
	const rows = await db()`
		select s.*, (select count(*)::int from document_comments c where c.section_id = s.id and c.parent_id is null and c.status = 'open') as open_comments
		from document_sections s where s.version_id = ${versionId} order by s.sort_order, s.title`;
	return rows.map(section);
}

/**
 * What readers see: a document's published version and its sections. Readers (signed out,
 * families, everyone on /documents) never get comments: this doesn't touch document_comments
 * at all, not even to count them, and leaves out who edited each section.
 */
export async function publishedDoc(slug: string): Promise<{ doc: SchoolDoc; version: DocVersion; sections: DocSection[] } | null> {
	const found = await docBySlug(slug);
	if (!found) return null;
	const [row] = await db()`select * from document_versions where document_id = ${found.id} and status = 'published'`;
	if (!row) return null;
	const rows = await db()`select id, version_id, slug, title, sort_order, body_markdown, updated_at from document_sections where version_id = ${String(row.id)} order by sort_order, title`;
	return { doc: found, version: version(row), sections: rows.map((item) => ({ ...section(item), openComments: 0, updatedBy: '' })) };
}

/** Is this slug a published Public document? (Signed-out readers: nothing else gets through.) */
export async function publicDocExists(slug: string): Promise<boolean> {
	await dbReady();
	const [row] = await db()`select 1 from documents d join document_versions e on e.document_id = d.id and e.status = 'published'
		where d.slug = ${String(slug ?? '').slice(0, 80)} and d.audience = 'public'`;
	return Boolean(row);
}

// ---- Previous years ----
//
// Every publish archives the version it replaces, so a document's history is its archived
// versions that were once published (published_at set). Readers see the last one published per
// label ("2025–26 School Year"), newest first, read-only at /documents/<slug>/v/<number>, to the
// same audience as the document today. Drafts never show; nothing here reads comments.

const labelKey = (item: Pick<DocVersion, 'label' | 'number'>) => item.label.trim().toLowerCase() || `#${item.number}`;
const wasPublished = (item: Pick<DocVersion, 'status' | 'publishedAt'>) => item.status === 'archived' && Boolean(item.publishedAt);

/**
 * "Previous years": the last published version per label, newest first, leaving out the current
 * one's label (its latest is the current version). An unlabeled version stands on its own.
 */
export function previousYears(versions: DocVersion[], current: Pick<DocVersion, 'id' | 'label' | 'number'> | null): DocVersion[] {
	const seen = new Set(current ? [labelKey(current)] : []);
	const past = versions.filter((item) => wasPublished(item) && item.id !== current?.id)
		.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || b.number - a.number);
	return past.filter((item) => {
		const key = labelKey(item);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** "2025–26" from "2025–26 School Year"; otherwise the label itself. */
export function versionYear(label: string): string {
	const match = /\b(\d{4}\s*[–-]\s*\d{2}(?:\d{2})?)\b/.exec(label);
	return match ? match[1].replace(/\s*[–-]\s*/, '–') : label.trim();
}

/** The banner on a previous version: "This is the 2025–26 handbook." (a handbook), "This is the 2025–26 Visitor Policy." */
export function pastVersionNote(title: string, item: Pick<DocVersion, 'label' | 'number'>): string {
	const name = /handbook/i.test(title) ? 'handbook' : title.trim();
	const year = versionYear(item.label);
	return year ? `This is the ${year} ${name}.` : `This is version ${item.number} of the ${name}.`;
}

/** A document's previous years for its reader (see previousYears). Empty without a published version. */
export async function docPreviousYears(documentId: string): Promise<DocVersion[]> {
	await dbReady();
	if (!UUID.test(documentId)) return [];
	const rows = await db()`select * from document_versions where document_id = ${documentId} and status in ('published', 'archived') and published_at is not null`;
	const all = rows.map(version);
	const current = all.find((item) => item.status === 'published');
	return current ? previousYears(all, current) : [];
}

/**
 * A previous version as readers see it (/documents/<slug>/v/<number>): an archived version that was
 * once published, while the document still has a published version to point back to. Never a
 * draft; never comments (same columns as publishedDoc).
 */
export async function pastDoc(slug: string, number: number): Promise<{ doc: SchoolDoc; version: DocVersion; current: DocVersion; sections: DocSection[] } | null> {
	if (!Number.isInteger(number) || number < 1) return null;
	const found = await docBySlug(slug);
	if (!found) return null;
	const rows = await db()`select * from document_versions where document_id = ${found.id}
		and ((status = 'archived' and published_at is not null and version_number = ${number}) or status = 'published')`;
	const current = rows.map(version).find((item) => item.status === 'published');
	const past = rows.map(version).find((item) => wasPublished(item) && item.number === number);
	if (!current || !past) return null;
	const sections = await db()`select id, version_id, slug, title, sort_order, body_markdown, updated_at from document_sections where version_id = ${past.id} order by sort_order, title`;
	return { doc: found, version: past, current, sections: sections.map((item) => ({ ...section(item), openComments: 0, updatedBy: '' })) };
}

/** Is this a previous version of a published Public document? (Signed-out readers only.) */
export async function publicPastDocExists(slug: string, number: number): Promise<boolean> {
	await dbReady();
	if (!Number.isInteger(number) || number < 1) return false;
	const [row] = await db()`select 1 from documents d
		join document_versions e on e.document_id = d.id and e.status = 'published'
		join document_versions p on p.document_id = d.id and p.status = 'archived' and p.published_at is not null and p.version_number = ${number}
		where d.slug = ${String(slug ?? '').slice(0, 80)} and d.audience = 'public'`;
	return Boolean(row);
}

/** The published section with this slug, to compare a draft section against. */
export async function publishedDocSection(documentId: string, slug: string): Promise<DocSection | null> {
	await dbReady();
	const [row] = await db()`select s.* from document_sections s join document_versions e on e.id = s.version_id where e.document_id = ${documentId} and e.status = 'published' and s.slug = ${slug}`;
	return row ? section(row) : null;
}

/** Sections a draft changed against the published version, matched by slug. */
export type DocChange = { slug: string; title: string; kind: 'added' | 'changed' | 'removed' };
export async function docChanges(draftId: string): Promise<DocChange[]> {
	await dbReady();
	const [row] = await db()`select p.id from document_versions d join document_versions p on p.document_id = d.document_id and p.status = 'published' where d.id = ${draftId}`;
	if (!row) return [];
	const [draft, live] = await Promise.all([docSections(draftId), docSections(String(row.id))]);
	const bySlug = new Map(live.map((item) => [item.slug, item]));
	const changes: DocChange[] = [];
	for (const item of draft) {
		const before = bySlug.get(item.slug);
		if (!before) changes.push({ slug: item.slug, title: item.title, kind: 'added' });
		else if (before.body !== item.body || before.title !== item.title) changes.push({ slug: item.slug, title: item.title, kind: 'changed' });
		bySlug.delete(item.slug);
	}
	for (const item of bySlug.values()) changes.push({ slug: item.slug, title: item.title, kind: 'removed' });
	return changes;
}

const lockDoc = (sql: Sql, documentId: string) => sql`select id from documents where id = ${documentId} for update`;

/**
 * Start a new draft of a document (the next version number): a copy of its published
 * version's sections, or empty when nothing is published. Any cadence: as often as needed.
 */
export async function startDocDraft(documentId: string, by: string): Promise<Result<{ id: string }>> {
	await dbReady();
	return db().begin(async (tx) => {
		const sql = tx as unknown as Sql;
		if (!(await lockDoc(sql, documentId)).length) return { ok: false as const, error: 'That document is gone.' };
		const [draft] = await sql`select id from document_versions where document_id = ${documentId} and status = 'draft'`;
		if (draft) return { ok: false as const, error: 'There’s already a draft. Publish or delete it first.' };
		const [live] = await sql`select * from document_versions where document_id = ${documentId} and status = 'published'`;
		const [next] = await sql`select coalesce(max(version_number), 0) + 1 as n from document_versions where document_id = ${documentId}`;
		const id = randomUUID();
		await sql`insert into document_versions (id, document_id, version_number, status, created_from_version_id) values (${id}, ${documentId}, ${Number(next.n)}, 'draft', ${live ? String(live.id) : null})`;
		if (live) await sql`
			insert into document_sections (id, version_id, slug, title, sort_order, body_markdown, updated_by)
			select gen_random_uuid(), ${id}, slug, title, sort_order, body_markdown, ${by} from document_sections where version_id = ${String(live.id)}`;
		return { ok: true as const, id };
	});
}

/** Throw away a draft version (and its comments). Only drafts can be deleted. */
export async function deleteDocDraft(versionId: string): Promise<Result> {
	await dbReady();
	if (!UUID.test(versionId)) return { ok: false, error: 'Only a draft can be deleted.' };
	const rows = await db()`delete from document_versions where id = ${versionId} and status = 'draft' returning id`;
	return rows.length ? { ok: true } : { ok: false, error: 'Only a draft can be deleted.' };
}

/** Set or clear a version's optional label (any status; e.g. "2026–27 School Year"). */
export async function setDocVersionLabel(versionId: string, label: string): Promise<Result> {
	await dbReady();
	if (!UUID.test(versionId)) return { ok: false, error: 'That version is gone.' };
	const rows = await db()`update document_versions set label = ${clip(label, 80)}, updated_at = now() where id = ${versionId} returning id`;
	return rows.length ? { ok: true } : { ok: false, error: 'That version is gone.' };
}

/**
 * Publish a draft: the document's published version is archived and the draft goes
 * live, in one transaction. No emails or notifications. Open comments don't block it.
 */
export async function publishDocVersion(versionId: string, by: string): Promise<Result<{ archivedId: string }>> {
	await dbReady();
	if (!UUID.test(versionId)) return { ok: false, error: 'Only a draft can be published.' };
	return db().begin(async (tx) => {
		const sql = tx as unknown as Sql;
		const [target] = await sql`select document_id from document_versions where id = ${versionId}`;
		if (!target) return { ok: false as const, error: 'Only a draft can be published.' };
		await lockDoc(sql, String(target.document_id));
		const [draft] = await sql`select id from document_versions where id = ${versionId} and status = 'draft'`;
		if (!draft) return { ok: false as const, error: 'Only a draft can be published.' };
		const [count] = await sql`select count(*)::int as n from document_sections where version_id = ${versionId}`;
		if (!Number(count.n)) return { ok: false as const, error: 'Add at least one section before publishing.' };
		const archived = await sql`update document_versions set status = 'archived', updated_at = now() where document_id = ${String(target.document_id)} and status = 'published' returning id`;
		await sql`update document_versions set status = 'published', published_at = now(), published_by = ${by}, updated_at = now() where id = ${versionId}`;
		await sql`update documents set updated_at = now() where id = ${String(target.document_id)}`;
		return { ok: true as const, archivedId: archived[0] ? String(archived[0].id) : '' };
	});
}

async function draftSection(sql: Sql, sectionId: string) {
	if (!UUID.test(sectionId)) return null;
	const [row] = await sql`select s.id, s.version_id, s.slug from document_sections s join document_versions e on e.id = s.version_id where s.id = ${sectionId} and e.status = 'draft'`;
	return row ?? null;
}

/** Add or edit a section of a draft. A new section's slug comes from its title and stays put. */
export async function saveDocSection(input: { versionId: string; id?: string; title: string; body: string; by: string }): Promise<Result<{ id: string; slug: string }>> {
	await dbReady();
	const title = clip(input.title, 160), body = String(input.body ?? '').replace(/\r\n?/g, '\n').slice(0, 100_000);
	if (!title) return { ok: false, error: 'Give the section a title.', fields: { title: 'Required' } };
	if (!UUID.test(input.versionId)) return { ok: false, error: 'Only a draft can be edited.' };
	const sql = db();
	const [draft] = await sql`select id from document_versions where id = ${input.versionId} and status = 'draft'`;
	if (!draft) return { ok: false, error: 'Only a draft can be edited.' };
	if (input.id) {
		const current = await draftSection(sql, input.id);
		if (!current || String(current.version_id) !== input.versionId) return { ok: false, error: 'That section is no longer in the draft.' };
		await sql`update document_sections set title = ${title}, body_markdown = ${body}, updated_at = now(), updated_by = ${input.by} where id = ${input.id}`;
		return { ok: true, id: input.id, slug: String(current.slug) };
	}
	const taken = new Set((await sql`select slug from document_sections where version_id = ${input.versionId}`).map((row) => String(row.slug)));
	const base = slugify(title);
	let slug = base;
	for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
	const id = randomUUID();
	await sql`insert into document_sections (id, version_id, slug, title, sort_order, body_markdown, updated_by)
		values (${id}, ${input.versionId}, ${slug}, ${title}, (select coalesce(max(sort_order), 0) + 1 from document_sections where version_id = ${input.versionId}), ${body}, ${input.by})`;
	return { ok: true, id, slug };
}

/** Move a draft section up or down one place. */
export async function moveDocSection(id: string, direction: 'up' | 'down'): Promise<Result> {
	await dbReady();
	return db().begin(async (tx) => {
		const sql = tx as unknown as Sql;
		const current = await draftSection(sql, id);
		if (!current) return { ok: false as const, error: 'Only a draft section can be moved.' };
		const rows = await sql`select id from document_sections where version_id = ${String(current.version_id)} order by sort_order, title for update`;
		const ids = rows.map((row) => String(row.id));
		const at = ids.indexOf(id), to = direction === 'up' ? at - 1 : at + 1;
		if (to < 0 || to >= ids.length) return { ok: true as const };
		[ids[at], ids[to]] = [ids[to], ids[at]];
		for (const [index, sectionId] of ids.entries()) await sql`update document_sections set sort_order = ${index + 1} where id = ${sectionId}`;
		return { ok: true as const };
	});
}

/** Remove a section from a draft (its comments go with it). */
export async function deleteDocSection(id: string): Promise<Result> {
	await dbReady();
	const current = await draftSection(db(), id);
	if (!current) return { ok: false, error: 'Only a draft section can be deleted.' };
	await db()`delete from document_sections where id = ${id}`;
	return { ok: true };
}

// ---- Comments ----

/** Threads with their replies, for one version, in document order then by position in the section. */
export async function docThreads(versionId: string, status: 'open' | 'resolved' | 'all' = 'all'): Promise<DocThread[]> {
	await dbReady();
	if (!UUID.test(versionId)) return [];
	const rows = await db()`
		select c.*, s.title as section_title, s.slug as section_slug, s.sort_order, s.body_markdown
		from document_comments c join document_sections s on s.id = c.section_id
		where s.version_id = ${versionId}
		order by s.sort_order, c.created_at`;
	const texts = new Map<string, string>();
	const threads = new Map<string, DocThread & { at: number }>();
	for (const row of rows) {
		if (row.parent_id) continue;
		const sectionId = String(row.section_id);
		if (!texts.has(sectionId)) texts.set(sectionId, docPlainText(String(row.body_markdown ?? '')));
		const item = comment(row);
		const at = item.quote ? findQuote(texts.get(sectionId)!, item.quote, item.quoteOccurrence) : -1;
		threads.set(item.id, { ...item, replies: [], sectionTitle: String(row.section_title), sectionSlug: String(row.section_slug), sortOrder: Number(row.sort_order), anchored: at >= 0, at });
	}
	for (const row of rows) if (row.parent_id) threads.get(String(row.parent_id))?.replies.push(comment(row));
	return [...threads.values()]
		.filter((thread) => status === 'all' || thread.status === status)
		.sort((a, b) => a.sortOrder - b.sortOrder || a.at - b.at || a.createdAt.localeCompare(b.createdAt))
		.map(({ at, ...thread }) => thread);
}

/**
 * Comments live on drafts only. Published and archived versions are read-only: nothing
 * creates, replies to, resolves or reopens a comment on them. `null` when the version is a draft.
 */
export function commentLock(status: string | null | undefined): string | null {
	if (status === 'draft') return null;
	if (status === 'published') return 'Published versions are read-only. Comment on the open draft, or start a new draft.';
	if (status === 'archived') return 'Archived versions are read-only. Comment on the open draft, or start a new draft.';
	return 'That version is gone.';
}

/**
 * Start a thread on a section (anchored to a quoted passage and which occurrence of it),
 * or reply to one. Replying to a resolved thread reopens it. Drafts only (`commentLock`).
 */
export async function addDocComment(input: { sectionId: string; parentId?: string; body: string; quote?: string; occurrence?: number | null; author: DocAuthor }): Promise<Result<{ id: string; threadId: string }>> {
	await dbReady();
	const body = clip(input.body, 5000);
	if (!body) return { ok: false, error: 'Write a comment first.', fields: { body: 'Required' } };
	if (!UUID.test(input.sectionId)) return { ok: false, error: 'That section is gone.' };
	const sql = db();
	const [target] = await sql`select s.id, s.body_markdown, e.status from document_sections s join document_versions e on e.id = s.version_id where s.id = ${input.sectionId}`;
	if (!target) return { ok: false, error: 'That section is gone.' };
	const locked = commentLock(String(target.status));
	if (locked) return { ok: false, error: locked };
	let parentId: string | null = null;
	if (input.parentId) {
		const [parent] = UUID.test(input.parentId) ? await sql`select id from document_comments where id = ${input.parentId} and section_id = ${input.sectionId} and parent_id is null` : [];
		if (!parent) return { ok: false, error: 'That thread is gone.' };
		parentId = String(parent.id);
	}
	const quote = parentId ? '' : clip(input.quote, 1000).replace(/\s+/g, ' ');
	let occurrence: number | null = null;
	if (quote) {
		const found = quoteIndexes(docPlainText(String(target.body_markdown ?? '')), quote);
		if (!found.length) return { ok: false, error: 'That passage has changed. Select it again.' };
		const asked = input.occurrence == null ? NaN : Math.trunc(Number(input.occurrence));
		occurrence = asked >= 0 && asked < found.length ? asked : found.length === 1 ? 0 : null;
	}
	const id = randomUUID();
	await sql`insert into document_comments (id, section_id, parent_id, author_name, author_email, body, quote, quote_occurrence)
		values (${id}, ${input.sectionId}, ${parentId}, ${clip(input.author.name, 120)}, ${clip(input.author.email, 200).toLowerCase()}, ${body}, ${quote}, ${occurrence})`;
	if (parentId) await sql`update document_comments set status = 'open', resolved_by = '', resolved_at = null where id = ${parentId} and status = 'resolved'`;
	return { ok: true, id, threadId: parentId ?? id };
}

/** Resolve or reopen a thread. Drafts only (`commentLock`). */
export async function setDocThreadStatus(id: string, status: 'open' | 'resolved', by: string): Promise<Result> {
	await dbReady();
	if (!UUID.test(id)) return { ok: false, error: 'That thread can’t be changed.' };
	const [found] = await db()`select e.status from document_comments c join document_sections s on s.id = c.section_id join document_versions e on e.id = s.version_id where c.id = ${id} and c.parent_id is null`;
	if (!found) return { ok: false, error: 'That thread can’t be changed.' };
	const locked = commentLock(String(found.status));
	if (locked) return { ok: false, error: locked };
	const resolved = status === 'resolved';
	const rows = await db()`update document_comments c set status = ${status}, resolved_by = ${resolved ? by : ''}, resolved_at = ${resolved ? new Date() : null}
		from document_sections s join document_versions e on e.id = s.version_id
		where c.id = ${id} and c.parent_id is null and s.id = c.section_id and e.status = 'draft' returning c.id`;
	return rows.length ? { ok: true } : { ok: false, error: 'That thread can’t be changed.' };
}

/**
 * For import scripts (e.g. Google Doc comments): add a thread or reply keyed by an
 * external id, so running an import twice doesn't duplicate anything. The section is
 * found by slug in the given version, or in the document's draft. Drafts only, like every comment.
 */
export async function importDocComment(input: {
	documentSlug?: string; versionId?: string; sectionSlug: string; externalId: string; source?: string; parentExternalId?: string;
	authorName: string; authorEmail?: string; body: string; quote?: string; occurrence?: number | null; createdAt?: string; resolved?: boolean; resolvedBy?: string;
}): Promise<Result<{ id: string; created: boolean }>> {
	await dbReady();
	const sql = db();
	const source = input.source || 'import';
	const [target] = input.versionId
		? await sql`select s.id, e.status from document_sections s join document_versions e on e.id = s.version_id where s.version_id = ${input.versionId} and s.slug = ${input.sectionSlug}`
		: await sql`select s.id, e.status from document_sections s join document_versions e on e.id = s.version_id join documents d on d.id = e.document_id
			where d.slug = ${input.documentSlug ?? ''} and s.slug = ${input.sectionSlug} and e.status = 'draft'`;
	if (!target) return { ok: false, error: input.versionId ? `No section "${input.sectionSlug}" in that version.` : `No section "${input.sectionSlug}" in that document’s draft. Start a draft to import comments.` };
	const locked = commentLock(String(target.status));
	if (locked) return { ok: false, error: locked };
	const [existing] = await sql`select id from document_comments where source = ${source} and external_id = ${input.externalId}`;
	if (existing) return { ok: true, id: String(existing.id), created: false };
	let parentId: string | null = null;
	if (input.parentExternalId) {
		const [parent] = await sql`select id from document_comments where source = ${source} and external_id = ${input.parentExternalId}`;
		if (!parent) return { ok: false, error: 'Import the thread before its replies.' };
		parentId = String(parent.id);
	}
	const id = randomUUID();
	const resolved = !parentId && Boolean(input.resolved);
	const at = input.createdAt ?? new Date().toISOString();
	await sql`insert into document_comments (id, section_id, parent_id, author_name, author_email, body, quote, quote_occurrence, status, resolved_by, resolved_at, source, external_id, created_at)
		values (${id}, ${String(target.id)}, ${parentId}, ${clip(input.authorName, 120)}, ${clip(input.authorEmail, 200).toLowerCase()}, ${String(input.body ?? '').trim()},
			${parentId ? '' : clip(input.quote, 1000).replace(/\s+/g, ' ')}, ${parentId || input.occurrence == null ? null : input.occurrence},
			${resolved ? 'resolved' : 'open'}, ${resolved ? clip(input.resolvedBy, 200) : ''}, ${resolved ? at : null}, ${source}, ${input.externalId}, ${at})`;
	return { ok: true, id, created: true };
}
