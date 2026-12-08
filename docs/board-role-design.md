# Board role: design

Status: built locally on `feat/board-role` (Phase A). Not deployed.

## Why

Board members on the on-call rotation need to see families who reached out, read requests,
leave notes and click Contacted. Until now the only way in was full **Admin**, which also
opens Classes, Calendar, Announcements, Website, Documents, Forms, re-enrollment and more.
**Board** is a narrower role for them.

## The role

- New person role `board` in `PERSON_ROLES` (`packages/school/src/access.ts`), label **Board**.
  Stored like every other role in `family_emails.roles` (a `text[]`). **No schema change.**
- Roles add up. Board on someone who is also Admin changes nothing for them. Board on a Teacher
  adds the Board pages on top of Teacher. Board alone never opens an Admin-only page.
- Only a super admin can grant it: People is super admin only (unchanged), and
  Board members → **Add as board member** is super admin only.
- `board`-only means `roles` has `board` and not `admin` (`boardOnly()` in
  `portal/src/lib/board-access.ts`). Admins are never limited by these rules.

## Enforcement (server side)

One chokepoint plus a second check in each page that board can use.

1. **Middleware** (`portal/src/middleware.ts`): for a board-only session, every `/admin…` request
   goes through `boardAllows(path, method, action, search)` before any page code runs.
   - The rule table `BOARD_ROUTES` (`portal/src/lib/board-access.ts`) lists **every** file under
     `portal/src/pages/admin`. Default deny: a path that matches no entry is refused.
   - POSTs: the middleware reads the `action` field from a copy of the body. Only actions on the
     route's allowlist get through.
   - `?export` (CSV) is refused for every method.
   - Denied page (GET): a **403** that shows the friendly "You don’t have access" page
     (`/no-access` contents, status 403, not a redirect). Denied POST: plain 403 text.
     `/admin/api/*`: JSON 403.
   - A test walks `portal/src/pages/admin` and fails if any route has no explicit entry.
2. **In the pages**: the families list and family page keep only the allowed handlers for a
   board-only person (`boardActions()`). The schedule page refuses rotation edits unless the person
   is Admin. Board members refuses add, remove and Switch to Board unless super admin.

Notes: `family_activity.by` is the author's sign-in email. `mayChangeNote` already lets admins
change any note and everyone else only their own. Board isn't admin, so board members can edit and
delete only their own notes. Unchanged; now tested for Board.

## Route table (board-only person)

Verdicts: **read** = page opens (GET), no POST. **action** = page opens, and only the listed
actions are allowed. **deny** = 403 for GET and POST.

| Route | Verdict | Board may post | Notes |
|---|---|---|---|
| `/admin` (Overview) | deny | — | Has enrollment, attendance and calendar stats |
| `/admin/families` | action | `note`, `note-edit`, `note-delete`, `contacted-note`, `contacted` | List and side sheet. `?export=1` (CSV) denied. Denied actions include: mark enrolled, children, tours, application status, ClassReach resend, to Hiring, mark emailed |
| `/admin/families/[id]` | action | same as above | Denied: rename, students, guardians, join requests, enroll, children, tours, application status |
| `/admin/families/merge` | deny | — | |
| `/admin/families/remove` | deny | — | |
| `/admin/prospects` | read | — | Old link, redirects to Families |
| `/admin/prospects/[id]` | read | — | Old link, redirects to the family page |
| `/admin/applications` | read | — | Denied: status, enrollment, add/remove child, application notes (one shared field, no author), reference |
| `/admin/applications-export` | deny | — | CSV of families' details |
| `/admin/inquiries` | read | — | Incoming, including interview requests. Denied: auto-reply toggle, status |
| `/admin/inquiries-export` | deny | — | CSV |
| `/admin/board` | read | — | On-call schedule, read only. Denied: `order`, `override` (rotation editing is Admin or super admin) |
| `/admin/board/outbox` | read | — | Board email previews, read only. Denied: `summary` (compose a preview) |
| `/admin/board/members` | deny | — | Board-member and role management |
| `/admin/people`, `/admin/people/merge`, `/admin/staff` | deny | — | Already super admin only |
| `/admin/hiring`, `/admin/hiring-file` | deny | — | Already super admin only |
| `/admin/announcements`, `/[id]`, `/[id]/flyer`, `/preview` | deny | — | |
| `/admin/website`, `/admin/website/flyer` | deny | — | |
| `/admin/calendar`, `/calendar/[key]`, `/calendar/rsvps` | deny | — | |
| `/admin/events`, `/admin/event-guests-export` | deny | — | |
| `/admin/tours`, `/admin/tours-export` | deny | — | |
| `/admin/classes` | deny | — | |
| `/admin/classreach` | deny | — | |
| `/admin/documents` | deny | — | |
| `/admin/forms`, `/admin/forms/[id]` | deny | — | |
| `/admin/groups` | deny | — | |
| `/admin/reenrollment` | deny | — | |
| `/admin/api/places` | deny | — | JSON 403 |

Outside `/admin` nothing changes: Teacher (`/staff`), Finance, Developer, Messages and the family
pages keep their own role checks. Board does not open the school inbox.

## Navigation and landing

- Board-only: one sidebar section labelled **Board** with Families, Applications and Board
  (schedule). No Overview, People, Hiring or anything else.
- The Board tabs hide **Board members** for board-only people.
- Board-only people land on `/admin/families` after sign-in.
- Buttons board can't use are hidden on the pages they can open (Export CSV, Merge/Remove,
  Mark as enrolled, rename, add child/guardian/student, tours, rotation forms, Preview summary,
  application and inquiry edits). The server refuses them anyway.

## Board members page

- **Add as board member** (super admin only): adds them to the board list and grants **Board**
  (not Admin). Makes a portal account if needed. Sends the board invite through the existing board
  outbox (once per address; local mode logs it, never sends). New wording: subject
  “You’re on the TCA portal as a board member”, body says they have Board access.
- **Switch to Board** (super admin only), shown for members who have Admin: grants Board, then
  removes Admin (and Super admin, which rides on Admin). Confirm dialog: “This removes their Admin
  access.” A super admin can't switch themselves (same own-access guard as People).
- **Remove from board** is now super admin only (before, any admin could). It also removes the
  Board role (not Admin or anything else).
- The old Make admin / Remove admin buttons are gone; Admin is managed on People.
- Rotation editing (`/admin/board` order and swaps): Admin or super admin. Refused for Board.

## Emails

Unchanged: on-call, interview-request and daily-summary emails go only to `board_members`
addresses (the send function refuses anything else). A Board-role person on the board list
gets them as before. No family emails.

## Dev

- Dev roles menu gets **board** (`board@example.com`, “Avery Lane”, fake). Seeded only by the dev
  seed (`scripts/dev/seed-rich.mjs`) and `scripts/dev/seed-board.mjs`, both local-only guarded.
  Signs in to `/admin/families` (the dev login now counts the person's own access, not only the
  household's legacy roles, when picking the landing page).
- Real sign-in (password, Google, setup) is unchanged: it picks the landing page from the
  household's legacy `families.roles`, as it does for every staff role today, so a Board member
  may land on their family home and use the area picker. See the open questions.
