# Board role: review (Engineer / QA / Skeptic)

Scope: the `feat/board-role` diff, focused on privilege escalation by a Board-only session.
Method: read the diff; an independent security pass that had only the code, not my
conclusions; live HTTP probes against a test portal on a disposable database
(`tests/e2e/board-role.request.mjs`).

## Found and fixed (tests written first, failed, then passed)

1. **CSV export through a POST (Medium, fixed).** `boardAllows` checked `?export` only for
   GET and HEAD. A Board user could `POST /admin/families?export=1` with `action=note`. The note
   action failed (empty note) or the CSRF check failed, and the page then fell through to
   `exportResponse()`, which returned every family's name, emails, phone and children as CSV.
   Fix: `?export` is refused for every method, and `families.astro` exports only on a plain GET
   for non-Board users. Tests: unit (`boardAllows` POST and HEAD with export) and HTTP (both
   requests now get 403).
2. **Allowed Board pages hit the old Admin redirect (found by the HTTP test, fixed).** The first
   version let Board requests through `boardAllows` but then redirected them at the existing
   `!adminSession` gate. Now the gate skips Board only for `/admin` and `/admin/…`.
3. **`/adminX` hardening (Low, fixed).** The Board exception to the Admin gate applies only to
   `path === '/admin' || path.startsWith('/admin/')`, so a future `/adminfoo` route can't slip
   through.
4. **Remove from board had no super admin check (pre-existing, fixed).** Any admin could
   remove board members. Now super admin only (`removeBoardMember({ superAdmin })`), and the
   Board role is removed with them.
5. **Every sidebar item highlighted on the 403 page (pre-existing UI bug, fixed).**
   `portal-shell.ts` matched an empty `current` against an empty `data-match`.

## Checked, not exploitable

- **Path tricks:** `%70eople`, `//`, `/./`, `/../`, trailing slashes and case. Astro normalises
  the path before middleware runs; an encoded `%2F` matches no rule and is refused (default deny).
  `/ADMIN/…` returns 404.
- **Methods and bodies:** PUT, DELETE and OPTIONS are refused. Multipart and urlencoded bodies are
  read the same way, and a body that can't be parsed means no action, which is refused. With
  duplicate `action` fields, the middleware and `runActions` both take the first.
  `runActions` dispatches only on the body's `action` (no fallback on the Board pages), and the
  handlers are cut down again with `boardActions()`.
- **Notes:** edit and delete look the note up by id plus its family or inquiry, and require
  author == session email unless the user is Admin (`mayChangeNote`). A forged `parent` or
  `source` doesn't help. Tested over HTTP with two Board users.
- **Role grants:** People is super admin only (middleware, unchanged). Add, Switch and Remove on
  Board members check `superAdmin` inside `@tca/school`, not only in the page. An admin who isn't
  a super admin gets "Only a super admin…" (tested). Switch to Board refuses your own account
  (checked across all of your sign-in emails) before changing anything.
- **Outside `/admin`:** nothing checks `'board'`. `/staff`, `/finance`, `/developer`, messages,
  `/api/badges` and documents gate on their own roles. Board adds none of them.
- **Emails:** unchanged. The board send path still refuses any address that isn't on the board
  list, and local mode only logs. In tests, `email_log` doesn't change and the invite is logged,
  not sent.

## Left as is (noted)

- `GET /admin/families/<junk id>` (for example `..%2fpeople`) returns a 500 for anyone who can
  open the family page. It leaks nothing and was there before this change.
- A Board user's mailto click on Families still fires the background "emailed" marker POST. It
  gets a 403 and the mail client still opens. See the open questions.
