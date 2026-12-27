/* =====================================================================
   주식 포트폴리오 — 계산만 모음 (화면·통신 없음, 숫자 확인용으로 따로 둠)
   원화 기준: 미국 종목 평가금액 = 수량 × 현재가(달러) × 지금 환율
   매입금액이 원화라서 수익률에는 환율이 오르내린 몫도 들어 있음
   ===================================================================== */
(function (root) {
  'use strict';
  const n = (v) => (v == null || v === '' ? null : Number(v));

  /** 보유 한 줄마다 평가금액·손익. 시세를 한 번도 못 받은 종목은 value = null */
  function positions({ accounts, symbols, holdings }) {
    const acc = new Map(accounts.map((a) => [a.id, a]));
    const sym = new Map(symbols.map((s) => [s.symbol, s]));
    const fxRow = symbols.find((s) => s.market === 'FX');
    const fx = fxRow ? n(fxRow.price) : null;
    return holdings.map((h) => {
      const s = sym.get(h.symbol);
      const price = s ? n(s.price) : null;
      const rate = s && s.currency === 'USD' ? fx : 1;
      const qty = n(h.quantity), cost = n(h.cost_krw);
      const value = qty === 0 ? 0 : (price == null || rate == null ? null : qty * price * rate);
      return { id: h.id, account: acc.get(h.account_id), symbol: h.symbol, info: s, qty, cost, value };
    });
  }

  /** 합계. 시세 없는 줄은 손익 계산에서 원금까지 함께 뺌(missing 으로 알림) */
  function total(list) {
    let cost = 0, value = 0, base = 0, missing = 0;
    for (const p of list) {
      cost += p.cost;
      if (p.value == null) { missing += 1; continue; }
      value += p.value; base += p.cost;
    }
    const gain = value - base;
    return { cost, value, gain, rate: base > 0 ? gain / base * 100 : null, missing };
  }

  /** 같은 종목은 계좌가 달라도 한 줄로 */
  function bySymbol(list) {
    const all = total(list).value;
    const map = new Map();
    for (const p of list) {
      if (!map.has(p.symbol)) map.set(p.symbol, []);
      map.get(p.symbol).push(p);
    }
    return [...map.values()].map((rows) => {
      const t = total(rows);
      return { symbol: rows[0].symbol, info: rows[0].info, rows, qty: rows.reduce((a, r) => a + r.qty, 0), cost: t.cost,
        value: t.missing ? null : t.value, gain: t.missing ? null : t.gain, rate: t.missing ? null : t.rate,
        weight: t.missing || !all ? null : t.value / all * 100 };
    }).sort((a, b) => (b.value ?? -1) - (a.value ?? -1) || a.symbol.localeCompare(b.symbol));
  }

  /** 현재 비중과 목표 비중을 나란히 (목표만 있고 아직 없는 종목도 포함) */
  function weights(rows, targets, symbols) {
    const goal = new Map(targets.map((t) => [t.symbol, n(t.pct)]));
    const out = rows.map((r) => ({ symbol: r.symbol, info: r.info, weight: r.weight, value: r.value, target: goal.get(r.symbol) ?? null }));
    for (const [symbol, target] of goal) {
      if (!rows.some((r) => r.symbol === symbol)) out.push({ symbol, info: symbols.find((s) => s.symbol === symbol), weight: 0, value: 0, target });
    }
    return out.filter((r) => r.value !== 0 || r.target != null).map((r) => ({ ...r, diff: r.target == null || r.weight == null ? null : r.weight - r.target }));
  }

  /** 파이 조각: 큰 순서로 max 개까지, 넘치면 나머지를 '기타'(symbol = null) 하나로. 비율 합계 = 100 */
  function slices(rows, max) {
    const list = rows.filter((r) => r.value > 0).sort((a, b) => b.value - a.value), sum = list.reduce((a, r) => a + r.value, 0);
    const out = (list.length > max ? list.slice(0, max - 1) : list).map((r) => ({ symbol: r.symbol, info: r.info, value: r.value }));
    const rest = list.slice(out.length);
    if (rest.length) out.push({ symbol: null, count: rest.length, value: rest.reduce((a, r) => a + r.value, 0) });
    return out.map((r) => ({ ...r, pct: r.value / sum * 100 }));
  }

  /** 하루 기록(계좌별)을 날짜별 합계로. live = 지금 값(오늘 기록이 아직 없을 때만 끝에 붙임) */
  function daily(snapshots, live) {
    const map = new Map();
    for (const s of snapshots) {
      const d = map.get(s.day) || { day: s.day, cost: 0, value: 0 };
      d.cost += n(s.cost_krw); d.value += n(s.value_krw);
      map.set(s.day, d);
    }
    const out = [...map.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
    if (live && !live.missing && live.value > 0 && (!out.length || out[out.length - 1].day < live.day)) out.push({ day: live.day, cost: live.cost, value: live.value, live: true });
    return out;
  }
  /** 달마다 마지막 기록 하나 */
  function monthly(days) {
    const map = new Map();
    for (const d of days) map.set(d.day.slice(0, 7), d);
    return [...map.values()];
  }

  /** 적립 기록을 달별로 (최근 달 먼저) */
  function buysByMonth(buys) {
    const map = new Map();
    for (const b of buys) {
      const k = b.day.slice(0, 7);
      if (!map.has(k)) map.set(k, { month: k, sum: 0, items: [] });
      const m = map.get(k);
      m.sum += n(b.amount_krw); m.items.push(b);
    }
    return [...map.values()].sort((a, b) => (a.month < b.month ? 1 : -1));
  }
  /** 이번 달까지 count 달 (빈 달은 0) */
  function lastMonths(groups, today, count) {
    const sums = new Map(groups.map((g) => [g.month, g.sum]));
    let [y, m] = today.split('-').map(Number);
    const out = [];
    for (let i = 0; i < count; i += 1) {
      const k = `${y}-${String(m).padStart(2, '0')}`;
      out.unshift({ month: k, sum: sums.get(k) || 0 });
      m -= 1; if (!m) { m = 12; y -= 1; }
    }
    return out;
  }

  /** 세로축 눈금: 깔끔한 숫자 3~6개 */
  function ticks(min, max) {
    if (max <= min) { const pad = Math.max(Math.abs(max) * 0.05, 1); min -= pad; max += pad; }
    const raw = (max - min) / 4, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => s >= raw);
    const from = Math.floor(min / step) * step, out = [];
    for (let v = from; v < max + step * 0.999; v += step) out.push(Math.round(v * 100) / 100);
    return out;
  }

  const api = { positions, total, bySymbol, weights, slices, daily, monthly, buysByMonth, lastMonths, ticks };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PF_CALC = api;
})(typeof window !== 'undefined' ? window : globalThis);
