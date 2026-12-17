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
  v_brand text;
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
    v_brand := nullif(btrim(left(coalesce(v_ins ->> 'brand', ''), 40)), '');   -- 없으면(예전 자동 등록 탭) 저장된 값 유지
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
        (id, inspection_key, inspected_on, inspector, store_code, store_name, brand, checklist, major, grade, mid, item, item_no, comment, detail)
      select m.id, v_key, v_date, v_inspector, v_store_code, v_store_name, v_brand, v_checklist,
             m.major, m.grade, m.mid, m.item, m.item_no, m.comment, m.detail
      from mapped m
      on conflict (id) do update set
        inspection_key = excluded.inspection_key,
        inspected_on = excluded.inspected_on,
        inspector = excluded.inspector,
        store_code = excluded.store_code,
        store_name = excluded.store_name,
        brand = coalesce(excluded.brand, h.brand),
        checklist = excluded.checklist,
        major = excluded.major,
        grade = excluded.grade,
        mid = excluded.mid,
        item = excluded.item,
        item_no = excluded.item_no,
        comment = excluded.comment,
        detail = excluded.detail,
        updated_at = now()
      where (h.inspection_key, h.inspected_on, h.inspector, h.store_code, h.store_name, h.brand, h.checklist,
             h.major, h.grade, h.mid, h.item, h.item_no, h.comment, h.detail)
        is distinct from
            (excluded.inspection_key, excluded.inspected_on, excluded.inspector, excluded.store_code, excluded.store_name, coalesce(excluded.brand, h.brand), excluded.checklist,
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


-- =====================================================================
-- 내 점검 확인 (6단계)
-- =====================================================================
-- 내 점검 확인: 내 지적을 다른 점검자의 비슷한 지적과 비교(항목) + 오타 의심 낱말
--  - SECURITY DEFINER + 첫 줄에서 주인 계정(표 RLS와 같은 uid)인지 확인. 쓰기 없음.
--    (INVOKER로 두면 RLS 때문에 비슷한 문장 찾기가 색인을 못 타서 2주에 27초 → 시간 초과)
--  - 항목: 비슷한 문장(pg_trgm) 상위 30건의 항목을 비슷한 정도로 가중 → 내 항목 비중 ≤ 20% 이고 다른 한 항목이 ≥ 50% 이면 '확인 필요'
--  - 오타: 전체 지적에서 2번 이하 나온 낱말(조사 뗌)이, 20번 이상·30배 이상 나온 같은 길이 낱말과 글자 1개(그 글자 안 자모 1개)만 다르면 의심
--        + 두 글자 조각: 내 낱말 속 2번 이하 나온 두 글자가, 그 두 글자로 시작하는 낱말이 100개 이상·50배 이상인 두 글자와
--          자모 1개만 다르면 의심(예: 개별표장된 → 개별포장된 — '개별포장된'은 드물고 '포장'은 흔함). 낱말 비교에 걸리면 그쪽 우선.
create or replace function public.hyg_my_check(p_inspector text, p_days integer default 14)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  if (select auth.uid()) is distinct from '5286630e-3bb0-4331-8d6d-173d82e0ec15'::uuid then
    raise exception '권한 없음' using errcode = '42501';
  end if;
with
prm as (
  select btrim(coalesce(p_inspector, '')) as who,
         (now() at time zone 'Asia/Seoul')::date - greatest(1, least(coalesce(p_days, 14), 62)) as d_from
),
mine as (
  select f.id, f.inspected_on, f.store_name, f.store_code, f.grade, f.major, f.mid, f.item, f.item_no, f.comment, f.search_text
  from public.hyg_findings f, prm
  where prm.who <> '' and f.inspector = prm.who and f.inspected_on >= prm.d_from
  order by f.inspected_on desc
  limit 400
),
nb as materialized (
  select m.id, o.major, o.item_no, o.mid, o.item, o.comment, o.inspector, o.inspected_on, o.sim
  from mine m
  cross join prm
  cross join lateral (
    select x.major, x.item_no, x.mid, x.item, x.comment, x.inspector, x.inspected_on,
           extensions.similarity(x.search_text, m.search_text)::numeric as sim
    from public.hyg_findings x
    where x.inspector <> prm.who and x.item_no is not null
      and x.search_text operator(extensions.%) m.search_text
    order by x.search_text operator(extensions.<->) m.search_text
    limit 30
  ) o
  where m.item_no is not null
),
agg as (select id, major, item_no, count(*)::int as n, sum(sim) as w from nb group by 1, 2, 3),
tot as (select id, sum(n)::int as n, sum(w) as w from agg group by 1),
top as (select distinct on (id) id, major, item_no, n, w from agg order by id, w desc, n desc),
flag as (
  select m.id, t.n as total, tp.major, tp.item_no, tp.n as top_n, coalesce(a.n, 0) as my_n
  from mine m
  join tot t on t.id = m.id
  join top tp on tp.id = m.id
  left join agg a on a.id = m.id and a.major = m.major and a.item_no = m.item_no
  where t.n >= 5
    and tp.w / nullif(t.w, 0) >= 0.5
    and coalesce(a.w, 0) / nullif(t.w, 0) <= 0.2
    and (tp.major, tp.item_no) is distinct from (m.major, m.item_no)
),
ex as (
  select f.id,
         (array_agg(n.mid order by n.sim desc))[1] as mid,
         (array_agg(n.item order by n.sim desc))[1] as item,
         jsonb_agg(jsonb_build_object('comment', n.comment, 'inspector', n.inspector, 'inspected_on', n.inspected_on) order by n.sim desc)
           filter (where n.rk <= 3) as examples
  from flag f
  join (select nb.*, row_number() over (partition by nb.id, nb.major, nb.item_no order by nb.sim desc) as rk from nb) n
    on n.id = f.id and n.major = f.major and n.item_no = f.item_no
  group by f.id
),
words as materialized (
  select w, count(*)::int as n
  from (
    select regexp_replace(t, '(으로|에서|에는|에도|이며|이고|하여|하고|되어|으며|은|는|이|가|을|를|에|의|로|와|과|도|및|등)$', '') as w
    from public.hyg_findings f, regexp_split_to_table(f.comment, '[^가-힣A-Za-z]+') t
    where length(t) >= 3
  ) s
  where length(w) >= 3 and w ~ '^[가-힣]+$'
  group by w
),
mytok as materialized (
  select distinct m.id, t as tok,
         regexp_replace(t, '(으로|에서|에는|에도|이며|이고|하여|하고|되어|으며|은|는|이|가|을|를|에|의|로|와|과|도|및|등)$', '') as stem
  from mine m, regexp_split_to_table(m.comment, '[^가-힣A-Za-z]+') t
  where length(t) >= 3
),
rare as materialized (            -- 내 낱말 중 드문 것만 먼저 (전체 드문 낱말을 다 비교하지 않게)
  select distinct mt.stem, r.n
  from mytok mt join words r on r.w = mt.stem and r.n <= 2
),
freq as materialized (            -- 자주 쓰는 낱말(20번 이상)
  select w, n, length(w) as len from words where n >= 20
),
fix as materialized (
  select r.stem, g.w as good, g.n
  from rare r
  cross join lateral (
    select gg.w, gg.n from freq gg
    where gg.len = length(r.stem) and gg.w <> r.stem and gg.n >= 30 * r.n
      and (select count(*) = 1
                  and bool_and(((ascii(substr(r.stem, i, 1)) - 44032) / 588 <> (ascii(substr(gg.w, i, 1)) - 44032) / 588)::int
                             + (((ascii(substr(r.stem, i, 1)) - 44032) % 588) / 28 <> ((ascii(substr(gg.w, i, 1)) - 44032) % 588) / 28)::int
                             + ((ascii(substr(r.stem, i, 1)) - 44032) % 28 <> (ascii(substr(gg.w, i, 1)) - 44032) % 28)::int = 1)
           from generate_series(1, length(r.stem)) i
           where substr(r.stem, i, 1) <> substr(gg.w, i, 1))
    order by gg.n desc
    limit 1
  ) g
),
toks as materialized (            -- 두 글자 비교용: 전체 지적의 낱말(한글만)
  select t from public.hyg_findings f, regexp_split_to_table(f.comment, '[^가-힣]+') t
  where length(t) >= 2
),
bg as materialized (              -- 두 글자 조각이 나온 횟수
  select substr(t, i, 2) as b, count(*)::int as n from toks, generate_series(1, length(t) - 1) i group by 1
),
bst as materialized (             -- 그 두 글자로 시작하는 낱말 수
  select left(t, 2) as b, count(*)::int as n from toks group by 1
),
mybg as materialized (            -- 내 낱말(3글자 이상)의 드문 두 글자 조각(2번 이하)
  select distinct mt.id, mt.tok, p.i, substr(mt.tok, p.i, 2) as b, g.n
  from (select distinct id, tok from mytok where tok ~ '^[가-힣]+$') mt
  cross join lateral generate_series(1, length(mt.tok) - 1) p(i)
  join bg g on g.b = substr(mt.tok, p.i, 2) and g.n <= 2
),
fix2 as materialized (            -- 글자 1개(자모 1개)만 다르고, 그 두 글자로 시작하는 낱말이 100개 이상·50배 이상
  select r.id, r.tok, r.i, g.b as good, g.n
  from mybg r
  cross join lateral (
    select s.b, s.n from bst s
    where s.b <> r.b and s.n >= 100 and s.n >= 50 * r.n
      and (select count(*) = 1
                  and bool_and(((ascii(substr(r.b, i, 1)) - 44032) / 588 <> (ascii(substr(s.b, i, 1)) - 44032) / 588)::int
                             + (((ascii(substr(r.b, i, 1)) - 44032) % 588) / 28 <> ((ascii(substr(s.b, i, 1)) - 44032) % 588) / 28)::int
                             + ((ascii(substr(r.b, i, 1)) - 44032) % 28 <> (ascii(substr(s.b, i, 1)) - 44032) % 28)::int = 1)
           from generate_series(1, 2) i
           where substr(r.b, i, 1) <> substr(s.b, i, 1))
    order by s.n desc
    limit 1
  ) g
),
typo as (                         -- 낱말 비교가 우선, 없으면 두 글자 비교(낱말마다 1개)
  select distinct on (id, tok) id, tok, suggest, n
  from (
    select mt.id, mt.tok, overlay(mt.tok placing x.good from 1 for length(mt.stem)) as suggest, x.n, 0 as k, 0 as i
    from mytok mt join fix x on x.stem = mt.stem
    union all
    select id, tok, overlay(tok placing good from i for 2), n, 1, i from fix2
  ) u
  order by id, tok, k, n desc, i
),
ty as (
  select id, jsonb_agg(jsonb_build_object('word', tok, 'suggest', suggest, 'n', n) order by tok) as typos
  from typo group by id
)
select jsonb_build_object(
  'from', (select d_from from prm),
  'total', (select count(*) from mine),
  'findings', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'inspected_on', m.inspected_on, 'store_name', m.store_name, 'store_code', m.store_code,
      'grade', m.grade, 'major', m.major, 'mid', m.mid, 'item', m.item, 'item_no', m.item_no, 'comment', m.comment,
      'check', case when f.id is null then null else jsonb_build_object(
        'total', f.total, 'major', f.major, 'item_no', f.item_no, 'mid', e.mid, 'item', e.item,
        'n', f.top_n, 'my_n', f.my_n, 'examples', coalesce(e.examples, '[]'::jsonb)) end,
      'typos', coalesce(t.typos, '[]'::jsonb)
    ) order by (f.id is not null or t.id is not null) desc, m.inspected_on desc, m.major, m.item_no nulls first, m.id)
    from mine m
    left join flag f on f.id = m.id
    left join ex e on e.id = m.id
    left join ty t on t.id = m.id
  ), '[]'::jsonb)
)
  into v_out;
  return v_out;
end;
$$;

revoke all on function public.hyg_my_check(text, integer) from public, anon;
grant execute on function public.hyg_my_check(text, integer) to authenticated;


-- =====================================================================
-- 브랜드 칸 (2026-12-17, 마이그레이션 hygiene_brand) — hyg_import도 brand를 받도록 바뀜(없으면 저장된 값 유지)
-- =====================================================================
alter table public.hyg_findings add column if not exists brand text;
create index if not exists hyg_findings_brand_on_idx on public.hyg_findings (brand, inspected_on desc);
create or replace view public.hyg_brands with (security_invoker = on) as
  select brand, count(*)::integer as findings
  from public.hyg_findings
  where brand is not null
  group by brand;
revoke all on public.hyg_brands from anon, authenticated;
grant select on public.hyg_brands to authenticated;
