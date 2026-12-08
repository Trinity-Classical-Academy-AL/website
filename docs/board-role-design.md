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
- **Switch to Board** (super admin only), shown for members who have Admin but not Super admin:
  grants Board, then removes Admin. Confirm dialog: “This removes their Admin access.” A super
  admin can't switch themselves (same own-access guard as People).
- **Super admins are never switched.** Their row shows “Super admins keep their access” instead of
  the button, and the server refuses a posted switch: “Super admins keep their access. To switch them
  to Board, remove Super admin on the People page first.” (Before this, the switch silently removed
  Super admin along with Admin.) The check covers all of the person's sign-in emails.
- Switching changes `family_emails.roles` only: the `board_members` row, rotation order, swaps and
  who is on call are untouched, and board emails keep going to them (sends key on `board_members`,
  not on roles).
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

## Prod migration plan

### Before deploy (prod today)

- Harrison Hunter, Grady Maddox, Karl Petersen, Jonathan Griffith: **Admin** (earlier flow).
- David Woods: **Super admin** (+ Admin). Bryant: **Super admin**.
- All six are in `board_members`; the rotation is set (Harrison on call).

### What deploy changes

Nothing for existing people. No schema change, no data migration, no backfill. The `board` role is
just a new value in `family_emails.roles` that nobody has yet. Everyone with Admin keeps Admin until a
super admin switches them. Rotation, swaps, on-call and board emails are unchanged. The only visible
change for admins: Board members' Add/Remove/Switch buttons are super admin only, and new board
members get Board instead of Admin.

### Steps (Bryant, after deploy)

1. Sign in as yourself (super admin). Open `/admin/board/members`.
2. Switch **one person at a time**: Harrison, Grady, Karl, Jonathan. Click **Switch to Board**,
   confirm. Their badge changes from Admin to **Board**.
3. Do **not** switch David or yourself. Super admin rows show “Super admins keep their access”;
   your own row has no button. If David should ever be Board only, remove Super admin on People
   first, then switch (a deliberate two-step choice).
4. Check `/admin/board`: same rotation order, Harrison still on call.
5. Verify each switched person from their own sign-in (ask them, or watch over a call): they sign in,
   see a sidebar with only **Board** (Families, Applications, Board), Families opens, they can add a
   note and click Contacted, and `/admin` or `/admin/announcements` shows “You don’t have access”.
   On People their row shows Board and no Admin.
6. Board emails need no action: the next interview request or 7 AM summary goes to whoever is on
   call, as before (check `/admin/board/outbox`).

### Rollback

Per person: People → their row → turn **Admin** back on (Board can stay; roles add up, Admin wins).
Whole feature: revert the deploy. A Board-only person on old code has no Admin and no access to
`/admin`, so re-grant Admin on People for anyone already switched before or right after reverting.
No data to undo.

### Landing-page caveat (real sign-in)

The dev login lands Board-only people on `/admin/families`, but real sign-in (password, Google,
setup) picks the landing page from the household's **legacy** `families.roles`, not the person's
access. So a switched member lands on:

- `/home` (their family home) if the household is `{prospect}`, or
- `/admin` if the household still carries a legacy `admin`, which for Board-only is the 403
  “You don’t have access” page (its home button does go to Families).

In the local copy of the data, 4 of 8 admins' households still carry legacy `admin`, so this is
likely for some of the four. Nothing breaks and the server stays locked down, but it is a confusing
first sign-in.

**Recommendation: fix it before switching anyone** (shipping the role itself is fine without it, as
no one is Board-only until switched). Minimal change: in the three post-sign-in redirects
(`portal/src/pages/password.astro`, `portal/src/pages/setup.astro`,
`portal/src/pages/auth/google/callback.ts`), pass the person's access roles
(`(await sessionAccess(familyId, email)).roles`, as the middleware already does for `/`) to
`landingAfterAuth` instead of `family.roles`. One query per sign-in, no schema change, and it also
fixes the same quirk for Teacher/Admin people whose household lacks the legacy role. Not done here:
it touches three auth entry points and needs a test for each, so it deserves its own small change
and review. Workaround until then: tell switched members to open
`/admin/families` on the portal (or use the area picker) after signing in.
