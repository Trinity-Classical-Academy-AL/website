import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canSee, inReadingList, visibilityLabel, categoryLabel, categoryValue, formatTag, DOC_CATEGORIES, VISIBILITY_OPTIONS } from '../packages/school/src/document-access.ts';

// One rule for written documents (pages) and uploaded files: every role × every stored visibility.
const FAMILY = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const viewers = {
	prospect: { id: FAMILY, roles: ['prospect'], grades: ['3'] },
	guardian: { id: FAMILY, roles: ['guardian'], grades: ['3'] },
	student: { id: FAMILY, roles: ['student'], grades: ['3'] },
	teacher: { id: FAMILY, roles: ['prospect', 'staff'], grades: [] },
	teacherParent: { id: FAMILY, roles: ['guardian', 'staff'], grades: ['3'] },
	admin: { id: FAMILY, roles: ['prospect', 'admin'], grades: [] },
	finance: { id: FAMILY, roles: ['prospect', 'finance'], grades: [] },
};
const docs = {
	pageFamilies: { kind: 'page', audience: 'families' },
	pageStaff: { kind: 'page', audience: 'staff' },
	fileEveryone: { kind: 'file', audience: 'everyone' },
	fileGrade3: { kind: 'file', audience: 'grade', grade: '3' },
	fileGrade5: { kind: 'file', audience: 'grade', grade: '5' },
	fileMine: { kind: 'file', audience: 'family', familyId: FAMILY },
	fileTheirs: { kind: 'file', audience: 'family', familyId: OTHER },
};
// Expected access. Rows: viewers; columns in the order of `docs`.
const matrix = {
	//            pageFam pageStaff fileEvery grade3 grade5 mine  theirs
	prospect:      [false, false,   false,    false, false, false, false],
	guardian:      [true,  false,   true,     true,  false, true,  false],
	student:       [true,  false,   false,    false, false, false, false],
	teacher:       [true,  true,    true,     false, false, false, false],
	teacherParent: [true,  true,    true,     true,  false, true,  false],
	admin:         [true,  true,    true,     true,  true,  true,  true],
	finance:       [false, false,   false,    false, false, false, false],
};

test('canSee: every role × every stored visibility', () => {
	for (const [who, row] of Object.entries(matrix)) {
		Object.values(docs).forEach((doc, index) => {
			assert.equal(canSee(doc, viewers[who]), row[index], `${who} › ${Object.keys(docs)[index]}`);
		});
	}
});

test('canSee: the fixes and the lines it must not cross', () => {
	// Families and staff files now reach plain teachers (they were hidden before).
	assert.equal(canSee(docs.fileEveryone, viewers.teacher), true);
	// Prospects never read guardian documents, written or uploaded.
	assert.equal(canSee(docs.pageFamilies, viewers.prospect), false);
	assert.equal(canSee(docs.fileEveryone, viewers.prospect), false);
	// Grade and family files keep their meaning: teachers aren't added to them.
	assert.equal(canSee(docs.fileGrade3, { ...viewers.teacher, grades: ['3'] }), false);
	assert.equal(canSee(docs.fileMine, viewers.teacher), false);
	// A grade file needs a grade; unknown stored values are nobody's but admins'.
	assert.equal(canSee({ kind: 'file', audience: 'grade', grade: '' }, { ...viewers.guardian, grades: [''] }), false);
	assert.equal(canSee({ kind: 'file', audience: 'public' }, viewers.guardian), false);
	assert.equal(canSee({ kind: 'page', audience: 'public' }, viewers.teacher), false);
	assert.equal(canSee({ kind: 'file', audience: 'public' }, viewers.admin), true);
	// A family file with no family attached is no one's.
	assert.equal(canSee({ kind: 'file', audience: 'family', familyId: '' }, { ...viewers.guardian, id: '' }), false);
});

test('reading list: admins can open other families’ files but don’t list them as their own', () => {
	assert.equal(inReadingList(docs.fileTheirs, viewers.admin), false);
	assert.equal(inReadingList(docs.fileMine, { ...viewers.admin, roles: ['guardian', 'admin'] }), true);
	assert.equal(inReadingList(docs.fileGrade5, viewers.admin), true);
	assert.equal(inReadingList(docs.pageStaff, viewers.guardian), false);
	assert.equal(inReadingList(docs.fileEveryone, viewers.teacher), true);
});

test('one set of labels for who can see it', () => {
	assert.equal(visibilityLabel(docs.pageFamilies), 'Families and staff');
	assert.equal(visibilityLabel(docs.fileEveryone), 'Families and staff');
	assert.equal(visibilityLabel(docs.pageStaff), 'Staff only');
	assert.equal(visibilityLabel(docs.fileGrade3), '3rd grade families');
	assert.equal(visibilityLabel({ kind: 'file', audience: 'grade', grade: 'K' }), 'Kindergarten families');
	assert.equal(visibilityLabel(docs.fileMine), 'One family');
	// The choices store the existing values; no label says "Everyone" any more.
	assert.deepEqual(VISIBILITY_OPTIONS.page.map((item) => item.value), ['families', 'staff']);
	assert.deepEqual(VISIBILITY_OPTIONS.file.map((item) => item.value), ['everyone', 'grade', 'family']);
	for (const option of [...VISIBILITY_OPTIONS.page, ...VISIBILITY_OPTIONS.file]) assert.notEqual(option.label, 'Everyone');
});

test('categories: stored values keep, labels change, unknowns land in General info', () => {
	assert.deepEqual(DOC_CATEGORIES.map((item) => item.label), ['Handbooks & policies', 'Calendars', 'Supply lists', 'Report cards', 'Letters', 'General info']);
	assert.equal(categoryLabel('Handbooks and policies'), 'Handbooks & policies');
	assert.equal(categoryLabel('Forms and info'), 'General info');
	assert.equal(categoryLabel('Report cards'), 'Report cards');
	assert.equal(categoryLabel('handbook'), 'Handbooks & policies');
	assert.equal(categoryLabel('Newsletters'), 'Letters');
	assert.equal(categoryLabel('Something else'), 'General info');
	assert.equal(categoryLabel(''), 'General info');
	// Writing back keeps the stored vocabulary.
	assert.equal(categoryValue('General info'), 'Forms and info');
	assert.equal(categoryValue('Handbooks & policies'), 'Handbooks and policies');
	assert.equal(categoryValue('Calendars'), 'Calendars');
	assert.equal(formatTag({ kind: 'page' }), 'Page');
	assert.equal(formatTag({ kind: 'file', contentType: 'application/pdf' }), 'PDF');
	assert.equal(formatTag({ kind: 'file', contentType: 'image/png', fileName: 'map.png' }), 'File');
});

test('both kinds of document check access with the one shared rule', () => {
	const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
	assert.match(read('packages/school/src/docs-forms.ts'), /import \{ canSee, inReadingList, type AccessDoc \} from '\.\/document-access\.ts'/);
	assert.doesNotMatch(read('packages/school/src/docs-forms.ts'), /function seesDoc/);
	assert.match(read('portal/src/pages/documents/[slug].astro'), /canSee\(/);
	assert.match(read('portal/src/lib/pages/reading-list.ts'), /inReadingList\(/);
});
