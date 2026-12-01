import { randomUUID } from 'node:crypto';
import { db, dbReady, type Sql } from './db.ts';
import type { Result } from './result.ts';
import { schoolYearOf, shiftSchoolYear } from './applications.ts';
import { chicagoToday } from './time.ts';
import { slugify } from './handbook-text.ts';

/**
 * The Family Handbook: one edition per school year, made of Markdown sections.
 * Families read the published edition. Staff comment on sections; admins edit the
 * draft and publish it, which archives the previous edition. Nothing here emails.
 */
export type HandbookStatus = 'draft' | 'published' | 'archived';
export type HandbookEdition = {
	id: string; title: string; schoolYear: string; status: HandbookStatus; createdFromId: string;
	publishedAt: string; publishedBy: string; createdAt: string; updatedAt: string;
};
export type HandbookSection = {
	id: string; editionId: string; slug: string; title: string; sortOrder: number; body: string;
	updatedAt: string; updatedBy: string; openComments: number;
};
export type HandbookComment = {
	id: string; sectionId: string; parentId: string; authorName: string; authorEmail: string; body: string; quote: string;
	status: 'open' | 'resolved'; resolvedBy: string; resolvedAt: string; source: string; createdAt: string;
};
export type HandbookThread = HandbookComment & { replies: HandbookComment[]; sectionTitle: string; sectionSlug: string };
export type HandbookAuthor = { name: string; email: string };

const iso = (value: unknown) => value instanceof Date ? value.toISOString() : value ? String(value) : '';
const edition = (row: Record<string, unknown>): HandbookEdition => ({
	id: String(row.id), title: String(row.title), schoolYear: String(row.school_year ?? ''), status: String(row.status) as HandbookStatus,
	createdFromId: row.created_from_edition_id ? String(row.created_from_edition_id) : '',
	publishedAt: iso(row.published_at), publishedBy: String(row.published_by ?? ''), createdAt: iso(row.created_at), updatedAt: iso(row.updated_at),
});
const section = (row: Record<string, unknown>): HandbookSection => ({
	id: String(row.id), editionId: String(row.edition_id), slug: String(row.slug), title: String(row.title), sortOrder: Number(row.sort_order ?? 0),
	body: String(row.body_markdown ?? ''), updatedAt: iso(row.updated_at), updatedBy: String(row.updated_by ?? ''), openComments: Number(row.open_comments ?? 0),
});
const comment = (row: Record<string, unknown>): HandbookComment => ({
	id: String(row.id), sectionId: String(row.section_id), parentId: row.parent_id ? String(row.parent_id) : '',
	authorName: String(row.author_name ?? ''), authorEmail: String(row.author_email ?? ''), body: String(row.body ?? ''), quote: String(row.quote ?? ''),
	status: row.status === 'resolved' ? 'resolved' : 'open', resolvedBy: String(row.resolved_by ?? ''), resolvedAt: iso(row.resolved_at),
	source: String(row.source ?? 'portal'), createdAt: iso(row.created_at),
});

/** "2026-27 Family Handbook" from a school year. */
export const handbookTitle = (schoolYear: string) => `${schoolYear.replace('-', '–')} Family Handbook`;

export async function listHandbookEditions(): Promise<HandbookEdition[]> {
	await dbReady();
	const rows = await db()`select * from handbook_editions order by case status when 'draft' then 0 when 'published' then 1 else 2 end, school_year desc, created_at desc`;
	return rows.map(edition);
}

export async function getHandbookEdition(id: string): Promise<HandbookEdition | null> {
	await dbReady();
	if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
	const [row] = await db()`select * from handbook_editions where id = ${id}`;
	return row ? edition(row) : null;
}

/** An edition's sections in order, each with its open thread count. */
export async function handbookSections(editionId: string): Promise<HandbookSection[]> {
	await dbReady();
	const rows = await db()`
		select s.*, (select count(*)::int from handbook_comments c where c.section_id = s.id and c.parent_id is null and c.status = 'open') as open_comments
		from handbook_sections s where s.edition_id = ${editionId} order by s.sort_order, s.title`;
	return rows.map(section);
}

/** What families read: the published edition and its sections (no comments). */
export async function publishedHandbook(): Promise<{ edition: HandbookEdition; sections: HandbookSection[] } | null> {
	await dbReady();
	const [row] = await db()`select * from handbook_editions where status = 'published'`;
	if (!row) return null;
	const sections = (await handbookSections(String(row.id))).map((item) => ({ ...item, openComments: 0, updatedBy: '' }));
	return { edition: edition(row), sections };
}

/** Threads with their replies: for one section, or every thread in an edition. */
export async function handbookThreads(scope: { sectionId: string } | { editionId: string }, status: 'open' | 'resolved' | 'all' = 'all'): Promise<HandbookThread[]> {
	await dbReady();
	const sql = db();
	const where = 'sectionId' in scope ? sql`s.id = ${scope.sectionId}` : sql`s.edition_id = ${scope.editionId}`;
	const rows = await sql`
		select c.*, s.title as section_title, s.slug as section_slug, s.sort_order
		from handbook_comments c join handbook_sections s on s.id = c.section_id
		where ${where}
		order by s.sort_order, c.created_at`;
	const threads = new Map<string, HandbookThread>();
	for (const row of rows) if (!row.parent_id) threads.set(String(row.id), { ...comment(row), replies: [], sectionTitle: String(row.section_title), sectionSlug: String(row.section_slug) });
	for (const row of rows) if (row.parent_id) threads.get(String(row.parent_id))?.replies.push(comment(row));
	return [...threads.values()].filter((thread) => status === 'all' || thread.status === status);
}

/** Sections the draft changed against the published edition, matched by slug. */
export type HandbookChange = { slug: string; title: string; kind: 'added' | 'changed' | 'removed' };
export async function handbookChanges(draftId: string): Promise<HandbookChange[]> {
	await dbReady();
	const [draft, live] = await Promise.all([
		handbookSections(draftId),
		db()`select id from handbook_editions where status = 'published'`.then(async ([row]) => row ? handbookSections(String(row.id)) : []),
	]);
	const bySlug = new Map(live.map((item) => [item.slug, item]));
	const changes: HandbookChange[] = [];
	for (const item of draft) {
		const before = bySlug.get(item.slug);
		if (!before) changes.push({ slug: item.slug, title: item.title, kind: 'added' });
		else if (before.body !== item.body || before.title !== item.title) changes.push({ slug: item.slug, title: item.title, kind: 'changed' });
		bySlug.delete(item.slug);
	}
	for (const item of bySlug.values()) changes.push({ slug: item.slug, title: item.title, kind: 'removed' });
	return changes;
}

/** The published section with this slug, to compare a draft section against. */
export async function publishedSectionBySlug(slug: string): Promise<HandbookSection | null> {
	await dbReady();
	const [row] = await db()`select s.* from handbook_sections s join handbook_editions e on e.id = s.edition_id where e.status = 'published' and s.slug = ${slug}`;
	return row ? section(row) : null;
}

const clip = (value: unknown, max: number) => String(value ?? '').trim().slice(0, max);

/**
 * Start next year's draft: copy the published edition's sections into a new draft.
 * With nothing published yet, the draft starts empty for this school year.
 */
export async function startHandbookDraft(by: string, today = chicagoToday()): Promise<Result<{ id: string }>> {
	await dbReady();
	return db().begin(async (tx) => {
		const sql = tx as unknown as Sql;
		await sql`select pg_advisory_xact_lock(1952670067, 41)`;
		const [draft] = await sql`select id from handbook_editions where status = 'draft'`;
		if (draft) return { ok: false as const, error: 'There’s already a draft edition. Publish or delete it first.' };
		const [live] = await sql`select * from handbook_editions where status = 'published'`;
		const year = live?.school_year ? shiftSchoolYear(String(live.school_year), 1) : schoolYearOf(today);
		const id = randomUUID();
		await sql`insert into handbook_editions (id, title, school_year, status, created_from_edition_id) values (${id}, ${handbookTitle(year)}, ${year}, 'draft', ${live ? String(live.id) : null})`;
		if (live) await sql`
			insert into handbook_sections (id, edition_id, slug, title, sort_order, body_markdown, updated_by)
			select gen_random_uuid(), ${id}, slug, title, sort_order, body_markdown, ${by} from handbook_sections where edition_id = ${String(live.id)}`;
		return { ok: true as const, id };
	});
}

/** Throw away a draft edition (and its comments). Only drafts can be deleted. */
export async function deleteHandbookDraft(id: string): Promise<Result> {
	await dbReady();
	const rows = await db()`delete from handbook_editions where id = ${id} and status = 'draft' returning id`;
	return rows.length ? { ok: true } : { ok: false, error: 'Only a draft edition can be deleted.' };
}

export async function renameHandbookDraft(id: string, input: { title: string; schoolYear: string }): Promise<Result> {
	await dbReady();
	const title = clip(input.title, 120), schoolYear = clip(input.schoolYear, 20);
	if (!title) return { ok: false, error: 'Give the edition a title.', fields: { title: 'Required' } };
	const rows = await db()`update handbook_editions set title = ${title}, school_year = ${schoolYear}, updated_at = now() where id = ${id} and status = 'draft' returning id`;
	return rows.length ? { ok: true } : { ok: false, error: 'Only a draft edition can be renamed.' };
}

/**
 * Publish a draft: the current published edition is archived and the draft goes live,
 * in one transaction. No emails or notifications. Open comments don't block it.
 */
export async function publishHandbookEdition(id: string, by: string): Promise<Result<{ archivedId: string }>> {
	await dbReady();
	return db().begin(async (tx) => {
		const sql = tx as unknown as Sql;
		await sql`select pg_advisory_xact_lock(1952670067, 41)`;
		const [draft] = await sql`select id from handbook_editions where id = ${id} and status = 'draft' for update`;
		if (!draft) return { ok: false as const, error: 'Only the draft edition can be published.' };
		const [count] = await sql`select count(*)::int as n from handbook_sections where edition_id = ${id}`;
		if (!Number(count.n)) return { ok: false as const, error: 'Add at least one section before publishing.' };
		const archived = await sql`update handbook_editions set status = 'archived', updated_at = now() where status = 'published' returning id`;
		await sql`update handbook_editions set status = 'published', published_at = now(), published_by = ${by}, updated_at = now() where id = ${id}`;
		return { ok: true as const, archivedId: archived[0] ? String(archived[0].id) : '' };
	});
}

async function draftSection(sql: Sql, sectionId: string) {
	const [row] = await sql`select s.id, s.edition_id, s.slug, s.sort_order from handbook_sections s join handbook_editions e on e.id = s.edition_id where s.id = ${sectionId} and e.status = 'draft'`;
	return row ?? null;
}

/** Add or edit a section of the draft. A new section's slug comes from its title and stays put afterwards. */
export async function saveHandbookSection(input: { editionId: string; id?: string; title: string; body: string; by: string }): Promise<Result<{ id: string; slug: string }>> {
	await dbReady();
	const title = clip(input.title, 160), body = String(input.body ?? '').replace(/\r\n?/g, '\n').slice(0, 100_000);
	if (!title) return { ok: false, error: 'Give the section a title.', fields: { title: 'Required' } };
	const sql = db();
	const [draft] = await sql`select id from handbook_editions where id = ${input.editionId} and status = 'draft'`;
	if (!draft) return { ok: false, error: 'Only a draft edition can be edited.' };
	if (input.id) {
		const current = await draftSection(sql, input.id);
		if (!current || String(current.edition_id) !== input.editionId) return { ok: false, error: 'That section is no longer in the draft.' };
		await sql`update handbook_sections set title = ${title}, body_markdown = ${body}, updated_at = now(), updated_by = ${input.by} where id = ${input.id}`;
		return { ok: true, id: input.id, slug: String(current.slug) };
	}
	const taken = new Set((await sql`select slug from handbook_sections where edition_id = ${input.editionId}`).map((row) => String(row.slug)));
	const base = slugify(title);
	let slug = base;
	for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
	const id = randomUUID();
	await sql`insert into handbook_sections (id, edition_id, slug, title, sort_order, body_markdown, updated_by)
		values (${id}, ${input.editionId}, ${slug}, ${title}, (select coalesce(max(sort_order), 0) + 1 from handbook_sections where edition_id = ${input.editionId}), ${body}, ${input.by})`;
	return { ok: true, id, slug };
}

/** Move a draft section up or down one place. */
export async function moveHandbookSection(id: string, direction: 'up' | 'down'): Promise<Result> {
	await dbReady();
	return db().begin(async (tx) => {
		const sql = tx as unknown as Sql;
		const current = await draftSection(sql, id);
		if (!current) return { ok: false as const, error: 'Only a draft section can be moved.' };
		const rows = await sql`select id from handbook_sections where edition_id = ${String(current.edition_id)} order by sort_order, title for update`;
		const ids = rows.map((row) => String(row.id));
		const at = ids.indexOf(id), to = direction === 'up' ? at - 1 : at + 1;
		if (to < 0 || to >= ids.length) return { ok: true as const };
		[ids[at], ids[to]] = [ids[to], ids[at]];
		for (const [index, sectionId] of ids.entries()) await sql`update handbook_sections set sort_order = ${index + 1} where id = ${sectionId}`;
		return { ok: true as const };
	});
}

/** Remove a section from the draft (its comments go with it). */
export async function deleteHandbookSection(id: string): Promise<Result> {
	await dbReady();
	const current = await draftSection(db(), id);
	if (!current) return { ok: false, error: 'Only a draft section can be deleted.' };
	await db()`delete from handbook_sections where id = ${id}`;
	return { ok: true };
}

/** Start a thread on a section, or reply to one. Replying to a resolved thread reopens it. */
export async function addHandbookComment(input: { sectionId: string; parentId?: string; body: string; quote?: string; author: HandbookAuthor }): Promise<Result<{ id: string; threadId: string }>> {
	await dbReady();
	const body = clip(input.body, 5000);
	if (!body) return { ok: false, error: 'Write a comment first.', fields: { body: 'Required' } };
	const sql = db();
	const [target] = await sql`select s.id from handbook_sections s join handbook_editions e on e.id = s.edition_id where s.id = ${input.sectionId} and e.status <> 'archived'`;
	if (!target) return { ok: false, error: 'Archived editions are read-only.' };
	let parentId: string | null = null;
	if (input.parentId) {
		const [parent] = await sql`select id from handbook_comments where id = ${input.parentId} and section_id = ${input.sectionId} and parent_id is null`;
		if (!parent) return { ok: false, error: 'That thread is gone.' };
		parentId = String(parent.id);
	}
	const id = randomUUID();
	await sql`insert into handbook_comments (id, section_id, parent_id, author_name, author_email, body, quote)
		values (${id}, ${input.sectionId}, ${parentId}, ${clip(input.author.name, 120)}, ${clip(input.author.email, 200).toLowerCase()}, ${body}, ${parentId ? '' : clip(input.quote, 1000)})`;
	if (parentId) await sql`update handbook_comments set status = 'open', resolved_by = '', resolved_at = null where id = ${parentId} and status = 'resolved'`;
	return { ok: true, id, threadId: parentId ?? id };
}

/** Resolve or reopen a thread. */
export async function setHandbookThreadStatus(id: string, status: 'open' | 'resolved', by: string): Promise<Result> {
	await dbReady();
	const rows = status === 'resolved'
		? await db()`update handbook_comments c set status = 'resolved', resolved_by = ${by}, resolved_at = now() from handbook_sections s join handbook_editions e on e.id = s.edition_id
			where c.id = ${id} and c.parent_id is null and s.id = c.section_id and e.status <> 'archived' returning c.id`
		: await db()`update handbook_comments c set status = 'open', resolved_by = '', resolved_at = null from handbook_sections s join handbook_editions e on e.id = s.edition_id
			where c.id = ${id} and c.parent_id is null and s.id = c.section_id and e.status <> 'archived' returning c.id`;
	return rows.length ? { ok: true } : { ok: false, error: 'That thread can’t be changed.' };
}

/**
 * For import scripts (e.g. Google Doc comments): add a thread or reply keyed by an external
 * id, so running the import twice doesn't duplicate it. Section by slug within the edition.
 */
export async function importHandbookComment(input: {
	editionId: string; sectionSlug: string; externalId: string; source?: string; parentExternalId?: string;
	authorName: string; authorEmail?: string; body: string; quote?: string; createdAt?: string; resolved?: boolean; resolvedBy?: string;
}): Promise<Result<{ id: string; created: boolean }>> {
	await dbReady();
	const sql = db();
	const source = input.source || 'import';
	const [target] = await sql`select id from handbook_sections where edition_id = ${input.editionId} and slug = ${input.sectionSlug}`;
	if (!target) return { ok: false, error: `No section "${input.sectionSlug}" in that edition.` };
	const [existing] = await sql`select id from handbook_comments where source = ${source} and external_id = ${input.externalId}`;
	if (existing) return { ok: true, id: String(existing.id), created: false };
	let parentId: string | null = null;
	if (input.parentExternalId) {
		const [parent] = await sql`select id from handbook_comments where source = ${source} and external_id = ${input.parentExternalId}`;
		if (!parent) return { ok: false, error: 'Import the thread before its replies.' };
		parentId = String(parent.id);
	}
	const id = randomUUID();
	const resolved = !parentId && input.resolved;
	await sql`insert into handbook_comments (id, section_id, parent_id, author_name, author_email, body, quote, status, resolved_by, resolved_at, source, external_id, created_at)
		values (${id}, ${String(target.id)}, ${parentId}, ${clip(input.authorName, 120)}, ${clip(input.authorEmail, 200).toLowerCase()}, ${String(input.body ?? '').trim()}, ${clip(input.quote, 1000)},
			${resolved ? 'resolved' : 'open'}, ${resolved ? clip(input.resolvedBy, 200) : ''}, ${resolved ? input.createdAt ?? new Date().toISOString() : null}, ${source}, ${input.externalId}, ${input.createdAt ?? new Date().toISOString()})`;
	return { ok: true, id, created: true };
}
