import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

process.env.ADMISSIONS_STORE = 'file';
process.env.FAMILY_SESSION_SECRET ||= 'ci-family-secret';

const { db, dbReady, hashPassword, issueFamilySession, saveSchoolDocument, saveSchoolForm, addTourSlot, schoolYearOf, createDoc } = await import('@tca/school');
await dbReady();

const stamp = Date.now();
const password = 'correct-horse-battery';
const hash = await hashPassword(password);
const ada = { id: randomUUID(), email: `ada-${stamp}@example.com`, name: 'Ada Brook' };
const bea = { id: randomUUID(), email: `bea-${stamp}@example.com`, name: 'Bea Cole' };
const pat = { id: randomUUID(), email: `pat-${stamp}@example.com`, name: 'Pat Lee' };
const office = { id: randomUUID(), email: `office-${stamp}@trinityclassical.academy`, name: 'Office' };
const developer = { id: randomUUID(), email: `dev-${stamp}@trinityclassical.academy`, name: 'Dev Person' };
// Sidebar areas: a head of school who teaches (Admin + Teacher), a teacher whose child is enrolled
// (Teacher + Family: two inboxes), and a 7th grader with their own sign-in.
const headTeacher = { id: randomUUID(), email: `head-${stamp}@trinityclassical.academy`, name: 'Hal Reyes' };
const teacherParent = { id: randomUUID(), email: `tp-${stamp}@example.com`, name: 'Tess Park' };
const kid = { id: randomUUID(), email: `kid-${stamp}@example.com`, name: 'Kim Vale', studentEmail: `kim-${stamp}@example.com` };

async function family(row, roles, passwordHash = '') {
	await db()`insert into families (id, name, email, phone, password_hash, roles) values (${row.id}, ${row.name}, ${row.email}, ${''}, ${passwordHash}, ${roles})`;
	// Staff, admin and developer access belong to the person's sign-in email; guardian comes from an enrolled child.
	const personRoles = roles.filter((role) => ['staff', 'admin', 'super_admin', 'developer'].includes(role));
	await db()`insert into family_emails (id, family_id, email, is_primary, verified_at, password_hash, roles) values (${randomUUID()}, ${row.id}, ${row.email}, ${true}, ${new Date().toISOString()}, ${passwordHash || null}, ${personRoles})`;
}

await family(ada, ['guardian']);
await family(bea, ['guardian']);
await family(pat, ['prospect'], hash);
// The office runs People and Hiring too: existing admins become super admins on release (super_admin_v1).
await family(office, ['admin', 'super_admin']);
await family(developer, ['developer']);
await family(headTeacher, ['staff', 'admin']);
await family(teacherParent, ['guardian', 'staff']);
await family(kid, ['guardian']);
const adaStudent = randomUUID();
const beaStudent = randomUUID();
const tessStudent = randomUUID();
const kimStudent = randomUUID();
await db()`insert into children (id, family_id, kind, name, grade) values (${adaStudent}, ${ada.id}, 'student', ${'Noah Brook'}, ${'3'})`;
await db()`insert into children (id, family_id, kind, name, grade) values (${beaStudent}, ${bea.id}, 'student', ${'Mia Cole'}, ${'6'})`;
await db()`insert into children (id, family_id, kind, name, grade) values (${tessStudent}, ${teacherParent.id}, 'student', ${'Theo Park'}, ${'4'})`;
await db()`insert into children (id, family_id, kind, name, grade) values (${kimStudent}, ${kid.id}, 'student', ${'Kim Vale'}, ${'7'})`;
// Enrolled this year: that is what makes these households guardians.
for (const [child, grade] of [[adaStudent, '3'], [beaStudent, '6'], [tessStudent, '4'], [kimStudent, '7']]) await db()`insert into enrollments (id, child_id, school_year, grade, status) values (${randomUUID()}, ${child}, ${schoolYearOf()}, ${grade}, 'enrolled')`;
// Kim's own sign-in: a family email tied to the child.
await db()`insert into family_emails (id, family_id, email, is_primary, verified_at, roles, child_id) values (${randomUUID()}, ${kid.id}, ${kid.studentEmail}, ${false}, ${new Date().toISOString()}, ${[]}, ${kimStudent})`;

const pdf = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF');
const privateDoc = await saveSchoolDocument({
	title: 'Ada report card',
	category: 'Report cards',
	audience: 'family',
	grade: '',
	familyId: ada.id,
	publish: true,
	email: false,
	file: { bytes: pdf, name: 'ada.pdf', contentType: 'application/pdf' },
});
const publicDoc = await saveSchoolDocument({
	title: 'Family handbook',
	category: 'Handbooks and policies',
	audience: 'everyone',
	grade: '',
	familyId: '',
	publish: true,
	email: false,
	file: { bytes: pdf, name: 'handbook.pdf', contentType: 'application/pdf' },
});
if (!privateDoc.ok || !publicDoc.ok) throw new Error('seed documents failed');
const form = await saveSchoolForm({
	title: 'Photo release',
	instructions: 'One answer is enough.',
	audience: 'everyone',
	grade: '',
	dueOn: '2027-01-31',
	questions: [{ id: randomUUID(), label: 'Permission', type: 'yesno', required: true }],
	publish: true,
});
if (!form.ok) throw new Error(form.error);
// A handbook draft in review (Documents › Handbooks & policies), shared by Teacher and Admin.
const handbook = await createDoc({ title: `Staff handbook ${stamp}`, description: '', audience: 'staff', by: office.email });
if (!handbook.ok) throw new Error(handbook.error);

// Local fixtures: tour reads no longer create dates at runtime.
const tourSlot = await addTourSlot({ date: '2028-05-21', start: '10:00', end: '11:00', capacity: 12, capacityUnit: 'people', published: true });
if (!tourSlot.ok && tourSlot.error !== 'That slot already exists.') throw new Error(tourSlot.error);
const tourRequest = randomUUID();
await db()`insert into tour_holds (id, family_id, kind, family_name, email, other_time, head_count)
  values (${tourRequest}, ${pat.id}, 'other', ${pat.name}, ${pat.email}, 'Wed · Morning', 3)`;

// Developer → Emails → Audit log: a few attempts of each kind, including rows logged before
// keys and bodies were kept (empty template, no body, no Resend id), like production's oldest rows.
const mailMark = `auditlog${stamp}`;
const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const mail = [
	{ at: ago(5), template: 'tour.booked', recipient: `ada-${mailMark}@example.com`, subject: `Your Trinity tour time ${mailMark}`, delivered: true, reason: '', resend_id: `re_${mailMark}`, body_text: 'Hello Ada,\n\nYou are booked.', body_html: '<!doctype html><html><body style="background:#f4f2ea"><p style="font:16px Georgia">Hello Ada, you are booked.</p><script>parent.document.title="pwned"</script></body></html>' },
	{ at: ago(20), template: 'staff.inquiry', recipient: `office-${mailMark}@example.com`, subject: `New inquiry ${mailMark}`, delivered: true, reason: '', resend_id: `re_${mailMark}_2`, body_text: 'Name: Ada\nEmail: ada@example.com', body_html: null },
	{ at: ago(60), template: 'tour.booked', recipient: `cy-${mailMark}@example.com`, subject: `Rejected tour ${mailMark}`, delivered: false, reason: 'resend-rejected', resend_id: null, body_text: 'Body', body_html: null },
	{ at: ago(90), template: 'classroom.missing', recipient: `ada-${mailMark}@example.com`, subject: `Missing work ${mailMark}`, delivered: false, reason: 'turned-off', resend_id: null, body_text: 'Missing', body_html: null },
	{ at: ago(60 * 24 * 3), template: '', recipient: `ada-${mailMark}@example.com`, subject: `Legacy alert ${mailMark}`, delivered: true, reason: '', resend_id: null, body_text: null, body_html: null },
];
for (const row of mail) {
	await db()`insert into email_log (at, template, recipient, subject, delivered, reason, resend_id, body_text, body_html)
		values (${row.at}, ${row.template}, ${row.recipient}, ${row.subject}, ${row.delivered}, ${row.reason}, ${row.resend_id}, ${row.body_text}, ${row.body_html})`;
}

const seed = {
	password,
	mailMark,
	developer,
	headTeacher,
	teacherParent,
	handbook: handbook.slug,
	kid,
	tourRequest,
	pat,
	ada,
	bea,
	office,
	privateDoc: privateDoc.id,
	publicDoc: publicDoc.id,
	cookies: {
		ada: issueFamilySession(ada.id, ada.email),
		bea: issueFamilySession(bea.id, bea.email),
		pat: issueFamilySession(pat.id, pat.email),
		office: issueFamilySession(office.id, office.email),
		developer: issueFamilySession(developer.id, developer.email),
		headTeacher: issueFamilySession(headTeacher.id, headTeacher.email),
		teacherParent: issueFamilySession(teacherParent.id, teacherParent.email),
		student: issueFamilySession(kid.id, kid.studentEmail),
	},
};
// A school always has this year's terms; making them here keeps one-time setup out of the page query budgets.
await (await import('@tca/school')).listTerms();
writeFileSync('/tmp/tca-e2e-seed.json', JSON.stringify(seed));
console.log('seeded', ada.email, bea.email);
