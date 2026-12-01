import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

// School documents (handbook, policies, procedures): safe Markdown, one yearly lifecycle
// per document, comments anchored to passages, idempotent imports, and who can do what.
const dbtest = (name, fn) => test(name, { skip: !process.env.DATABASE_URL }, fn);
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const school = () => import('@tca/school');

test('document Markdown renders a safe subset', async () => {
	const { renderMarkdown } = await school();
	const html = renderMarkdown('# Rules <b>now</b>\n\nHi **there** _you_ <script>alert(1)</script> [ok](https://x.org) [bad](javascript:alert(1)) <img src=x onerror=alert(1)>\n\n- one\n- two\n\n1. first\n\n> quoted');
	assert.match(html, /<h3>Rules &lt;b&gt;now&lt;\/b&gt;<\/h3>/);
	assert.match(html, /<strong>there<\/strong> <em>you<\/em>/);
	assert.doesNotMatch(html, /<script|<img|javascript:|onerror="/i, 'no raw HTML or script links survive');
	assert.match(html, /<a href="https:\/\/x.org" target="_blank" rel="noopener">ok<\/a>/);
	assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
	assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/);
	assert.doesNotMatch(renderMarkdown('[x](https://a.org/-_b_-)'), /<em>/, 'emphasis never lands inside a link');
});

test('diffs and quote anchoring use the rendered text', async () => {
	const { diffHtml, slugify, docPlainText, findQuote, quoteIndexes } = await school();
	assert.equal(diffHtml('Doors open at 7:45 am.', 'Doors open at 7:30 am.'), 'Doors open at <del>7:45</del><ins>7:30</ins> am.');
	assert.equal(slugify('Uniform & Dress Code'), 'uniform-and-dress-code');
	const text = docPlainText('Call **the office**.\n\n- Tell the office\n- early');
	assert.equal(text, 'Call the office. Tell the officeearly', 'tags drop out exactly as in the browser (no space between list items)');
	assert.deepEqual(quoteIndexes(text, 'the  office'), [5, 22], 'whitespace is collapsed before matching');
	assert.equal(findQuote(text, 'the office', 1), 22, 'the stored occurrence picks the match');
	assert.equal(findQuote(text, 'the office', null), -1, 'an ambiguous quote without an occurrence is unanchored');
	assert.equal(findQuote(text, 'Call the', null), 0, 'a unique quote anchors without an occurrence');
	assert.equal(findQuote(text, 'nowhere', 0), -1);
});

async function fresh(t) {
	const { db, dbReady } = await school();
	await dbReady();
	await db()`delete from documents`;
	t.after(async () => { await db()`delete from documents`; });
	return db();
}

dbtest('every document has the same lifecycle: draft, publish, next year’s draft cloned, previous archived', async (t) => {
	const sql = await fresh(t);
	const { createDoc, startDocDraft, publishDocEdition, saveDocSection, docSections, docChanges, publishedDoc, docEditions, deleteDocDraft, moveDocSection, deleteDocSection, listDocs, listPublishedDocs } = await school();
	const handbook = await createDoc({ title: 'Family Handbook', audience: 'families', by: 'a' }, '2026-09-01');
	const trips = await createDoc({ title: 'Field Trip Policy', audience: 'families', by: 'a' }, '2026-09-01');
	const staff = await createDoc({ title: 'Staff Procedures', audience: 'staff', by: 'a' }, '2026-09-01');
	assert.ok(handbook.ok && trips.ok && staff.ok);
	assert.equal(handbook.slug, 'family-handbook');
	assert.equal((await createDoc({ title: 'Family Handbook', audience: 'families', by: 'a' })).slug, 'family-handbook-2', 'slugs stay unique');
	assert.equal((await startDocDraft(handbook.id, 'a')).ok, false, 'a new document starts with its draft; only one draft at a time');
	assert.equal((await publishDocEdition(handbook.editionId, 'a')).ok, false, 'an empty draft can’t be published');

	for (const doc of [handbook, trips, staff]) {
		const a = await saveDocSection({ editionId: doc.editionId, title: 'Attendance & Schedule', body: 'Doors open at 7:45 am.', by: 'a' });
		const b = await saveDocSection({ editionId: doc.editionId, title: 'Uniform', body: 'Navy pants.', by: 'a' });
		assert.ok(a.ok && b.ok); assert.equal(a.slug, 'attendance-and-schedule');
		assert.ok((await publishDocEdition(doc.editionId, 'admin@example.com')).ok, 'each document publishes on its own');
	}
	const [row] = await sql`select title, school_year, status from document_editions where id = ${handbook.editionId}`;
	assert.deepEqual([row.title, row.school_year, row.status], ['2026–27', '2026–27', 'published']);
	const [first] = await docSections(handbook.editionId);
	assert.equal((await saveDocSection({ editionId: handbook.editionId, id: first.id, title: 'X', body: 'Y', by: 'x' })).ok, false, 'published text is frozen');
	assert.equal((await moveDocSection(first.id, 'down')).ok, false);
	assert.equal((await deleteDocSection(first.id)).ok, false);

	const next = await startDocDraft(handbook.id, 'a');
	assert.ok(next.ok);
	const draft = await docSections(next.id);
	assert.deepEqual(draft.map((item) => [item.slug, item.body]), [['attendance-and-schedule', 'Doors open at 7:45 am.'], ['uniform', 'Navy pants.']], 'the draft copies every section');
	const [draftRow] = await sql`select school_year, created_from_edition_id from document_editions where id = ${next.id}`;
	assert.deepEqual([draftRow.school_year, String(draftRow.created_from_edition_id)], ['2027–28', handbook.editionId]);
	assert.ok((await saveDocSection({ editionId: next.id, id: draft[0].id, title: draft[0].title, body: 'Doors open at 7:30 am.', by: 'a' })).ok);
	assert.ok((await moveDocSection(draft[0].id, 'down')).ok);
	assert.ok((await saveDocSection({ editionId: next.id, title: 'Technology', body: 'Phones off.', by: 'a' })).ok);
	assert.deepEqual((await docChanges(next.id)).map((item) => `${item.slug}:${item.kind}`).sort(), ['attendance-and-schedule:changed', 'technology:added']);
	assert.equal((await publishedDoc('family-handbook')).sections[0].body, 'Doors open at 7:45 am.', 'readers never see the draft');
	const summary = (await listDocs()).find((doc) => doc.id === handbook.id);
	assert.equal(summary.published.id, handbook.editionId); assert.equal(summary.draft.id, next.id);
	// Drafting the handbook leaves the field trip policy alone.
	assert.equal((await startDocDraft(handbook.id, 'a')).ok, false);
	const tripsDraft = await startDocDraft(trips.id, 'a');
	assert.ok(tripsDraft.ok, 'another document can have its own draft at the same time');
	assert.ok((await deleteDocDraft(tripsDraft.id)).ok);

	const live = await publishDocEdition(next.id, 'admin@example.com');
	assert.ok(live.ok); assert.equal(live.archivedId, handbook.editionId);
	assert.deepEqual((await docEditions(handbook.id)).map((item) => item.status), ['published', 'archived']);
	assert.equal((await publishedDoc('field-trip-policy')).edition.id, trips.editionId, 'publishing one document doesn’t touch another');
	assert.equal((await publishDocEdition(handbook.editionId, 'a')).ok, false, 'an archived edition can’t be republished');
	assert.equal((await deleteDocDraft(next.id)).ok, false, 'only drafts can be deleted');
	await assert.rejects(sql`insert into document_editions (id, document_id, status) values (gen_random_uuid(), ${handbook.id}, 'published')`, 'one published edition per document');
	assert.deepEqual((await listPublishedDocs(['families'])).map((doc) => doc.slug), ['family-handbook', 'field-trip-policy'], 'families never list staff documents');
	assert.deepEqual((await listPublishedDocs(['families', 'staff'])).map((doc) => doc.slug).sort(), ['family-handbook', 'field-trip-policy', 'staff-procedures']);
	const [mail] = await sql`select count(*)::int as n from email_log where at > now() - interval '5 minutes' and template ilike '%document%'`;
	assert.equal(mail.n, 0, 'publishing emails no one');
});

dbtest('comments anchor to a passage, follow the text, and import idempotently', async (t) => {
	await fresh(t);
	const { createDoc, saveDocSection, publishDocEdition, startDocDraft, docSections, addDocComment, setDocThreadStatus, docThreads, importDocComment } = await school();
	const doc = await createDoc({ title: 'Family Handbook', audience: 'families', by: 'a' }, '2026-09-01');
	await saveDocSection({ editionId: doc.editionId, title: 'Attendance', body: 'Call **the office** by 8:30.\n\n- Sign in at the office\n- Bring a note', by: 'a' });
	await publishDocEdition(doc.editionId, 'a');
	const draft = await startDocDraft(doc.id, 'a');
	const [section] = await docSections(draft.id);
	const [oldSection] = await docSections(doc.editionId);
	const author = { name: 'Claire Bennett', email: 'Staff@Example.com' };

	assert.equal((await addDocComment({ sectionId: section.id, body: '  ', author })).ok, false);
	assert.equal((await addDocComment({ sectionId: section.id, body: 'Hm', quote: 'not in the text', author })).ok, false, 'a quote must be in the section');
	const second = await addDocComment({ sectionId: section.id, body: 'Which office?', quote: 'the office', occurrence: 1, author });
	assert.ok(second.ok);
	const unique = await addDocComment({ sectionId: section.id, body: 'Earlier?', quote: 'by 8:30', occurrence: 7, author });
	assert.ok(unique.ok);
	let threads = await docThreads(draft.id);
	assert.deepEqual(threads.map((item) => [item.quote, item.quoteOccurrence, item.anchored]), [['by 8:30', 0, true], ['the office', 1, true]], 'ordered by position; a bad occurrence falls back to the only match');
	assert.equal(threads[1].authorEmail, 'staff@example.com');

	const reply = await addDocComment({ sectionId: section.id, parentId: second.id, body: 'The front office.', author: { name: 'Morgan Ellis', email: 'admin@example.com' } });
	assert.ok(reply.ok); assert.equal(reply.threadId, second.id);
	assert.equal((await docSections(draft.id))[0].openComments, 2, 'a reply isn’t its own thread');
	assert.ok((await setDocThreadStatus(second.id, 'resolved', 'admin@example.com')).ok);
	assert.equal((await docThreads(draft.id, 'open')).length, 1);
	assert.equal((await setDocThreadStatus(reply.id, 'resolved', 'x')).ok, false, 'status lives on the thread');
	await addDocComment({ sectionId: section.id, parentId: second.id, body: 'One more thing', author });
	assert.equal((await docThreads(draft.id, 'open')).length, 2, 'replying reopens a resolved thread');

	// Editing the passage away leaves the thread unanchored (shown at the section heading).
	await saveDocSection({ editionId: draft.id, id: section.id, title: 'Attendance', body: 'Email the front desk by 8:30.', by: 'a' });
	threads = await docThreads(draft.id);
	assert.deepEqual(threads.map((item) => [item.quote, item.anchored]), [['the office', false], ['by 8:30', true]], 'an unanchored thread sits at the top of its section');

	await publishDocEdition(draft.id, 'a');
	assert.equal((await addDocComment({ sectionId: oldSection.id, body: 'Late note', author })).ok, false, 'archived editions take no comments');

	const item = { documentSlug: 'family-handbook', sectionSlug: 'attendance', externalId: 'gdoc-1', source: 'gdoc', authorName: 'Reviewer', body: 'Imported', quote: 'front desk', createdAt: '2026-11-01T15:00:00Z', resolved: true, resolvedBy: 'Reviewer' };
	const first = await importDocComment(item);
	assert.ok(first.ok && first.created);
	const again = await importDocComment(item);
	assert.ok(again.ok && !again.created); assert.equal(again.id, first.id, 'importing twice doesn’t duplicate');
	assert.ok((await importDocComment({ ...item, externalId: 'gdoc-1-r1', parentExternalId: 'gdoc-1', body: 'Imported reply' })).ok);
	assert.equal((await importDocComment({ ...item, externalId: 'gdoc-2', sectionSlug: 'missing' })).ok, false);
	assert.equal((await importDocComment({ ...item, externalId: 'gdoc-3', parentExternalId: 'nope' })).ok, false, 'replies need their thread first');
	const imported = (await docThreads(draft.id, 'resolved')).find((row) => row.id === first.id);
	assert.equal(imported.replies.length, 1); assert.equal(imported.anchored, true); assert.equal(imported.createdAt.slice(0, 10), '2026-11-01');
});

test('only admins change documents; staff comment; families read published family documents', () => {
	const loader = read('portal/src/lib/pages/doc-review.ts');
	for (const action of ['start-draft', 'publish', 'delete-draft', 'save-section', 'move-section', 'delete-section']) {
		assert.match(loader, new RegExp(`'?${action}'?: async \\([^)]*\\) => \\{\\n\\t\\t\\tif \\(!admin\\) return needAdmin\\(\\);`), `${action} checks admin first`);
	}
	assert.match(loader, /status: 403/);
	assert.match(loader, /const editable = admin && edition\?\.status === 'draft'/, 'the editor opens only for admins on the draft');
	assert.match(loader, /editions0\.some\(\(item\) => item\.id === id\)/, 'actions only touch this document’s editions');
	const list = read('portal/src/pages/staff/documents/index.astro');
	assert.match(list, /'new-document': async \(form\) => \{\n\t\tif \(!admin\) return \{ error: 'Only admins can add documents\.', status: 403 \};/);
	const middleware = read('portal/src/middleware.ts');
	assert.match(middleware, /path === '\/staff' \|\| path\.startsWith\('\/staff\/'\)\) && !context\.locals\.roles\.includes\('staff'\) && !context\.locals\.roles\.includes\('admin'\)/, '/staff/documents is staff and admins only');
	const reader = read('portal/src/pages/documents/[slug].astro');
	assert.match(reader, /publishedDoc\(/);
	assert.match(reader, /found\.doc\.audience === 'staff' && !staff\)\) return new Response\(null, \{ status: 404 \}\)/, 'staff documents are hidden from families');
	assert.doesNotMatch(reader, /docThreads|docEditions|CommentRail/, 'readers never load drafts or comments');
	assert.match(read('portal/src/pages/documents/index.astro'), /listPublishedDocs\(\['families'\]\)/);
	assert.doesNotMatch(read('packages/school/src/school-docs.ts'), /sendEmail|sendTemplate|notifyStaff/, 'nothing in documents sends email');
});
