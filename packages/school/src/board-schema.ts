// Board on-call rotation and its preview-only outbox. See board.ts and docs/board-rotation-design.md.
// No imports: schema.ts reads this at load. Additive only: new tables, nothing changed or dropped.
export const BOARD_SCHEMA_SQL = `
create table if not exists board_members (
  id uuid primary key,
  email text not null unique,
  name text not null default '',
  created_at timestamptz not null default now(),
  created_by text not null default ''
);
create table if not exists board_oncall_overrides (
  week_start date primary key,
  member_id uuid not null references board_members(id) on delete cascade,
  set_by text not null default '',
  set_at timestamptz not null default now()
);
create table if not exists board_outbox (
  id uuid primary key,
  created_at timestamptz not null default now(),
  kind text not null,
  dedupe_key text not null unique,
  to_email text not null default '',
  to_name text not null default '',
  subject text not null,
  body_text text not null,
  related_id text not null default '',
  status text not null default 'not-sent'
);
create index if not exists board_outbox_created on board_outbox (created_at desc);
`;
