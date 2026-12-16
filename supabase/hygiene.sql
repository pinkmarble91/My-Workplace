-- =====================================================================
-- 위생점검 지적 이력 검색 (search/) — 표·보안 설정 기록용
-- 실제 적용: 2026-12-16 (Supabase 마이그레이션 hygiene_findings_init, hygiene_inspectors_view)
-- <내 계정 uid> 는 Authentication > Users 에서 내 계정의 User UID 로 바꿔서 실행
-- 점검 자료(엑셀)·로그는 저장소에 올리지 않음 (.gitignore)
-- =====================================================================
create extension if not exists pg_trgm with schema extensions;

-- 점검표 번호표 (번호 → 대분류·중분류·항목). 'PC 점포 위생점검표_240716' 69개
create table public.hyg_checklist_items (
  checklist text not null,
  major     text not null check (major in ('중대법규','기타법규','위생관리')),
  item_no   int  not null,
  mid       text not null,
  title     text not null,
  primary key (checklist, major, item_no)
);

-- 지적 (1줄 = 지적 1건)
create table public.hyg_findings (
  id             text primary key,            -- hash(점검일|점포코드|점검자|대분류|항목|멘트|순번)
  inspection_key text not null,               -- hash(점검일|점포코드|점검자): 같은 점검 묶음
  inspected_on   date not null,
  inspector      text not null,
  store_code     text,
  store_name     text not null,
  checklist      text,
  major          text not null check (major in ('중대법규','기타법규','위생관리')),
  grade          text check (grade in ('CR','MA','MI')),
  mid            text,
  item           text,
  item_no        int,
  comment        text not null,
  detail         jsonb,                        -- 법규(CR) 세부: 위반유형, 제품명/부위, 수량, 원인 …
  first_seen_at  timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  search_text    text generated always as     -- 띄어쓰기 무시 검색용
                 (regexp_replace(lower(comment), '[\s 　​]+', '', 'g')) stored
);
create index hyg_findings_search_trgm on public.hyg_findings using gin (search_text extensions.gin_trgm_ops);
create index hyg_findings_date_idx on public.hyg_findings (inspected_on desc);
create index hyg_findings_inspection_idx on public.hyg_findings (inspection_key);
create index hyg_findings_inspector_idx on public.hyg_findings (inspector);

-- 수집 기록 ('최종 업데이트'·실패 기록)
create table public.hyg_sync (
  id           bigint generated always as identity primary key,
  ran_at       timestamptz not null default now(),
  source       text,
  file_name    text,
  period_from  date,
  period_to    date,
  inspections  int,
  added        int,
  updated      int,
  removed      int,
  ok           boolean not null default true,
  message      text
);
create index hyg_sync_ran_at_idx on public.hyg_sync (ran_at desc);

-- 점검자 필터 목록 (RLS 그대로)
create view public.hyg_inspectors with (security_invoker = on) as
  select inspector, count(*)::int as findings, max(inspected_on) as last_on
  from public.hyg_findings group by inspector;

-- 보안: 내 계정만 읽기 / 로그아웃(anon) 0건 / 화면에서는 쓰기 없음 (수집은 3단계에서 별도 함수)
alter table public.hyg_checklist_items enable row level security;
alter table public.hyg_findings        enable row level security;
alter table public.hyg_sync            enable row level security;
revoke all on public.hyg_checklist_items, public.hyg_findings, public.hyg_sync, public.hyg_inspectors from anon, authenticated;
grant select on public.hyg_checklist_items, public.hyg_findings, public.hyg_sync, public.hyg_inspectors to authenticated;
create policy hyg_checklist_items_owner_read on public.hyg_checklist_items
  for select to authenticated using ((select auth.uid()) = '<내 계정 uid>'::uuid);
create policy hyg_findings_owner_read on public.hyg_findings
  for select to authenticated using ((select auth.uid()) = '<내 계정 uid>'::uuid);
create policy hyg_sync_owner_read on public.hyg_sync
  for select to authenticated using ((select auth.uid()) = '<내 계정 uid>'::uuid);
