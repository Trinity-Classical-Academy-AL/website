# Notes & Activity feed — options for review (mockups, do not merge)

## Why the notes still don't stand out

- **The labels are heavier than the notes.** "Contacted" / "Emailed" / "Imported" are 14px at weight 500; the note text is 14px at regular weight. So the bold system labels catch the eye first, and the human notes look like one more row of labels.
- **Notes and events have the same shape.** Same size, same left edge, same spacing, nothing around them. A note's two lines (text, then meta) read like a label followed by a meta line.
- **Edit / Delete make the note's meta line as long as an event line.** "Michelle · 12/03/2026 Edit Delete" is about as long as "Contacted · Michelle · 12/02/2026", so the rhythm is the same all the way down.

## What every option shares

- System events are unchanged: one muted line (`Contacted · Michelle · 12/02/2026`).
- Note text goes up from 14px to 15px (the portal's body size) in `--ink`. The note's meta line drops to 12.5px `--mute`.
- Edit / Delete are two small inline-SVG icon buttons (pencil, trash) at the right end of the note's meta line, with `aria-label="Edit"` / `aria-label="Delete"` and a `title` tooltip. On a mouse (`@media (hover:hover) and (pointer:fine)`) they're hidden until you hover the note or focus inside it (`:focus-within`). On touch they're always shown. The 24px hit area doesn't make the line taller.
- The PR #90 behavior is unchanged: the Edit `<details>` form (now with "Cancel" under Save note), the delete confirm, CSRF, permission checks, the "· edited" marker and the `note-edit` / `note-delete` actions. No emails.
- The optimistic "Add note" row in `interactions-core.ts` matches the new markup, including option C's initial.

## Options

Switch with a **temporary** query param on the Families sheet or the family page: `?feedui=a`, `?feedui=b`, `?feedui=c`. The default is **a**. The switch is only for picking an option. It gets removed when the final version is built, and there is no picker in the UI.

- **A — Left rule.** A thin 2px `--line-strong` rule down the left side of each note, with the text set in 10px. Notes read as quoted, written content. Rows are the same height as today.
- **B — Soft tint.** Each note sits on a light `--info-tint` block with a 6px radius. The note text stays lined up with the event text. This is the clearest split between notes and events, but it's the heaviest option and adds about 10px per note.
- **C — Author initial.** A small 22px circle with the author's initial ("M") sits beside each note, like a comment thread. It looks the most human, but it brings in an avatar style the portal doesn't use anywhere else, and the note text no longer lines up with the events.

## Recommendation: **A (left rule)**

It's the smallest change that makes notes look like something a person wrote, not another label. The rule plus the bigger, darker text is enough, with no extra height and nothing new in the visual language. B is the backup if A still feels too quiet.

## Screenshots

`/tmp/tca-feed-ui-r2-assets/` (also copied to `~/tca-feed-ui-r2-assets/`):

- `current-sheet.png`, `current-page.png`: what's in production now (PR #91)
- `option-a-sheet.png`, `option-a-hover.png`, `option-a-page.png`
- `option-b-sheet.png`, `option-b-hover.png`, `option-b-page.png`
- `option-c-sheet.png`, `option-c-hover.png`, `option-c-page.png`

`*-sheet` = Families side sheet at rest (icons hidden), `*-hover` = same frame with the mouse over the first note (pencil/trash showing), `*-page` = full family page panel at rest.
