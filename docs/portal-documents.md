# Portal documents

A document is a document. Its content is either written in the portal (a **page**: table
`documents`, versioned, reviewed with staff) or an **uploaded file** (table `school_documents`).
Format is a property shown as a small tag (`Page`, `PDF`, `File`), never a place.

| Where | What |
|---|---|
| `/admin/documents` | Admin › Documents: every page and file in one list (Document, Category, Who can see it, Status, Updated), filter by category. **New document** → *Write it here* or *Upload a file*. |
| `/staff/documents/<slug>` | A page's review workspace (edit, comment, publish). Opened from either list; keeps the area it was opened from. Only the **draft** takes comments; published and archived versions read clean with *Switch to the open draft* (or *Start new draft*). |
| `/staff/documents` | Teacher's list of pages in review ("Review drafts"). Admins in the Admin area are sent to `/admin/documents`. |
| `/admin/forms` | Admin › Forms (families' "To do"). `/admin/documents?tab=forms…` redirects here (301). |
| `/documents` | Everyone's reading page (families, teachers, admins, prospects): "For your family" first, then by category. Pages open the reader `/documents/<slug>`; files open a preview (`?doc=<id>`). Staff only rows carry a small "Staff only" tag. |
| `/documents/<slug>` | The reader: the published version only. Signed out, a **Public** document reads in a plain public page (no portal sidebar, no staff links); anything else redirects to sign-in. |
| `/documents/<slug>/v/<number>` | A previous year (see below): a version that was once published, read-only, with a banner back to the current one. Read by exactly who may read the document today. |
| `/handbook` | 302 to `/documents/student-handbook` (portal middleware). `trinityclassical.academy/handbook` 302s to the portal's copy (root `netlify.toml`); the website never keeps its own. |
| `/documents/file/<id>` | A file's download (`?inline=1` previews a PDF). A **Public** file opens without sign-in. `/g/documents/file?id=` still works for families. |
| `/g/documents`, `/g/documents/<id>` | Redirect to `/documents` (keeping `?doc=` and `?q=`). |

## Previous years

Every publish archives the version it replaces, so a written document's history is its archived
versions that were once published. When it has any, the reader shows a quiet **Previous years**
disclosure above the text: the last version published under each label (for example "2025–26
School Year"), newest first, leaving out the current version's label (`previousYears` /
`docPreviousYears` in `school-docs.ts`; an unlabeled version stands on its own as "Version N").
Each opens `/documents/<slug>/v/<number>` (`pastDoc`): that version's text with the banner "This is
the 2025–26 handbook. See the current one." linking to `/documents/<slug>`, which always reads the
current published version. Never a draft, never comments, no Review link. A past version opens only
while the document has a published version, and only to the people `canSee` allows for the
document's audience today: signed out only when it is Public (`publicPastDocExists` in middleware);
anything else at that path goes to sign-in like the reader. No schema change: labels and versions
are the existing `document_versions` rows.

## Comments are for drafts

Staff comment on a draft only. Published and archived versions refuse every comment change
(new comment, reply, resolve, reopen, import) in `school-docs.ts` (`commentLock`) and in the
review page's actions, and don't load their comments at all. Readers (`/documents`,
`/documents/<slug>`) never load comments.

## Who can see it

One field, **Who can see it**, identical for both kinds, with "Admins always see everything."
under it. One rule, `canSee(document, viewer)` in `packages/school/src/document-access.ts`, decides
for both kinds; `viewer` is `null` for someone signed out. Access is the union of a person's roles
(a teacher who is also a parent sees both sides).

| Label | Helper | Page stores | File stores | Who sees it |
|---|---|---|---|---|
| Public | Anyone with the link. No sign-in. Can be linked from trinityclassical.academy. | `public` | `public` | everyone, signed in or not |
| Families and staff | Every family and all staff, after signing in. Not on the public website. | `families` | `everyone` | guardians, staff (and students, pages only) |
| Staff only | Teachers and admins, after signing in. Families cannot see it. | `staff` | `staff` | staff |
| One grade (uploads) | Families with a student in this grade, plus staff. | | `grade` | guardians with a student in that grade, staff |
| One family (uploads) | Only this family, plus admins. No other families or teachers. | | `family` | that household's guardians |

Admins see everything. Prospects, applicants and other sign-ins without one of those roles see
**Public only**. New documents start at Families and staff; Public is always a choice. A written
document's visibility is changed from its review page (*Who can see it*, admins); an upload's in
its sheet. Changing it never emails. The reading page leaves out other households' files for
admins (`inReadingList`): admins manage those from Admin › Documents.

Stored values were kept (`families` and `everyone` both read "Families and staff"). The schema
change is additive: `documents.audience`'s check (`documents_audience_check`) is widened in place
to allow `public`, once, by a guarded block in `school-docs-schema.ts`; `school_documents.audience`
never had a check, so `public` and `staff` needed no schema change there (the app writes only the
five values above; anything else is saved as `everyone`).

### Signed out

Middleware lets a signed-out `GET` through to exactly two paths, and only while the document is
published and Public: `/documents/<slug>` (`publicDocExists`) and `/documents/file/<id>`
(`publicFileExists`). Everything else there (Families and staff, Staff only, a draft, a document
that doesn't exist) redirects to sign-in the same way, so nothing about it leaks. The page and the
file route check `canSee` again. Drafts are never public. Public pages are sent `private, no-cache`
with no CDN copy, so a visibility change takes effect at once.

## Email is opt-in, at publish

Visibility and notification are separate. Publishing (a written document's *Publish* confirm, or
an upload's *Publish*) states both facts, for example "Anyone with the link can read it. No one is
emailed." Under it is one checkbox, **off by default**: "Email families that it's available"
("Email staff that it's available" for Staff only), with the exact number it would reach for the
current choice ("Would email 12 families and 4 staff."). Recipients follow visibility
(`pickRecipients`): enrolled households for the family rungs (that grade, or that one family), and
people with staff or admin access for Public, Families and staff, Staff only and One grade. Public
never emails the public. One email per account: a teacher whose household is emailed gets that one.

Nothing else emails: not saving, drafts, unpublishing, visibility changes, the schema change or
seeds. The email is the `document.new` template (Developer › Emails), logged in the email audit
log; locally (`DEV_LOCAL=1`) it is logged and never sent.

## Categories

Uploaded files keep their stored category; pages have no category column yet and are filed
under Handbooks & policies.

| Stored value | Label |
|---|---|
| `Handbooks and policies` | Handbooks & policies |
| `Calendars` | Calendars |
| `Supply lists` | Supply lists |
| `Report cards` | Report cards |
| `Letters` | Letters |
| `Forms and info` | General info |
| anything else | General info (near matches such as `Handbook` or `Newsletters` map to their category) |
