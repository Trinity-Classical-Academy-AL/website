# Board on-call rotation and interview-request email

From the Dec 7, 2026 board meeting. Defaults approved by Bryant. Nothing here sends email yet:
every board email is composed, logged locally and saved in `board_outbox` for an admin to preview.

## Data model (additive, `packages/school/src/board-schema.ts`, applied by the usual `dbReady()` schema hash)
- `board_members` (id, email unique, name, created_at, created_by). Who is on the board. Access stays
  on the person (`family_emails.roles`), so "admin" is the existing Admin role, not a new one.
- `settings['board_rotation']` = `{ order: [member ids], anchor: 'YYYY-MM-DD' (a Monday) }`.
  The first member in `order` is on call the week of `anchor`; each Monday 00:00 America/Chicago
  moves to the next one. Saving a new order sets the anchor to this week's Monday.
- `board_oncall_overrides` (week_start date pk, member_id, set_by, set_at). One-week swap.
- `board_outbox` (id, created_at, kind, dedupe_key unique, to_email, to_name, subject, body_text,
  related_id, status `not-sent`). Kinds: `oncall-interview`, `daily-summary`, `board-invite`.

## Where interview requests enter the portal (all funnel into `inquiries`, contact_type `interview`)
1. **Formaloo** "Request an Interview" (public site, unchanged): Formaloo webhook
   `POST /api/ingest/formaloo` and the 6:30 AM catch-up function `formaloo-catchup` both call
   `syncFormaloo` -> `upsertIncoming` (`incoming/repository.ts`). Hook: after a **new** row is inserted.
2. **Portal form** `/interview` (only linked when `INTERVIEW_FORM=portal`): `createInquiry({source:'interview'})`
   (`inquiries.ts`). Hook: after the insert.
3. Netlify website contact/newsletter forms (`/api/ingest/netlify-forms`) never produce `interview`;
   they and portal `/interested`, tour requests, new portal accounts and the updates list go to the daily summary.
Applications (`applications.ts`) are derived from those inquiries, so they need no hook of their own.

Both hooks call `notifyOnCallOfInterview(inquiryId)`. It skips prior-year rows, families already at
the school, rows Formaloo already marks handled, and rows older than 7 days (an import backfill never
floods the outbox). **Dedupe:** `board_outbox.dedupe_key = 'oncall-interview:<inquiry id>'`
(`insert … on conflict do nothing`), so a webhook retry, the catch-up sync and a double submit make one email.

## Email behavior
- Interview email to the current on-call member: family/contact name, what they asked for (year,
  children and grades, message), email and phone, when, the link `/admin/families?family=<inquiry id>`,
  and "Please call them today, then click Contacted on their record."
- Daily summary (`composeBoardDailySummary`, and `runBoardDailySummary` for a future scheduled job;
  not wired to a schedule): last 24 hours of interview requests, other inquiries, newsletter/updates
  sign-ups, new portal accounts and tour requests. Admin button "Preview today's summary".
- Board invite: what the invite *would* say, saved to the outbox; no `access.granted` email is sent.
- Local console line: `[board outbox] saved, not sent {to, subject}`. No `sendEmail`, no Resend.
  Turning on real delivery later is a separate, reviewed change.

## Pages (admin only)
- `/admin/board` Schedule: rotation order (up/down, add/remove), on call now, next up, next 8 weeks,
  one-week override per week.
- `/admin/board/members`: name, email, add as admin, remove admin, remove from board.
- `/admin/board/outbox`: rendered outbox emails (to, subject, body) and "Preview today's summary".
- Family page and Families sheet: **Contacted** button in Notes & activity adds a note
  "Contacted by <name> on <date>" (family note, or inquiry note when it is still only an inquiry)
  and marks open inquiries contacted. Edit/Delete unchanged.
- Public site: "Family sign in" pill in the header and a sign-in / create-account line in the hero.
