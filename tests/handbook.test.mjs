import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

// Family Handbook: safe Markdown, the yearly draft → publish flow, comments, import, and who can do what.
const dbtest = (name, fn) => test(name, { skip: !process.env.DATABASE_URL }, fn);
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const school = () => import('@tca/school');

test('handbook Markdown renders a safe subset', async () => {
	const { renderMarkdown } = await school();
	const html = renderMarkdown('# Rules <b>now</b>\n\nHi **there** _you_ <script>alert(1)</script> [ok](https://x.org) [bad](javascript:alert(1)) <img src=x onerror=alert(1)>\n\n- one\n- two\n\n1. first\n\n> quoted');
	assert.match(html, /<h3>Rules &lt;b&gt;now&lt;\/b&gt;<\/h3>/);
	assert.match(html, /<strong>there<\/strong> <em>you<\/em>/);
	assert.doesNotMatch(html, /<script|<img|javascript:|onerror="/i, 'no raw HTML or script links survive');
	assert.match(html, /<a href="https:\/\/x.org" target="_blank" rel="noopener">ok<\/a>/);
	assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
	assert.match(html, /<ol><li>first<\/li><\/ol>/);
	assert.match(html, /<blockquote><p>quoted<\/p><\/blockquote>/);
	assert.doesNotMatch(renderMarkdown('[x](https://a.org/-_b_-)'), /<em>/, 'emphasis never lands inside a link');
});

test('the section diff marks added and removed words', async () => {
	const { diffHtml, diffText, slugify } = await school();
	assert.equal(diffHtml('Doors open at 7:45 am.', 'Doors open at 7:30 am.'), 'Doors open at <del>7:45</del><ins>7:30</ins> am.');
	assert.deepEqual(diffText('same', 'same'), [{ kind: 'same', text: 'same' }]);
	assert.equal(diffHtml('<b>', '<i>'), '<del>&lt;b&gt;</del><ins>&lt;i&gt;</ins>');
	assert.equal(slugify('Uniform & Dress Code'), 'uniform-and-dress-code');
});

dbtest('a new draft clones the published edition; publishing archives the old one and keeps one of each', async (t) => {
	const { db, dbReady, startHandbookDraft, publishHandbookEdition, saveHandbookSection, handbookSections, handbookChanges, publishedHandbook, listHandbookEditions, deleteHandbookDraft, moveHandbookSection, deleteHandbookSection } = await school();
	await dbReady();
	const sql = db();
	// Start clean: this test owns the handbook tables in the CI database.
	await sql`delete from handbook_editions`;
	t.after(async () => { await sql`delete from handbook_editions`; });

	const first = await startHandbookDraft('admin@example.com', '2026-09-01');
	assert.ok(first.ok);
	assert.equal((await startHandbookDraft('admin@example.com')).ok, false, 'only one draft at a time');
	assert.equal((await publishHandbookEdition(first.id, 'admin@example.com')).ok, false, 'an empty draft can’t be published');
	const a = await saveHandbookSection({ editionId: first.id, title: 'Attendance & Schedule', body: 'Doors open at 7:45 am.', by: 'admin@example.com' });
	const b = await saveHandbookSection({ editionId: first.id, title: 'Uniform', body: 'Navy pants.', by: 'admin@example.com' });
	assert.ok(a.ok && b.ok);
	assert.equal(a.slug, 'attendance-and-schedule');
	const again = await saveHandbookSection({ editionId: first.id, title: 'Uniform', body: '', by: 'x' });
	assert.ok(again.ok); assert.equal(again.slug, 'uniform-2', 'slugs stay unique within an edition');
	assert.ok((await deleteHandbookSection(again.id)).ok);
	const published = await publishHandbookEdition(first.id, 'admin@example.com');
	assert.ok(published.ok); assert.equal(published.archivedId, '');
	const [row] = await sql`select title, school_year, status from handbook_editions where id = ${first.id}`;
	assert.deepEqual([row.title, row.school_year, row.status], ['2026–27 Family Handbook', '2026–27', 'published']);

	// Published sections are frozen.
	assert.equal((await saveHandbookSection({ editionId: first.id, id: a.id, title: 'X', body: 'Y', by: 'x' })).ok, false);
	assert.equal((await moveHandbookSection(a.id, 'down')).ok, false);
	assert.equal((await deleteHandbookSection(a.id)).ok, false);

	const next = await startHandbookDraft('admin@example.com');
	assert.ok(next.ok);
	const draftSections = await handbookSections(next.id);
	assert.deepEqual(draftSections.map((item) => [item.slug, item.body]), [['attendance-and-schedule', 'Doors open at 7:45 am.'], ['uniform', 'Navy pants.']], 'the draft copies every section');
	const [draftRow] = await sql`select title, school_year, created_from_edition_id from handbook_editions where id = ${next.id}`;
	assert.deepEqual([draftRow.title, draftRow.school_year, String(draftRow.created_from_edition_id)], ['2027–28 Family Handbook', '2027–28', first.id]);

	// Edit the draft; families still read last year's.
	const attendance = draftSections.find((item) => item.slug === 'attendance-and-schedule');
	assert.ok((await saveHandbookSection({ editionId: next.id, id: attendance.id, title: attendance.title, body: 'Doors open at 7:30 am.', by: 'admin@example.com' })).ok);
	assert.ok((await moveHandbookSection(attendance.id, 'down')).ok);
	assert.deepEqual((await handbookSections(next.id)).map((item) => item.slug), ['uniform', 'attendance-and-schedule']);
	assert.ok((await saveHandbookSection({ editionId: next.id, title: 'Technology', body: 'Phones off.', by: 'admin@example.com' })).ok);
	assert.deepEqual((await handbookChanges(next.id)).map((item) => `${item.slug}:${item.kind}`).sort(), ['attendance-and-schedule:changed', 'technology:added']);
	assert.equal((await publishedHandbook()).sections[0].body, 'Doors open at 7:45 am.', 'families never see the draft');

	const live = await publishHandbookEdition(next.id, 'admin@example.com');
	assert.ok(live.ok); assert.equal(live.archivedId, first.id);
	assert.deepEqual((await listHandbookEditions()).map((item) => item.status).sort(), ['archived', 'published']);
	assert.equal((await publishedHandbook()).edition.id, next.id);
	assert.equal((await publishHandbookEdition(first.id, 'admin@example.com')).ok, false, 'an archived edition can’t be republished');
	await assert.rejects(sql`insert into handbook_editions (id, title, status) values (gen_random_uuid(), 'Second', 'published')`, 'the database allows one published edition');

	const third = await startHandbookDraft('admin@example.com');
	assert.ok((await deleteHandbookDraft(third.id)).ok);
	assert.equal((await deleteHandbookDraft(next.id)).ok, false, 'only drafts can be deleted');
	const [mail] = await sql`select count(*)::int as n from email_log where template ilike '%handbook%'`;
	assert.equal(mail.n, 0, 'publishing emails no one');
});

dbtest('comment threads: reply, resolve, reopen; archived editions are read-only; imports run once', async (t) => {
	const { db, dbReady, startHandbookDraft, saveHandbookSection, publishHandbookEdition, addHandbookComment, setHandbookThreadStatus, handbookThreads, handbookSections, importHandbookComment } = await school();
	await dbReady();
	const sql = db();
	await sql`delete from handbook_editions`;
	t.after(async () => { await sql`delete from handbook_editions`; });
	const old = await startHandbookDraft('a', '2026-09-01');
	const oldSection = await saveHandbookSection({ editionId: old.id, title: 'Health', body: 'Fever over 100.', by: 'a' });
	await publishHandbookEdition(old.id, 'a');
	const draft = await startHandbookDraft('a');
	const [health] = await handbookSections(draft.id);
	const author = { name: 'Claire Bennett', email: 'Staff@Example.com' };

	assert.equal((await addHandbookComment({ sectionId: health.id, body: '  ', author })).ok, false);
	const thread = await addHandbookComment({ sectionId: health.id, body: 'List the nurse hours?', quote: 'Fever', author });
	assert.ok(thread.ok);
	const reply = await addHandbookComment({ sectionId: health.id, parentId: thread.id, body: 'Yes, 8–12.', author: { name: 'Morgan Ellis', email: 'admin@example.com' } });
	assert.ok(reply.ok); assert.equal(reply.threadId, thread.id);
	assert.equal((await handbookSections(draft.id))[0].openComments, 1, 'a reply isn’t its own thread');
	assert.ok((await setHandbookThreadStatus(thread.id, 'resolved', 'admin@example.com')).ok);
	assert.equal((await handbookThreads({ sectionId: health.id }, 'open')).length, 0);
	const [resolved] = await handbookThreads({ editionId: draft.id }, 'resolved');
	assert.equal(resolved.replies.length, 1); assert.equal(resolved.resolvedBy, 'admin@example.com'); assert.equal(resolved.authorEmail, 'staff@example.com');
	assert.equal((await setHandbookThreadStatus(reply.id, 'resolved', 'x')).ok, false, 'status lives on the thread');
	await addHandbookComment({ sectionId: health.id, parentId: thread.id, body: 'One more thing', author });
	assert.equal((await handbookThreads({ sectionId: health.id }, 'open')).length, 1, 'replying reopens a resolved thread');

	await publishHandbookEdition(draft.id, 'a');
	assert.equal((await addHandbookComment({ sectionId: oldSection.id, body: 'Late note', author })).ok, false, 'archived editions take no comments');

	const item = { editionId: draft.id, sectionSlug: 'health', externalId: 'gdoc-1', source: 'gdoc', authorName: 'Reviewer', body: 'Imported', quote: 'nurse', createdAt: '2026-11-01T15:00:00Z', resolved: true, resolvedBy: 'Reviewer' };
	const first = await importHandbookComment(item);
	assert.ok(first.ok && first.created);
	const second = await importHandbookComment(item);
	assert.ok(second.ok && !second.created); assert.equal(second.id, first.id, 'importing twice doesn’t duplicate');
	assert.ok((await importHandbookComment({ ...item, externalId: 'gdoc-1-r1', parentExternalId: 'gdoc-1', body: 'Imported reply' })).ok);
	assert.equal((await importHandbookComment({ ...item, externalId: 'gdoc-2', sectionSlug: 'missing' })).ok, false);
	const imported = (await handbookThreads({ editionId: draft.id }, 'resolved')).find((row) => row.id === first.id);
	assert.equal(imported.replies.length, 1); assert.equal(imported.createdAt.slice(0, 10), '2026-11-01');
});

test('only admins change the handbook; staff comment; families read the published edition only', () => {
	const loader = read('portal/src/lib/pages/handbook.ts');
	for (const action of ['start-draft', 'publish', 'delete-draft', 'save-section', 'move-section', 'delete-section']) {
		assert.match(loader, new RegExp(`'?${action}'?: async \\([^)]*\\) => \\{\\n\\t\\t\\tif \\(!admin\\) return needAdmin\\(\\);`), `${action} checks admin first`);
	}
	assert.match(loader, /const editable = admin && edition\?\.status === 'draft'/, 'the editor opens only for admins on the draft');
	const middleware = read('portal/src/middleware.ts');
	assert.match(middleware, /path === '\/staff' \|\| path\.startsWith\('\/staff\/'\)\) && !context\.locals\.roles\.includes\('staff'\) && !context\.locals\.roles\.includes\('admin'\)/, '/staff/handbook is staff and admins only');
	const reader = read('portal/src/pages/handbook.astro');
	assert.match(reader, /publishedHandbook\(\)/);
	assert.doesNotMatch(reader, /handbookThreads|listHandbookEditions|review=/, 'the family page never loads drafts or comments');
	const handbook = read('packages/school/src/handbook.ts');
	assert.doesNotMatch(handbook, /sendEmail|sendTemplate|notifyStaff/, 'nothing in the handbook sends email');
});
