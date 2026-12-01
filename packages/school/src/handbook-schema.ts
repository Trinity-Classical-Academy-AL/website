// Family Handbook tables (see handbook.ts). No imports: schema.ts reads this at load.
// An edition is one school year's handbook; its sections are Markdown. Staff comment on
// sections in threads (a reply has parent_id). At most one published and one draft edition.
export const HANDBOOK_SCHEMA_SQL = `
create table if not exists handbook_editions (
  id uuid primary key,
  title text not null,
  school_year text not null default '',
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  created_from_edition_id uuid references handbook_editions(id) on delete set null,
  published_at timestamptz,
  published_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists handbook_editions_one_published on handbook_editions (status) where status = 'published';
create unique index if not exists handbook_editions_one_draft on handbook_editions (status) where status = 'draft';
create table if not exists handbook_sections (
  id uuid primary key,
  edition_id uuid not null references handbook_editions(id) on delete cascade,
  slug text not null,
  title text not null,
  sort_order integer not null default 0,
  body_markdown text not null default '',
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  unique (edition_id, slug)
);
create index if not exists handbook_sections_edition on handbook_sections (edition_id, sort_order);
-- A thread is a comment with no parent; replies point at it. Status lives on the thread.
-- source/external_id/quote let an import (e.g. Google Doc comments) run more than once safely.
create table if not exists handbook_comments (
  id uuid primary key,
  section_id uuid not null references handbook_sections(id) on delete cascade,
  parent_id uuid references handbook_comments(id) on delete cascade,
  author_name text not null default '',
  author_email text not null default '',
  body text not null,
  quote text not null default '',
  status text not null default 'open' check (status in ('open', 'resolved')),
  resolved_by text not null default '',
  resolved_at timestamptz,
  source text not null default 'portal',
  external_id text,
  created_at timestamptz not null default now()
);
create index if not exists handbook_comments_section on handbook_comments (section_id, created_at);
create index if not exists handbook_comments_parent on handbook_comments (parent_id);
create unique index if not exists handbook_comments_external on handbook_comments (source, external_id) where external_id is not null;
`;
