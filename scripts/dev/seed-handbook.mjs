import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { assertLocalDev, isLocalDev } from '../../packages/school/src/dev/local-guard.ts';
import { fixtureId } from './seed-rich.mjs';

/**
 * Local Family Handbook fixtures: a published 2026–27 edition, a 2027–28 draft cloned
 * from it with a few edits, and sample comment threads (open with replies, one resolved).
 * Replaces only handbook rows. Runs inside seedRich, or alone: node scripts/dev/seed-handbook.mjs
 */
const SECTIONS = [
  ['mission-and-philosophy', 'Mission & Philosophy', `Trinity Classical Academy exists to help families raise children who love what is true, good and beautiful, and who see all of it as belonging to Christ.

We teach in the classical tradition. In the early grades students gather the *grammar* of each subject through songs, chants and recitation. In the middle grades they learn to reason and argue well. In the upper grades they learn to speak and write with wisdom and grace.

# What we hold to
- **Christ at the center.** Every subject is taught as part of one world made by one God.
- **Parents first.** Parents are responsible for their children's education; the school comes alongside them.
- **Virtue alongside knowledge.** We want students to become good, not only clever.`],
  ['attendance-and-schedule', 'Attendance & Schedule', `School runs Monday through Thursday. Doors open at **7:45 am** and morning assembly begins at **8:00 am**. Dismissal is at **3:00 pm**.

# Absences
Please let the office know by 8:30 am if your student will be absent. Use the portal (Messages) or call the front office.

1. Up to 10 absences per semester are excused with a parent note.
2. More than 10 absences in a semester need a conversation with the headmaster.
3. Planned absences (family trips) should be shared at least one week ahead.

# Tardiness
Students who arrive after 8:00 am sign in at the office. Three tardies count as one absence.`],
  ['uniform-and-dress-code', 'Uniform & Dress Code', `Uniforms help students focus on learning and remind them that they represent the school.

# Everyday uniform
- Navy or khaki pants, shorts or skirts (skirts and shorts no shorter than 2 inches above the knee)
- White or light blue collared shirt with the TCA crest
- Black or brown shoes with closed toes

# Chapel dress (Fridays)
Boys wear a tie; girls wear the plaid jumper or skirt. Uniform pieces are available through the [uniform shop](https://trinityclassical.academy).

> If cost is a burden, please talk with the office. We keep a gently used uniform closet.`],
  ['communication', 'Communication', `We want families to hear from us clearly and often.

- **Announcements** arrive in the portal and by email each week.
- **Messages** in the portal reach your child's teacher directly. Teachers reply within two school days.
- **The calendar** in the portal lists every event, early dismissal and holiday.

Please bring concerns first to the person closest to them (usually the teacher), then to the headmaster if it isn't resolved.`],
  ['character-and-discipline', 'Character & Discipline', `Discipline at Trinity aims at restoration, not just correction. Teachers address most matters in the classroom and let parents know the same day.

# Steps we follow
1. A private reminder from the teacher.
2. A note home and a short conversation with the student.
3. A meeting with parents and the headmaster.

Serious matters (dishonesty, bullying, disrespect toward adults) go directly to the headmaster.`],
  ['health-and-safety', 'Health & Safety', `Keep students home if they have a fever over 100.0°F, vomiting or diarrhea in the last 24 hours, or a contagious condition.

# Medication
All medication, including over-the-counter medicine, is kept in the office with a signed medication form. Students may carry inhalers and epinephrine with a doctor's note.

# Drills
We practice fire, severe weather and lockdown drills each semester. Visitors sign in at the front office and wear a visitor badge.`],
];

// The draft: next year's edits, so the editor's Changes view has something to show.
const DRAFT_EDITS = {
  'attendance-and-schedule': (body) => body.replace('Doors open at **7:45 am**', 'Doors open at **7:30 am**').replace('Three tardies count as one absence.', 'Three tardies in a quarter count as one absence.'),
  'uniform-and-dress-code': (body) => body.replace('White or light blue collared shirt', 'White, light blue or hunter green collared shirt'),
};
const DRAFT_NEW = ['technology-and-devices', 'Technology & Devices', `Phones and smart watches stay off and in backpacks from arrival to dismissal. Students who need to reach home use the office phone.

Grades 6–8 use school Chromebooks in class. They are not taken home.`];

export async function seedHandbook(sql) {
  assertLocalDev();
  const published = fixtureId('handbook-2026'), draft = fixtureId('handbook-2027');
  const section = (edition, slug) => fixtureId(`handbook-${edition}-${slug}`);
  const at = (daysAgo) => new Date(Date.now() - daysAgo * 86400000);
  await sql`delete from handbook_editions where id in ${sql([published, draft])} or status in ('published', 'draft')`;
  await sql`insert into handbook_editions (id, title, school_year, status, published_at, published_by, created_at)
    values (${published}, '2026–27 Family Handbook', '2026–27', 'published', ${at(120)}, 'admin@example.com', ${at(140)})`;
  await sql`insert into handbook_editions (id, title, school_year, status, created_from_edition_id, created_at)
    values (${draft}, '2027–28 Family Handbook', '2027–28', 'draft', ${published}, ${at(10)})`;
  for (const [index, [slug, title, body]] of SECTIONS.entries()) {
    await sql`insert into handbook_sections (id, edition_id, slug, title, sort_order, body_markdown, updated_by, updated_at)
      values (${section('2026', slug)}, ${published}, ${slug}, ${title}, ${index + 1}, ${body}, 'admin@example.com', ${at(120)})`;
    await sql`insert into handbook_sections (id, edition_id, slug, title, sort_order, body_markdown, updated_by, updated_at)
      values (${section('2027', slug)}, ${draft}, ${slug}, ${title}, ${index + 1}, ${(DRAFT_EDITS[slug] ?? ((value) => value))(body)}, 'admin@example.com', ${at(DRAFT_EDITS[slug] ? 3 : 10)})`;
  }
  await sql`insert into handbook_sections (id, edition_id, slug, title, sort_order, body_markdown, updated_by, updated_at)
    values (${section('2027', DRAFT_NEW[0])}, ${draft}, ${DRAFT_NEW[0]}, ${DRAFT_NEW[1]}, ${SECTIONS.length + 1}, ${DRAFT_NEW[2]}, 'admin@example.com', ${at(2)})`;
  const staff = { name: 'Claire Bennett', email: 'staff@example.com' }, admin = { name: 'Morgan Ellis', email: 'admin@example.com' };
  const comment = async (key, slug, who, body, { parent, quote = '', status = 'open', daysAgo = 5, resolvedBy = '' } = {}) => sql`
    insert into handbook_comments (id, section_id, parent_id, author_name, author_email, body, quote, status, resolved_by, resolved_at, created_at)
    values (${fixtureId(`handbook-c-${key}`)}, ${section('2027', slug)}, ${parent ? fixtureId(`handbook-c-${parent}`) : null}, ${who.name}, ${who.email}, ${body}, ${quote},
      ${status}, ${resolvedBy}, ${status === 'resolved' ? at(daysAgo - 1) : null}, ${at(daysAgo)})`;
  await comment('arrival', 'attendance-and-schedule', staff, 'If doors open at 7:30, who covers the 7:30–7:45 window? We should name the teacher on duty or keep 7:45.', { quote: 'Doors open at 7:30 am', daysAgo: 4 });
  await comment('arrival-reply', 'attendance-and-schedule', admin, 'Good catch. I’ll ask the board whether we add a morning duty rotation before we publish.', { parent: 'arrival', daysAgo: 3 });
  await comment('green', 'uniform-and-dress-code', staff, 'Is the hunter green shirt available in the uniform shop yet? Families will ask right away.', { quote: 'hunter green collared shirt', daysAgo: 2 });
  await comment('replies', 'communication', staff, '“Within two school days” — should this be one school day for messages about a sick child?', { status: 'resolved', resolvedBy: 'admin@example.com', daysAgo: 6 });
  await comment('replies-reply', 'communication', admin, 'Sick-child messages go to the office, not the teacher. Leaving two days as written.', { parent: 'replies', daysAgo: 5 });
  return { published, draft };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const [key, value] of Object.entries(parseEnv(readFileSync(resolve(root, '.env.dev.example'), 'utf8')))) process.env[key] ??= value;
  try {
    assertLocalDev(); // Before any DB import or connection.
    const url = new URL(process.env.DATABASE_URL);
    if (url.port !== '55440' || url.pathname !== '/tca_dev') throw new Error('Local dev refused: seed-handbook needs the tca_dev database on port 55440.');
    const { db, dbReady } = await import('@tca/school');
    await dbReady();
    await db().begin((tx) => seedHandbook(tx));
    console.info('[dev] Seeded the Family Handbook (2026–27 published, 2027–28 draft, sample comments).');
  } catch (error) {
    console.error(error.message.startsWith('Local dev refused:') ? error.message : `[dev] Handbook seed failed (${error.code || error.name}); no connection details logged.`);
    process.exitCode = 1;
  } finally {
    if (isLocalDev()) { const { db } = await import('@tca/school'); await db().end(); }
  }
}
