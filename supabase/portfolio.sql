-- =====================================================================
-- 주식 포트폴리오 (portfolio/) — 표·보안 설정 기록용
-- 실제 적용: 2026-12-27 (Supabase 마이그레이션 portfolio_init)
-- 새 표만 만듦 — 기존 표(apps · categories · memo_notes …)는 건드리지 않음
-- 보유 수량·금액·계좌번호는 저장소에 올리지 않음 (금액은 이 표에만, 계좌번호는 어디에도 저장 안 함)
-- 증권사 연결·주문 기능 없음. 시세만 서버 기능 pf-refresh 가 받아 옴
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) 계좌
-- ---------------------------------------------------------------------
create table public.pf_accounts (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  broker      text not null check (char_length(btrim(broker)) between 1 and 30),   -- 증권사
  name        text not null check (char_length(btrim(name)) between 1 and 30),     -- 일반계좌 · ISA
  plan        text not null default 'hold' check (plan in ('hold', 'save')),       -- hold = 보유만, save = 적립식 투자
  as_of       date,                                                                -- 보유 내역 기준일
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  unique (user_id, broker, name)
);

-- ---------------------------------------------------------------------
-- 2) 종목과 마지막으로 받은 시세 (환율은 symbol 'KRW=X', 1달러 = price 원)
--    시세를 못 받으면 error·tried_at 만 바뀌고 price·ok_at 은 마지막 정상 값 그대로
-- ---------------------------------------------------------------------
create table public.pf_symbols (
  symbol      text primary key check (symbol ~ '^[A-Z0-9][A-Z0-9.=-]{0,19}$'),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 1 and 60),
  market      text not null check (market in ('US', 'KR', 'FX')),
  currency    text not null check (currency in ('USD', 'KRW')),
  price       numeric check (price > 0),
  price_at    timestamptz,                  -- 시세 자체의 시각
  ok_at       timestamptz,                  -- 마지막으로 제대로 받은 때
  tried_at    timestamptz,                  -- 마지막으로 시도한 때
  error       text,
  created_at  timestamptz not null default now()
);
create index pf_symbols_user_idx on public.pf_symbols (user_id);

-- ---------------------------------------------------------------------
-- 3) 보유 종목 (계좌마다 종목 1줄)
-- ---------------------------------------------------------------------
create table public.pf_holdings (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  account_id  uuid not null references public.pf_accounts (id) on delete cascade,
  symbol      text not null references public.pf_symbols (symbol),
  quantity    numeric(20, 6) not null check (quantity >= 0),
  cost_krw    numeric(16, 0) not null check (cost_krw >= 0),          -- 매입금액(원)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (account_id, symbol)
);
create index pf_holdings_user_idx   on public.pf_holdings (user_id);
create index pf_holdings_symbol_idx on public.pf_holdings (symbol);
create trigger pf_holdings_updated_at before update on public.pf_holdings
  for each row execute function public.set_updated_at();

-- 보유 내역이 바뀌면 그 계좌의 기준일을 오늘(한국 날짜)로
create function public.pf_touch_account()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  update public.pf_accounts set as_of = (now() at time zone 'Asia/Seoul')::date
  where id = coalesce(new.account_id, old.account_id);
  return null;
end;
$$;
create trigger pf_holdings_touch_account
  after insert or update of quantity, cost_krw or delete on public.pf_holdings
  for each row execute function public.pf_touch_account();

-- ---------------------------------------------------------------------
-- 4) 적립 기록 / 목표 비중 / 하루 한 번 남기는 자산 기록
-- ---------------------------------------------------------------------
create table public.pf_buys (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  account_id  uuid not null references public.pf_accounts (id) on delete cascade,
  day         date not null,
  symbol      text references public.pf_symbols (symbol),              -- 없으면 금액만 기록
  quantity    numeric(20, 6) check (quantity > 0),
  amount_krw  numeric(16, 0) not null check (amount_krw > 0),
  memo        text not null default '' check (char_length(memo) <= 200),
  applied     boolean not null default false,                          -- 보유 수량·매입금액에 더했는지
  created_at  timestamptz not null default now(),
  check (not applied or (symbol is not null and quantity is not null))
);
create index pf_buys_user_idx    on public.pf_buys (user_id, day desc);
create index pf_buys_account_idx on public.pf_buys (account_id);
create index pf_buys_symbol_idx  on public.pf_buys (symbol);

create table public.pf_targets (
  user_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  symbol   text not null references public.pf_symbols (symbol) on delete cascade,
  pct      numeric(5, 2) not null check (pct > 0 and pct <= 100),
  primary key (user_id, symbol)
);
create index pf_targets_symbol_idx on public.pf_targets (symbol);

create table public.pf_snapshots (
  account_id  uuid not null references public.pf_accounts (id) on delete cascade,
  day         date not null,
  user_id     uuid not null references auth.users (id) on delete cascade,
  cost_krw    numeric(16, 0) not null,
  value_krw   numeric(16, 0) not null,
  created_at  timestamptz not null default now(),
  primary key (account_id, day)
);
create index pf_snapshots_user_idx on public.pf_snapshots (user_id, day);

-- ---------------------------------------------------------------------
-- 5) 적립 추가·삭제 — 기록과 보유 내역을 한 번에(중간에 끊겨도 어긋나지 않게)
-- ---------------------------------------------------------------------
create function public.pf_add_buy(p_account uuid, p_day date, p_symbol text, p_quantity numeric, p_amount numeric, p_memo text, p_apply boolean)
returns uuid
language plpgsql
set search_path = ''
as $$
declare
  new_id uuid;
begin
  insert into public.pf_buys (account_id, day, symbol, quantity, amount_krw, memo, applied)
  values (p_account, p_day, p_symbol, p_quantity, p_amount, coalesce(p_memo, ''), p_apply)
  returning id into new_id;

  if p_apply then
    insert into public.pf_holdings as h (account_id, symbol, quantity, cost_krw)
    values (p_account, p_symbol, p_quantity, p_amount)
    on conflict (account_id, symbol) do update
      set quantity = h.quantity + excluded.quantity, cost_krw = h.cost_krw + excluded.cost_krw;
  end if;
  return new_id;
end;
$$;

create function public.pf_remove_buy(p_id uuid)
returns void
language plpgsql
set search_path = ''
as $$
declare
  b public.pf_buys;
begin
  delete from public.pf_buys where id = p_id returning * into b;
  if b.id is null then return; end if;
  if b.applied then
    update public.pf_holdings
      set quantity = quantity - b.quantity, cost_krw = cost_krw - b.amount_krw
      where account_id = b.account_id and symbol = b.symbol and quantity >= b.quantity and cost_krw >= b.amount_krw;
    if not found then
      raise exception 'holding is smaller than this buy' using errcode = 'P0001';
    end if;
    delete from public.pf_holdings
      where account_id = b.account_id and symbol = b.symbol and quantity = 0 and cost_krw = 0;
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- 6) 하루 한 번 자산 기록
--    필요한 시세 중 하나라도 하루 넘게 못 받았으면 그날은 남기지 않음(틀린 값보다 빈칸이 나음)
-- ---------------------------------------------------------------------
create function public.pf_take_snapshot(p_day date)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  if exists (
    select 1 from public.pf_symbols s
    where (s.ok_at is null or s.ok_at < now() - interval '24 hours')
      and exists (
        select 1 from public.pf_holdings h join public.pf_symbols hs on hs.symbol = h.symbol
        where h.quantity > 0 and h.user_id = s.user_id
          and (h.symbol = s.symbol or (s.market = 'FX' and hs.currency = 'USD')))
  ) then
    return 0;
  end if;

  insert into public.pf_snapshots as t (account_id, day, user_id, cost_krw, value_krw)
  select h.account_id, p_day, h.user_id, sum(h.cost_krw),
         round(sum(h.quantity * s.price * case when s.currency = 'USD' then fx.price else 1 end))
  from public.pf_holdings h
  join public.pf_symbols s on s.symbol = h.symbol
  left join public.pf_symbols fx on fx.market = 'FX' and fx.user_id = h.user_id
  where h.quantity > 0
  group by h.account_id, h.user_id
  on conflict (account_id, day) do update
    set cost_krw = excluded.cost_krw, value_krw = excluded.value_krw, created_at = now();
  get diagnostics n = row_count;
  return n;
end;
$$;

-- ---------------------------------------------------------------------
-- 7) 보안: 내 계정만 / 로그아웃(anon)·다른 계정은 0건
-- ---------------------------------------------------------------------
alter table public.pf_accounts  enable row level security;
alter table public.pf_symbols   enable row level security;
alter table public.pf_holdings  enable row level security;
alter table public.pf_buys      enable row level security;
alter table public.pf_targets   enable row level security;
alter table public.pf_snapshots enable row level security;

revoke all on public.pf_accounts, public.pf_symbols, public.pf_holdings, public.pf_buys, public.pf_targets, public.pf_snapshots from anon, authenticated;
grant select on public.pf_accounts, public.pf_symbols, public.pf_holdings, public.pf_buys, public.pf_targets, public.pf_snapshots to authenticated;
grant update (as_of) on public.pf_accounts to authenticated;
grant insert (symbol, name, market, currency), update (name) on public.pf_symbols to authenticated;   -- 시세 칸은 서버만 씀
grant insert, delete, update (quantity, cost_krw, updated_at) on public.pf_holdings to authenticated;
grant insert, delete on public.pf_buys to authenticated;
grant insert, delete, update (symbol, pct) on public.pf_targets to authenticated;                         -- 화면의 "있으면 고치기" 저장이 두 칸을 함께 씀
grant select, update on public.pf_symbols to service_role;                                              -- 서버 기능 pf-refresh

revoke execute on function public.pf_add_buy(uuid, date, text, numeric, numeric, text, boolean), public.pf_remove_buy(uuid) from public, anon;
grant  execute on function public.pf_add_buy(uuid, date, text, numeric, numeric, text, boolean), public.pf_remove_buy(uuid) to authenticated;
revoke execute on function public.pf_take_snapshot(date), public.pf_touch_account() from public, anon, authenticated;

-- 계정 uid 를 저장소에 적지 않으려고 실행할 때 넣음. 계정이 정확히 1개가 아니면 멈춤.
do $$
declare
  me uuid;
  t text;
begin
  select id into strict me from auth.users;
  foreach t in array array['pf_accounts', 'pf_symbols', 'pf_holdings', 'pf_buys', 'pf_targets', 'pf_snapshots'] loop
    execute format(
      'create policy %1$I on public.%2$I for all to authenticated
         using      ((select auth.uid()) = user_id and (select auth.uid()) = %3$L::uuid)
         with check ((select auth.uid()) = user_id and (select auth.uid()) = %3$L::uuid)',
      t || '_owner', t, me);
  end loop;
  insert into public.pf_symbols (symbol, user_id, name, market, currency) values ('KRW=X', me, '원/달러 환율', 'FX', 'KRW');
end;
$$;

-- =====================================================================
-- 8) 자동 실행 (마이그레이션 portfolio_cron, 2026-12-27) — PC 를 꺼도 서버가 돌림
--    서버 기능 pf-refresh(functions/pf-refresh/index.ts)를 예약해서 부름
--    비밀값은 DB 금고(Vault) 안에서 무작위로 만들고 어디에도 적지 않음
-- =====================================================================
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'pf_cron_secret', '주식 포트폴리오 시세 예약 실행 확인용');

create function public.pf_check_cron(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'pf_cron_secret' and decrypted_secret = p_secret);
$$;
revoke execute on function public.pf_check_cron(text) from public, anon, authenticated;
grant  execute on function public.pf_check_cron(text) to service_role;

create function public.pf_call_refresh()
returns bigint
language sql
security definer
set search_path = ''
as $$
  select net.http_post(
    url := 'https://<프로젝트 주소>.supabase.co/functions/v1/pf-refresh',
    headers := jsonb_build_object('Content-Type', 'application/json',
      'x-pf-cron', (select decrypted_secret from vault.decrypted_secrets where name = 'pf_cron_secret')),
    body := '{"action":"refresh"}'::jsonb,
    timeout_milliseconds := 30000);
$$;
revoke execute on function public.pf_call_refresh() from public, anon, authenticated;

-- 시각은 UTC. 국내장(한국 09~16시)·미국장(22~07시) 동안 30분마다, 평일만
select cron.schedule('pf-refresh',       '*/30 0-7,13-21 * * 1-5', 'select public.pf_call_refresh()');
-- 화~토 07:05(한국) 미국장 마감 시세 받기 → 07:15 자산 기록. UTC 날짜 = 두 시장이 막 끝난 날짜
select cron.schedule('pf-refresh-close', '5 22 * * 1-5',           'select public.pf_call_refresh()');
select cron.schedule('pf-snapshot',      '15 22 * * 1-5',          $c$select public.pf_take_snapshot((now() at time zone 'UTC')::date)$c$);
