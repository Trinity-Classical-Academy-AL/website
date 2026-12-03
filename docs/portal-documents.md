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
| `/documents` | Everyone's reading page (families, teachers, admins): "For your family" first, then by category. Pages open the reader `/documents/<slug>`; files open a preview (`?doc=<id>`). |
| `/documents/file/<id>` | A file's download (`?inline=1` previews a PDF). `/g/documents/file?id=` still works for families. |
| `/g/documents`, `/g/documents/<id>` | Redirect to `/documents` (keeping `?doc=` and `?q=`). |

## Comments are for drafts

Staff comment on a draft only. Published and archived versions refuse every comment change
(new comment, reply, resolve, reopen, import) in `school-docs.ts` (`commentLock`) and in the
review page's actions, and don't load their comments at all. Readers (`/documents`,
`/documents/<slug>`) never load comments.

## Who can see it

One rule, `canSee(document, viewer)` in `packages/school/src/document-access.ts`, for both
kinds. Stored values are unchanged; only the labels are new.

| Kind | Stored `audience` | Label | Who sees it |
|---|---|---|---|
| page | `families` | Families and staff | guardians, staff, students |
| page | `staff` | Staff only | staff |
| file | `everyone` | Families and staff | guardians, staff |
| file | `grade` | *3rd grade* families | guardians with a student in that grade |
| file | `family` | One family | that household's guardians |

Admins always see everything. Prospects, applicants and other sign-ins without one of those
roles see none of it. The reading page also leaves out other households' files for admins
(`inReadingList`): admins manage those from Admin › Documents.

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

Nothing here emails on its own. An uploaded file emails families only when an admin ticks
"Email families that it's available" and publishes.
