// 주식 포트폴리오 — 시세·환율 갱신 (Supabase Edge Function, verify_jwt 끔: 아래에서 직접 확인)
// - 부를 수 있는 쪽: ① 예약 실행(DB 금고의 비밀값 확인) ② 로그인한 내 계정(표가 보이는지로 확인)
// - 하는 일: pf_symbols 의 종목 시세만 받아 적음. 증권사 연결·주문 없음, 보유 수량·금액은 읽지 않음
// - 시세를 못 받으면 마지막 정상 값은 그대로 두고 error 만 남김
const BASE = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const REST = BASE + '/rest/v1/';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const RECENT_MS = 60_000;      // 1분 안에 다시 부르면 건너뜀

type Row = { symbol: string; currency: string; price: number | null; tried_at: string | null };
type Quote = { price: number; at: string | null; currency: string; name: string };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const asServer = (path: string, init: RequestInit = {}) =>
  fetch(REST + path, { ...init, headers: { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, 'Content-Type': 'application/json', ...(init.headers || {}) } });

async function allowed(req: Request): Promise<boolean> {
  const secret = req.headers.get('x-pf-cron');
  if (secret) {
    const r = await asServer('rpc/pf_check_cron', { method: 'POST', body: JSON.stringify({ p_secret: secret }) });
    return r.ok && (await r.json()) === true;
  }
  const auth = req.headers.get('authorization') || '';
  if (!/^Bearer \S+$/i.test(auth)) return false;
  const r = await fetch(REST + 'pf_accounts?select=id&limit=1', { headers: { apikey: ANON, Authorization: auth } });   // RLS: 내 계정만 1건 이상
  if (!r.ok) { await r.body?.cancel(); return false; }
  const rows = await r.json();
  return Array.isArray(rows) && rows.length > 0;
}

/** 시세 한 건 — 실패하면 짧은 까닭을 담아 throw */
async function quote(symbol: string): Promise<Quote> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1d`;
  let r: Response;
  try { r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(8000) }); }
  catch { throw new Error('응답 없음'); }
  if (r.status === 404) { await r.body?.cancel(); throw new Error('없는 종목'); }
  if (!r.ok) { await r.body?.cancel(); throw new Error('시세 서버 오류 ' + r.status); }
  const meta = (await r.json().catch(() => null))?.chart?.result?.[0]?.meta;
  const price = Number(meta?.regularMarketPrice);
  if (!meta || !Number.isFinite(price) || price <= 0) throw new Error('시세 값 없음');
  return {
    price,
    at: meta.regularMarketTime ? new Date(meta.regularMarketTime * 1000).toISOString() : null,
    currency: String(meta.currency || ''),
    name: String(meta.longName || meta.shortName || symbol).slice(0, 60),
  };
}

/** 새 종목 확인: 국내는 코스피(.KS) → 코스닥(.KQ) 차례로 찾음 */
async function lookup(market: unknown, code: unknown) {
  const c = String(code || '').trim().toUpperCase();
  let list: string[] = [];
  if (market === 'KR' && /^[0-9A-Z]{6}$/.test(c)) list = [c + '.KS', c + '.KQ'];
  if (market === 'US' && /^[A-Z][A-Z0-9.-]{0,9}$/.test(c)) list = [c.replace('.', '-')];
  if (!list.length) return json({ error: 'bad_code' }, 400);
  const want = market === 'KR' ? 'KRW' : 'USD';
  let down = false;
  for (const symbol of list) {
    try {
      const q = await quote(symbol);
      if (q.currency === want) return json({ symbol, name: q.name, currency: want, price: q.price });
    } catch (e) { if ((e as Error).message !== '없는 종목') down = true; }
  }
  return down ? json({ error: 'quote_down' }, 502) : json({ error: 'not_found' }, 404);
}

async function refresh() {
  const res = await asServer('pf_symbols?select=symbol,currency,price,tried_at');
  if (!res.ok) { await res.body?.cancel(); return json({ error: 'db' }, 500); }
  const rows: Row[] = await res.json();
  const now = Date.now();
  if (rows.every((r) => r.price != null && r.tried_at && now - Date.parse(r.tried_at) < RECENT_MS)) return json({ ok: rows.length, failed: 0, skipped: true });

  let failed = 0;
  const one = async (r: Row) => {
    const tried_at = new Date().toISOString();
    let patch: Record<string, unknown>;
    try {
      const q = await quote(r.symbol);
      if (q.currency !== r.currency) throw new Error('통화가 다름');
      patch = { price: q.price, price_at: q.at, ok_at: tried_at, tried_at, error: null };
    } catch (e) { failed += 1; patch = { tried_at, error: (e as Error).message.slice(0, 100) }; }
    const w = await asServer('pf_symbols?symbol=eq.' + encodeURIComponent(r.symbol), { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify(patch) });
    await w.body?.cancel();
    if (!w.ok) throw new Error('db');
  };
  for (let i = 0; i < rows.length; i += 5) await Promise.all(rows.slice(i, i + 5).map(one));   // 한꺼번에 5건씩
  return json({ ok: rows.length - failed, failed });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  try {
    if (!(await allowed(req))) return json({ error: 'unauthorized' }, 401);
    const body = await req.json().catch(() => ({}));
    return body?.action === 'lookup' ? await lookup(body.market, body.code) : await refresh();
  } catch {
    return json({ error: 'server' }, 500);
  }
});
