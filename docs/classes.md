# Classes: groupings, year lifecycle, placement

One `classes` table serves multi-age cohorts and traditional classes (grade homerooms,
subject sections), side by side or changing from year to year. Code: `packages/school/src/class-years.ts`
(lifecycle, placement), `classroom.ts` (classes, rosters, courses), schema in `classes-schema.ts`.
Admin page: `/admin/classes?year=…&group=…&view=board|list`.

## Model

- **Groupings** (`class_groupings`): admin-named sets of classes, e.g. "Humanities", later "Math".
  A student is in at most one class per grouping per year. This is a database rule:
  `class_students` carries the class's `school_year` and `grouping_id` (filled by a trigger) under a
  unique index. Classes with no grouping (an elective) have no such limit.
- **Attendance grouping, per year** (`school_years.primary_grouping_id`): its classes are
  `kind = 'homeroom'`, all others `'section'`. Every existing homeroom path (attendance, export, report
  cards, homeroom teacher, overview, staff roster) keeps reading `kind`. It can change only while the
  year has no attendance, and only that year's classes change.
- **Class fields**: `capacity` (soft, null = no limit; over shows `12/10`, never blocks), `position`,
  `description`, `carried_from` (lineage for the PR 2 rollover).
- **User copy** never says "Homeroom" or "Section": a class is labeled by its grouping's name.
  The migration names the first grouping "Homeroom"; rename it (e.g. "Humanities") in the database
  until grouping management lands in PR 2.

## Year lifecycle

| State | Stored | Admin | Teachers and families |
| --- | --- | --- | --- |
| Planning | `school_years.status = 'planning'` | Place freely; nothing logged | See nothing |
| Official | `status = 'official'` | Every roster add/move/remove needs an effective date (optional reason); logged in `class_roster_events` | See it once the year begins |
| Archived | Derived: Official and before the current year | Read-only | As Official |

- A year with no row counts as Official once it has begun, Planning if in the future
  (`school_year_visible()` in SQL, `defaultStatus()` in TS).
- **Make official** is manual and shows warnings only (unplaced enrolled students, classes without a
  teacher, over capacity, pending students placed, no attendance grouping). **No email** is sent by it,
  or by any placement.
- **Back to planning** only while the year has no attendance and no scores.

## Placement

`placeStudent(childId, classId | null, { from, effectiveOn, reason, actor })` is the one writer: it
leaves any other class of the same grouping that year, refuses an Official change without
`effectiveOn` (`code: 'confirm'`), refuses Archived years, and logs only Official changes. `setRoster`
diffs a class's checkbox roster through it in one transaction (all or nothing).

## Migration notes

Additive and rerunnable. Once (marker `classes_lifecycle_v1`): a "Homeroom" grouping if none exists,
and a `school_years` row per year that has classes (Official if begun, else Planning) taking attendance
by it. Every run: homerooms without a grouping join their year's attendance grouping; roster rows get
their class's year and grouping, except a child found in two classes of one grouping (older data),
whose rows keep a null grouping and are flagged on the Classes page until placed once.

## Not yet (PR 2)

Carry-forward rollover and suggestions, grouping management, `deleteClass` guard (until then the
delete confirmation says it deletes courses, assignments and scores), the remaining non-admin gate
sweep, and a roster history view.
