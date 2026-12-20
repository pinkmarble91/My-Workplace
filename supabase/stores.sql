-- =====================================================================
-- 점포 정보 (stores/) — 표·보안 설정 기록용
-- 실제 적용: 2026-12-20 (Supabase 마이그레이션 store_sheets_init)
-- <내 계정 uid> 는 Authentication > Users 에서 내 계정의 User UID 로 바꿔서 실행
-- 회사 엑셀 자료는 저장소에 올리지 않음 — 화면에서 붙여넣어 이 표에만 저장
-- =====================================================================

-- 자료 종류(kind)마다 최신 표 1벌: renov(환경개선) · dev(점포개발) · closed(휴점관리) …
create table public.store_sheets (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text not null check (kind ~ '^[a-z0-9_]{1,30}$'),
  base_date  date,                                  -- 파일 기준일
  headers    jsonb not null default '[]'::jsonb,    -- 머리글 (띄어쓰기 뺀 글자)
  rows       jsonb not null default '[]'::jsonb,    -- [[칸, 칸, …], …] 붙여넣은 그대로
  row_count  int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, kind)
);

-- 보안: 내 계정만 읽기·쓰기 / 로그아웃(anon) 0건
alter table public.store_sheets enable row level security;
revoke all on public.store_sheets from anon, authenticated;
grant select, insert, update, delete on public.store_sheets to authenticated;
create policy store_sheets_owner on public.store_sheets
  for all to authenticated
  using ((select auth.uid()) = user_id and (select auth.uid()) = '<내 계정 uid>'::uuid)
  with check ((select auth.uid()) = user_id and (select auth.uid()) = '<내 계정 uid>'::uuid);

create trigger store_sheets_set_updated_at
  before update on public.store_sheets
  for each row execute function public.set_updated_at();
