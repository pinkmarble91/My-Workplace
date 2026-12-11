-- =====================================================================
-- MY WORKSPACE — Supabase 데이터베이스 스키마
-- Supabase 대시보드 > SQL Editor 에 전체를 붙여 넣고 [Run] 한 번 실행하세요.
-- 여러 번 실행해도 안전하도록(idempotent) 작성되어 있습니다.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) 카테고리
-- ---------------------------------------------------------------------
create table if not exists public.categories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 30),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  unique (user_id, name)
);

-- ---------------------------------------------------------------------
-- 2) 웹앱
-- ---------------------------------------------------------------------
create table if not exists public.apps (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name            text not null check (char_length(name) between 1 and 60),
  url             text check (url is null or url ~* '^https?://[^\s]+$'),
  description     text not null default '' check (char_length(description) <= 300),
  category_id     uuid references public.categories (id) on delete set null,
  icon            text not null default 'app-window',
  color           text not null default '#4056D6' check (color ~* '^#[0-9a-f]{6}$'),
  status          text not null default 'dev' check (status in ('dev', 'live', 'archived')),
  favorite        boolean not null default false,
  sort_order      integer not null default 0,
  open_count      integer not null default 0,
  last_opened_at  timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists apps_user_idx       on public.apps (user_id, sort_order);
create index if not exists categories_user_idx on public.categories (user_id, sort_order);
create index if not exists apps_category_idx   on public.apps (category_id);

-- ---------------------------------------------------------------------
-- 3) 사용자 설정 (테마, 정렬 방식 등)
-- ---------------------------------------------------------------------
create table if not exists public.user_settings (
  user_id     uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  theme       text not null default 'system' check (theme in ('light', 'dark', 'system')),
  sort_mode   text not null default 'custom' check (sort_mode in ('custom', 'recent', 'name', 'created')),
  seeded      boolean not null default false,
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- 4) updated_at 자동 갱신
-- ---------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists apps_set_updated_at on public.apps;
create trigger apps_set_updated_at
  before update on public.apps
  for each row execute function public.set_updated_at();

drop trigger if exists settings_set_updated_at on public.user_settings;
create trigger settings_set_updated_at
  before update on public.user_settings
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------
-- 5) Row Level Security — 로그인한 본인 데이터만 접근 가능
-- ---------------------------------------------------------------------
alter table public.categories    enable row level security;
alter table public.apps          enable row level security;
alter table public.user_settings enable row level security;

-- 익명(로그인 전) 역할은 아예 접근 권한 없음
revoke all on public.categories, public.apps, public.user_settings from anon;
grant select, insert, update, delete on public.categories, public.apps, public.user_settings to authenticated;

drop policy if exists "own categories" on public.categories;
create policy "own categories" on public.categories
  for all to authenticated
  using      ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own apps" on public.apps;
create policy "own apps" on public.apps
  for all to authenticated
  using      ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "own settings" on public.user_settings;
create policy "own settings" on public.user_settings
  for all to authenticated
  using      ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- 다른 사람의 카테고리를 내 웹앱에 연결하지 못하도록 막음
create or replace function public.check_app_category_owner()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.category_id is not null and not exists (
    select 1 from public.categories c
    where c.id = new.category_id and c.user_id = new.user_id
  ) then
    raise exception 'category does not belong to user';
  end if;
  return new;
end;
$$;

drop trigger if exists apps_check_category on public.apps;
create trigger apps_check_category
  before insert or update of category_id, user_id on public.apps
  for each row execute function public.check_app_category_owner();

-- ---------------------------------------------------------------------
-- 6) 실시간 동기화(Realtime) — 다른 기기에서 바뀐 내용을 즉시 반영
--    (RLS가 적용되므로 본인 데이터 변경만 전달됩니다)
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and tablename = 'apps') then
    alter publication supabase_realtime add table public.apps;
  end if;
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and tablename = 'categories') then
    alter publication supabase_realtime add table public.categories;
  end if;
exception when undefined_object then
  raise notice 'supabase_realtime publication not found — realtime skipped';
end;
$$;

-- ---------------------------------------------------------------------
-- 7) 카드 하나에 여러 링크 (2026-12 추가)
--    links = [{"label":"팀장","url":"https://..."}, ...]  (최대 10개)
--    링크가 1개인 카드는 links = [] 이고 url 만 사용 (기존 방식 그대로)
-- ---------------------------------------------------------------------
create or replace function public.valid_app_links(l jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select jsonb_typeof(l) = 'array'
     and jsonb_array_length(l) <= 10
     and not exists (
       select 1 from jsonb_array_elements(l) e
       where jsonb_typeof(e) <> 'object'
          or jsonb_typeof(e->'label') <> 'string'
          or jsonb_typeof(e->'url') <> 'string'
          or char_length(e->>'label') not between 1 and 20
          or (e->>'url') !~* '^https?://[^\s]+$'
     );
$$;

alter table public.apps add column if not exists links jsonb not null default '[]'::jsonb;
alter table public.apps drop constraint if exists apps_links_valid;
alter table public.apps add constraint apps_links_valid check (public.valid_app_links(links));
