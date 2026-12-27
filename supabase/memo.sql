-- =====================================================================
-- 메모 & 업무 매뉴얼 (memo/) — 표·보안 설정·첨부 보관함 기록용
-- 실제 적용: 2026-12-27 (Supabase 마이그레이션 memo_init)
-- 새 표만 만듦 — 기존 표(apps · categories · store_sheets …)는 건드리지 않음
-- 메모 내용은 저장소에 올리지 않음 — 화면에서 적어 이 표에만 저장
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) 분류: custom = 사용자 지정 카테고리(한 단계), manual = 매뉴얼 대분류 › 소분류(두 단계)
-- ---------------------------------------------------------------------
create table public.memo_categories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  scope       text not null check (scope in ('manual', 'custom')),
  parent_id   uuid references public.memo_categories (id) on delete cascade,   -- 대분류를 지우면 소분류도 지움
  name        text not null check (char_length(btrim(name)) between 1 and 30),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  check (parent_id is null or scope = 'manual'),
  unique nulls not distinct (user_id, scope, parent_id, name)
);
create index memo_categories_parent_idx on public.memo_categories (parent_id);

-- ---------------------------------------------------------------------
-- 2) 메모·매뉴얼
-- ---------------------------------------------------------------------
create table public.memo_notes (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind         text not null default 'work' check (kind in ('work', 'personal', 'manual', 'custom')),
  category_id  uuid references public.memo_categories (id) on delete set null,  -- 분류를 지워도 메모는 남음
  title        text not null default '' check (char_length(title) <= 200),
  body         text not null default '' check (char_length(body) <= 200000),
  steps        jsonb not null default '[]'::jsonb check (jsonb_typeof(steps) = 'array'),   -- 단계별 절차 ["1단계 글", …]
  tags         text[] not null default '{}' check (cardinality(tags) <= 20),
  links        jsonb not null default '[]'::jsonb check (jsonb_typeof(links) = 'array'),   -- [{label, url}]
  files        jsonb not null default '[]'::jsonb check (jsonb_typeof(files) = 'array'),   -- [{path, name, size, type}] 원본은 보관함 memo-files
  favorite     boolean not null default false,
  version      integer not null default 1,             -- 내용이 바뀔 때마다 +1 (두 기기에서 동시에 고칠 때 확인용)
  text_at      timestamptz not null default now(),     -- 글(제목·본문·절차·태그)을 마지막으로 고친 때 (수정 이력 판단용)
  created_at   timestamptz not null default now(),     -- 작성일
  updated_at   timestamptz not null default now()      -- 최종 수정일
);
create index memo_notes_user_idx     on public.memo_notes (user_id, updated_at desc);
create index memo_notes_category_idx on public.memo_notes (category_id);

-- ---------------------------------------------------------------------
-- 3) 수정 이력 — 고치기 전 내용을 보관
-- ---------------------------------------------------------------------
create table public.memo_history (
  id        uuid primary key default gen_random_uuid(),
  note_id   uuid not null references public.memo_notes (id) on delete cascade,
  user_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  version   integer,                                   -- 그때의 메모 version (null = 두 기기 편집이 겹쳐 따로 보관한 글)
  title     text not null default '',
  body      text not null default '',
  steps     jsonb not null default '[]'::jsonb,
  tags      text[] not null default '{}',
  saved_at  timestamptz not null default now()         -- 그 내용이 마지막으로 저장된 때
);
create index memo_history_note_idx on public.memo_history (note_id, saved_at desc);
create index memo_history_user_idx on public.memo_history (user_id);

-- ---------------------------------------------------------------------
-- 4) 자동 처리
-- ---------------------------------------------------------------------
-- 소분류는 내 '매뉴얼 대분류' 아래에만 (세 단계 이상 금지)
create function public.memo_check_category_parent()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.parent_id is not null and not exists (
    select 1 from public.memo_categories p
    where p.id = new.parent_id and p.user_id = new.user_id and p.scope = 'manual' and p.parent_id is null
  ) then
    raise exception 'invalid parent category';
  end if;
  return new;
end;
$$;
create trigger memo_categories_check_parent
  before insert or update of parent_id, scope, user_id on public.memo_categories
  for each row execute function public.memo_check_category_parent();

-- 메모 종류와 분류 짝 맞추기 (업무·개인 메모는 분류 없음)
create function public.memo_check_note_category()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.kind in ('work', 'personal') then
    new.category_id := null;
  elsif new.category_id is not null and not exists (
    select 1 from public.memo_categories c
    where c.id = new.category_id and c.user_id = new.user_id and c.scope = new.kind
  ) then
    raise exception 'category does not match note';
  end if;
  return new;
end;
$$;
create trigger memo_notes_check_category
  before insert or update of kind, category_id, user_id on public.memo_notes
  for each row execute function public.memo_check_note_category();

-- 고칠 때: 작성일은 고정, 내용이 바뀐 때만 최종 수정일·version 갱신(즐겨찾기·분류 이동은 제외).
-- 글을 고친 지 10분이 지난 뒤 다시 고치면, 고치기 전 글을 이력에 1개 남김(자동 저장마다 남기지 않음).
create function public.memo_notes_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  text_changed boolean := (new.title, new.body, new.steps, new.tags) is distinct from (old.title, old.body, old.steps, old.tags);
begin
  new.id := old.id;
  new.user_id := old.user_id;
  new.created_at := old.created_at;
  new.text_at := old.text_at;
  new.version := old.version;
  new.updated_at := old.updated_at;

  if text_changed then
    if old.text_at < now() - interval '10 minutes'
       and (old.title <> '' or old.body <> '' or old.steps <> '[]'::jsonb)
       and not exists (select 1 from public.memo_history h where h.note_id = old.id and h.version = old.version)
    then
      insert into public.memo_history (note_id, user_id, version, title, body, steps, tags, saved_at)
      values (old.id, old.user_id, old.version, old.title, old.body, old.steps, old.tags, old.text_at);
    end if;
    new.text_at := now();
  end if;

  if text_changed or (new.links, new.files) is distinct from (old.links, old.files) then
    new.version := old.version + 1;
    new.updated_at := now();
  end if;
  return new;
end;
$$;
create trigger memo_notes_before_update
  before update on public.memo_notes
  for each row execute function public.memo_notes_before_update();

-- ---------------------------------------------------------------------
-- 5) 첨부 보관함 (비공개, 파일당 50MB) — 경로: <내 계정 uid>/<메모 id>/<파일>
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('memo-files', 'memo-files', false, 52428800);

-- ---------------------------------------------------------------------
-- 6) 보안: 내 계정만 읽기·쓰기 / 로그아웃(anon)·다른 계정은 0건
-- ---------------------------------------------------------------------
alter table public.memo_categories enable row level security;
alter table public.memo_notes      enable row level security;
alter table public.memo_history    enable row level security;

revoke all on public.memo_categories, public.memo_notes, public.memo_history from anon, authenticated;
grant select, insert, delete on public.memo_categories to authenticated;
grant update (name, sort_order) on public.memo_categories to authenticated;
grant select, insert, update, delete on public.memo_notes to authenticated;
grant select, insert on public.memo_history to authenticated;             -- 이력은 고치거나 따로 지울 수 없음(메모를 지우면 함께 지워짐)

-- 계정 uid 를 저장소에 적지 않으려고 실행할 때 넣음. 계정이 정확히 1개가 아니면 멈춤.
do $$
declare
  me uuid;
  t text;
begin
  select id into strict me from auth.users;

  foreach t in array array['memo_categories', 'memo_notes', 'memo_history'] loop
    execute format(
      'create policy %1$I on public.%2$I for all to authenticated
         using      ((select auth.uid()) = user_id and (select auth.uid()) = %3$L::uuid)
         with check ((select auth.uid()) = user_id and (select auth.uid()) = %3$L::uuid)',
      t || '_owner', t, me);
  end loop;

  execute format(
    'create policy memo_files_read on storage.objects for select to authenticated
       using (bucket_id = ''memo-files'' and (select auth.uid()) = %1$L::uuid and (storage.foldername(name))[1] = %1$L)', me);
  execute format(
    'create policy memo_files_add on storage.objects for insert to authenticated
       with check (bucket_id = ''memo-files'' and (select auth.uid()) = %1$L::uuid and (storage.foldername(name))[1] = %1$L)', me);
  execute format(
    'create policy memo_files_delete on storage.objects for delete to authenticated
       using (bucket_id = ''memo-files'' and (select auth.uid()) = %1$L::uuid and (storage.foldername(name))[1] = %1$L)', me);
end;
$$;

-- ---------------------------------------------------------------------
-- 7) 실시간 동기화 — 다른 기기에서 바뀐 내용을 바로 반영 (RLS 적용)
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.memo_categories, public.memo_notes;
