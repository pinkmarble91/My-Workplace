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

-- 보안: 내 계정만 읽기 / 로그아웃(anon) 0건 / 화면에서는 쓰기 없음 (수집은 아래 hyg_import 함수만)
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

-- =====================================================================
-- 3단계: 자동 수집 받는 함수 (회사 PC 자동 등록 탭 → hyg_import)
-- 열쇠 원문은 회사 PC 브라우저에만. 여기엔 지문(해시)만 넣음.
-- =====================================================================
-- 지적 이력 자동 수집: 회사 PC 자동 등록 탭이 '점검결과상세' 엑셀을 읽어 보내는 받는 함수
--  - 등록 열쇠: 열쇠 자체는 저장하지 않고 SHA-256(base64url)만. 회사 PC 자동 등록 탭의 열쇠와 같은 것.
--  - 점검 단위 교체: 보낸 점검(inspection key)의 지적을 보낸 내용과 똑같이 맞춤(빠진 지적은 지움, 새 지적 추가, 바뀐 지적 고침).
--    엑셀에 없는 점검은 건드리지 않음(조회 조건을 좁혀 받아도 안전).
--  - 항목 번호(CR)·항목 이름(MA·MI)은 체크리스트 표로 채움.
--  - 부를 때마다 hyg_sync에 기록(검색 화면의 '최종 업데이트'·수집 멈춤 경고).

create table if not exists public.hyg_import_keys (
  key_sha256 text primary key,
  label text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.hyg_import_keys enable row level security;
revoke all on public.hyg_import_keys from anon, authenticated;

insert into public.hyg_import_keys (key_sha256, label)
values ('<열쇠 지문(SHA-256 base64url)>', '회사 PC 자동 등록 탭(collect /agent/)')
on conflict (key_sha256) do nothing;

create or replace function public.hyg_import(
  p_key text,
  p_file text default '',
  p_part integer default 1,
  p_parts integer default 1,
  p_source text default 'agent',
  p_inspections jsonb default '[]'::jsonb,
  p_error text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
  v_ins jsonb;
  v_key text;
  v_date date;
  v_inspector text;
  v_store_code text;
  v_store_name text;
  v_checklist text;
  v_findings jsonb;
  v_ids text[];
  v_c integer;
  v_a integer;
  v_u integer;
  v_n integer := 0;
  v_added integer := 0;
  v_updated integer := 0;
  v_removed integer := 0;
  v_skipped integer := 0;
  v_from date;
  v_to date;
begin
  -- 등록 열쇠 확인
  if p_key is null or length(p_key) < 20 or length(p_key) > 200 then
    raise exception 'KEY_REQUIRED' using errcode = '28000';
  end if;
  v_hash := rtrim(translate(encode(extensions.digest(convert_to(p_key, 'UTF8'), 'sha256'), 'base64'), '+/', '-_'), '=');
  if not exists (select 1 from public.hyg_import_keys k where k.key_sha256 = v_hash and k.active) then
    raise exception 'KEY_REQUIRED' using errcode = '28000';
  end if;

  -- 실패 알림만 기록(엑셀을 읽지 못함 등)
  if p_error is not null then
    insert into public.hyg_sync (source, file_name, ok, message)
    values (left(coalesce(p_source, ''), 20), left(coalesce(p_file, ''), 200), false, left(p_error, 500));
    return jsonb_build_object('ok', true, 'logged', true);
  end if;

  if jsonb_typeof(p_inspections) is distinct from 'array' then
    raise exception 'BAD_INPUT: inspections' using errcode = '22023';
  end if;
  if jsonb_array_length(p_inspections) > 200 then
    raise exception 'TOO_MANY: 200 inspections per call' using errcode = '22023';
  end if;

  for v_ins in select value from jsonb_array_elements(p_inspections) loop
    v_key := v_ins ->> 'key';
    if v_key is null or v_key !~ '^[A-Za-z0-9_-]{10,64}$' then
      raise exception 'BAD_INPUT: key' using errcode = '22023';
    end if;
    begin
      v_date := (v_ins ->> 'date')::date;
    exception when others then
      raise exception 'BAD_INPUT: date' using errcode = '22023';
    end;
    if v_date is null then
      raise exception 'BAD_INPUT: date' using errcode = '22023';
    end if;
    v_inspector := left(coalesce(v_ins ->> 'inspector', ''), 60);
    v_store_code := nullif(left(coalesce(v_ins ->> 'store_code', ''), 20), '');
    v_store_name := left(coalesce(v_ins ->> 'store_name', ''), 100);
    v_checklist := nullif(left(coalesce(v_ins ->> 'checklist', ''), 200), '');
    v_findings := coalesce(v_ins -> 'findings', '[]'::jsonb);
    if jsonb_typeof(v_findings) <> 'array' or jsonb_array_length(v_findings) > 300 then
      raise exception 'BAD_INPUT: findings' using errcode = '22023';
    end if;

    -- 이번에 보낸 지적만 남김
    v_ids := array(select f ->> 'id' from jsonb_array_elements(v_findings) f where f ->> 'id' is not null);
    with del as (
      delete from public.hyg_findings h
      where h.inspection_key = v_key and not (h.id = any (v_ids))
      returning 1
    )
    select count(*) into v_c from del;
    v_removed := v_removed + v_c;

    with src as (
      select
        f ->> 'id' as id,
        f ->> 'grade' as grade,
        f ->> 'major' as major,
        nullif(left(coalesce(f ->> 'mid', ''), 200), '') as mid,
        nullif(left(coalesce(f ->> 'item', ''), 300), '') as item,
        case when (f ->> 'item_no') ~ '^\d{1,3}$' then (f ->> 'item_no')::integer end as item_no,
        left(btrim(coalesce(f ->> 'comment', '')), 4000) as comment,
        case when jsonb_typeof(f -> 'detail') = 'object' then f -> 'detail' else '{}'::jsonb end as detail
      from jsonb_array_elements(v_findings) f
    ),
    valid as (
      select * from src
      where id ~ '^[A-Za-z0-9_-]{10,64}$'
        and grade in ('CR', 'MA', 'MI')
        and major in ('중대법규', '기타법규', '위생관리')
        and comment <> ''
    ),
    mapped as (
      select
        v.id, v.grade, v.major,
        coalesce(v.mid, ck.mid) as mid,
        coalesce(v.item, ck.title) as item,
        coalesce(v.item_no, ck.item_no) as item_no,
        v.comment, v.detail
      from valid v
      left join lateral (
        select c.mid, c.title, c.item_no
        from public.hyg_checklist_items c
        where c.major = v.major
          and (
            (v.item_no is not null and c.item_no = v.item_no)
            or (v.item_no is null and v.item is not null and (
              starts_with(regexp_replace(lower(v.item), '\s+', '', 'g'), regexp_replace(lower(c.title), '\s+', '', 'g'))
              or starts_with(regexp_replace(lower(c.title), '\s+', '', 'g'),
                             regexp_replace(lower(regexp_replace(v.item, '\s*\([^()]*\)\s*$', '')), '\s+', '', 'g'))
            ))
          )
        order by (c.checklist = v_checklist) desc, (c.mid = v.mid) desc, length(c.title) desc, c.checklist desc
        limit 1
      ) ck on true
    ),
    up as (
      insert into public.hyg_findings as h
        (id, inspection_key, inspected_on, inspector, store_code, store_name, checklist, major, grade, mid, item, item_no, comment, detail)
      select m.id, v_key, v_date, v_inspector, v_store_code, v_store_name, v_checklist,
             m.major, m.grade, m.mid, m.item, m.item_no, m.comment, m.detail
      from mapped m
      on conflict (id) do update set
        inspection_key = excluded.inspection_key,
        inspected_on = excluded.inspected_on,
        inspector = excluded.inspector,
        store_code = excluded.store_code,
        store_name = excluded.store_name,
        checklist = excluded.checklist,
        major = excluded.major,
        grade = excluded.grade,
        mid = excluded.mid,
        item = excluded.item,
        item_no = excluded.item_no,
        comment = excluded.comment,
        detail = excluded.detail,
        updated_at = now()
      where (h.inspection_key, h.inspected_on, h.inspector, h.store_code, h.store_name, h.checklist,
             h.major, h.grade, h.mid, h.item, h.item_no, h.comment, h.detail)
        is distinct from
            (excluded.inspection_key, excluded.inspected_on, excluded.inspector, excluded.store_code, excluded.store_name, excluded.checklist,
             excluded.major, excluded.grade, excluded.mid, excluded.item, excluded.item_no, excluded.comment, excluded.detail)
      returning (xmax = 0) as inserted
    )
    select count(*) filter (where inserted), count(*) filter (where not inserted) into v_a, v_u from up;
    v_added := v_added + v_a;
    v_updated := v_updated + v_u;
    v_skipped := v_skipped + jsonb_array_length(v_findings)
      - (select count(*) from jsonb_array_elements(v_findings) f
         where f ->> 'id' ~ '^[A-Za-z0-9_-]{10,64}$' and f ->> 'grade' in ('CR', 'MA', 'MI')
           and f ->> 'major' in ('중대법규', '기타법규', '위생관리') and btrim(coalesce(f ->> 'comment', '')) <> '')::integer;

    v_n := v_n + 1;
    v_from := least(coalesce(v_from, v_date), v_date);
    v_to := greatest(coalesce(v_to, v_date), v_date);
  end loop;

  if coalesce(p_part, 1) <= 1 then
    delete from public.hyg_sync where ran_at < now() - interval '180 days';
  end if;
  insert into public.hyg_sync (source, file_name, period_from, period_to, inspections, added, updated, removed, ok, message)
  values (left(coalesce(p_source, ''), 20), left(coalesce(p_file, ''), 200), v_from, v_to, v_n, v_added, v_updated, v_removed, true,
          format('%s/%s', coalesce(p_part, 1), coalesce(p_parts, 1)) || case when v_skipped > 0 then format(' · 건너뜀 %s', v_skipped) else '' end);

  return jsonb_build_object(
    'ok', true, 'inspections', v_n, 'added', v_added, 'updated', v_updated, 'removed', v_removed, 'skipped', v_skipped,
    'total', (select count(*) from public.hyg_findings)
  );
end;
$$;

revoke all on function public.hyg_import(text, text, integer, integer, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.hyg_import(text, text, integer, integer, text, jsonb, text) to anon;
