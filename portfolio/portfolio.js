/* =====================================================================
   주식 포트폴리오 (개인용)
   - 워크스페이스와 같은 Supabase 프로젝트·같은 로그인(storageKey 'mw-auth')
   - 표: pf_accounts · pf_symbols(시세) · pf_holdings · pf_buys · pf_targets · pf_snapshots
     구조: ../supabase/portfolio.sql / 계산: calc.js / 시세 갱신: 서버 기능 pf-refresh
   - RLS로 등록된 계정만 읽기·쓰기 (로그아웃·다른 계정 = 0건)
   - 증권사 연결·주문 기능 없음. 보유 내역은 직접 적음
   ===================================================================== */
(function () {
  'use strict';

  const C = window.PF_CALC;
  const STALE_MS = 10 * 60 * 1000;          // 열었을 때 이보다 오래된 시세면 새로 받음
  const DAYS = 90;                          // 일별 추이에 보이는 날 수
  const LS_VIEW = 'mw-pf-view';

  const $ = (s, root) => (root || document).querySelector(s);
  const state = { sb: null, ready: false, busy: false, callFailed: false, accounts: [], symbols: [], holdings: [], buys: [], targets: [], snapshots: [],
    view: { trend: 'day', hold: 'sum' }, broker: null, openMonths: null, loadedAt: 0 };
  try { Object.assign(state.view, JSON.parse(localStorage.getItem(LS_VIEW) || '{}')); } catch (e) {}

  /* ---------------- 로그인 정보 보관 (워크스페이스 js/store.js 와 똑같이) ---------------- */
  const KEEP_KEY = 'mw-keep-login';
  const keepLogin = () => { try { return localStorage.getItem(KEEP_KEY) !== '0'; } catch (e) { return true; } };
  const authStorage = {
    getItem: (k) => { try { return localStorage.getItem(k) ?? sessionStorage.getItem(k); } catch (e) { return null; } },
    setItem: (k, v) => {
      try {
        if (keepLogin()) { localStorage.setItem(k, v); sessionStorage.removeItem(k); }
        else { sessionStorage.setItem(k, v); localStorage.removeItem(k); }
      } catch (e) {}
    },
    removeItem: (k) => { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch (e) {} },
  };

  /* ---------------- 작은 도구 ---------------- */
  /** 요소 만들기 — 글은 항상 글자로만 넣음(XSS 방지) */
  function build(node, attrs, kids) {
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'value') node.value = v;
      else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return node;
  }
  const el = (tag, attrs, ...kids) => build(document.createElement(tag), attrs, kids);
  const svg = (tag, attrs, ...kids) => build(document.createElementNS('http://www.w3.org/2000/svg', tag), attrs, kids);
  const ICONS = { plus: 'M12 5v14M5 12h14', x: 'M18 6L6 18M6 6l12 12', pen: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', next: 'M9 6l6 6-6 6', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', goal: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z' };
  const icon = (name) => svg('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' }, svg('path', { d: ICONS[name] }));

  const pad = (v) => String(v).padStart(2, '0');
  const int = (v) => Math.round(v).toLocaleString('ko-KR');
  const won = (v) => (v == null ? '–' : int(v) + '원');
  const sign = (v) => (v > 0 ? '+' : v < 0 ? '−' : '');
  const signed = (v) => (v == null ? '–' : sign(Math.round(v)) + int(Math.abs(v)) + '원');
  const pct = (v, d = 1) => (v == null ? '–' : Math.abs(v).toFixed(d) + '%');
  const signedPct = (v) => (v == null ? '–' : sign(Number(v.toFixed(1))) + pct(v));
  const tone = (v) => (v == null || Math.round(v) === 0 ? '' : v > 0 ? 'up' : 'down');
  const qtyText = (v) => v.toLocaleString('ko-KR', { maximumFractionDigits: 6 }) + '주';
  /** 축·꼬리표용 짧은 금액: 1,607만 / 1.2억 */
  const short = (v) => (Math.abs(v) >= 1e8 ? (v / 1e8).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '억' : Math.abs(v) >= 1e4 ? int(v / 1e4) + '만' : int(v));
  const priceText = (s) => (!s || s.price == null ? '시세 없음' : s.currency === 'USD' ? '$' + Number(s.price).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : won(Number(s.price)));
  const code = (symbol) => symbol.replace(/\.(KS|KQ)$/, '');
  const nameOf = (symbol, info) => (info && info.name) || code(symbol);
  const accName = (a) => (a ? `${a.broker} ${a.name}` : '');
  const seoulDay = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
  const dayText = (d) => { const [y, m, x] = d.split('-').map(Number); return `${y}.${m}.${x}`; };
  const monthText = (k) => { const [y, m] = k.split('-').map(Number); return `${y}년 ${m}월`; };
  function when(iso) {
    const d = new Date(iso);
    return `${d.getMonth() + 1}.${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function toast(msg, bad) {
    const t = el('div', { class: 'toast' + (bad ? ' error' : '') }, msg);
    $('#p-toasts').append(t);
    setTimeout(() => t.remove(), bad ? 5000 : 2800);
  }
  const isAuthError = (e) => !!e && (e.status === 401 || /^PGRST30/.test(e.code || '') || /JWT/i.test(e.message || ''));
  function ok(res) { if (res.error) throw Object.assign(new Error(res.error.message || '오류'), { code: res.error.code, status: res.status || res.error.status }); return res.data; }
  function errText(e) {
    if (isAuthError(e)) return '로그인이 끊겼어요. 워크스페이스에서 다시 로그인해 주세요.';
    if (e.code === '23505') return '이 계좌에 이미 있는 종목이에요. 목록에서 고쳐 주세요.';
    if (e.code === 'P0001') return '지금 보유 수량이 이 기록보다 적어서 지울 수 없어요. 보유 종목을 먼저 고쳐 주세요.';
    if (/fetch|network|load failed/i.test(e.message || '')) return '인터넷 연결을 확인해 주세요.';
    return '저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
  }
  function saveView() { try { localStorage.setItem(LS_VIEW, JSON.stringify(state.view)); } catch (e) {} }
  function segmented(label, options, value, onchange) {
    return el('div', { class: 'segmented', role: 'group', 'aria-label': label }, options.map(([v, t]) =>
      el('button', { type: 'button', class: v === value ? 'active' : '', 'aria-pressed': String(v === value), onclick: () => { if (v !== value) onchange(v); } }, t)));
  }

  /* ---------------- 자료 ---------------- */
  /** 1,000줄씩 끝까지 읽음 */
  async function all(table, cols, order) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      let q = state.sb.from(table).select(cols);
      for (const [c, asc] of order) q = q.order(c, { ascending: asc });
      const rows = ok(await q.range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }
  const SYM_COLS = 'symbol,name,market,currency,price,price_at,ok_at,tried_at,error';
  async function loadAll() {
    const [accounts, symbols, holdings, buys, targets, snapshots] = await Promise.all([
      all('pf_accounts', 'id,broker,name,plan,as_of,sort_order', [['sort_order', true], ['id', true]]),
      all('pf_symbols', SYM_COLS, [['symbol', true]]),
      all('pf_holdings', 'id,account_id,symbol,quantity,cost_krw', [['id', true]]),
      all('pf_buys', 'id,account_id,day,symbol,quantity,amount_krw,memo,applied,created_at', [['day', false], ['created_at', false], ['id', true]]),
      all('pf_targets', 'symbol,pct', [['symbol', true]]),
      all('pf_snapshots', 'account_id,day,cost_krw,value_krw', [['day', true], ['account_id', true]]),
    ]);
    Object.assign(state, { accounts, symbols, holdings, buys, targets, snapshots, loadedAt: Date.now() });
  }
  /** 저장한 뒤 다시 읽기. 저장은 끝났으므로 여기서 실패하면 따로 알림 */
  async function reload() {
    try { await loadAll(); render(); }
    catch (e) { toast('저장은 됐는데 화면을 새로 고치지 못했어요. 다시 열어 주세요.', true); }
  }
  const used = () => {
    const held = new Set(state.holdings.filter((h) => Number(h.quantity) > 0).map((h) => h.symbol));
    const rows = state.symbols.filter((s) => held.has(s.symbol));
    return rows.some((s) => s.currency === 'USD') ? rows.concat(state.symbols.filter((s) => s.market === 'FX')) : rows;
  };

  /** 서버에 시세 갱신을 시킴. 실패해도 마지막 정상 값은 그대로 보임 */
  async function refreshQuotes(manual) {
    if (state.busy) return;
    state.busy = true;
    const btn = $('#p-refresh');
    btn.classList.add('spinning'); btn.disabled = true;
    try {
      const { error } = await state.sb.functions.invoke('pf-refresh', { body: { action: 'refresh' } });
      state.callFailed = !!error;
      state.symbols = await all('pf_symbols', SYM_COLS, [['symbol', true]]);
      render();
      if (manual) { const bad = state.callFailed || used().some((s) => s.error); toast(bad ? '새 시세를 받지 못했어요.' : '시세를 새로 받았어요.', bad); }
    } catch (e) {
      state.callFailed = true; render();
      if (manual) toast('새 시세를 받지 못했어요.', true);
    }
    state.busy = false;
    btn.classList.remove('spinning'); btn.disabled = false;
  }

  /* ---------------- 팝업 ---------------- */
  /** actions: [{ label, value, cls, run }] — run 이 undefined 를 돌려주면 팝업을 닫지 않음 */
  function dialog({ title, body, actions, sm }) {
    return new Promise((resolve) => {
      const last = document.activeElement;
      const err = el('p', { class: 'form-error', hidden: true, role: 'alert' });
      const wrap = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
      const others = [...document.body.children].filter((c) => !c.inert && c.id !== 'p-toasts');
      const close = (v) => {
        others.forEach((c) => { c.inert = false; });
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        if (!$('.modal')) document.body.classList.remove('modal-open');
        if (last && last.isConnected) last.focus({ preventScroll: true });
        resolve(v);
      };
      const onKey = (e) => { if (e.key === 'Escape' && !wrap.inert && !e.isComposing) { e.stopPropagation(); close(null); } };
      const main = actions.find((a) => a.run);
      const buttons = actions.map((a) => {
        const b = el('button', { type: a.run ? 'submit' : 'button', class: 'btn ' + (a.cls || 'btn-ghost') }, a.label);
        if (!a.run) b.addEventListener('click', () => close(a.value));
        return b;
      });
      const form = el('form', { class: 'modal-body p-dlg', novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        if (!main) return;
        err.hidden = true;
        buttons.forEach((b) => { b.disabled = true; });
        try {
          const v = await main.run((m) => { err.textContent = m; err.hidden = false; });
          if (v !== undefined) return close(v);
        } catch (x) { err.textContent = errText(x); err.hidden = false; }
        buttons.forEach((b) => { b.disabled = false; });
      } }, body, err, el('div', { class: 'modal-foot' }, buttons));
      wrap.append(el('div', { class: 'modal-backdrop' }),
        el('div', { class: 'modal-panel' + (sm ? ' sm' : '') },
          el('div', { class: 'modal-head' }, el('h3', null, title), el('button', { type: 'button', class: 'icon-btn', 'aria-label': '닫기', onclick: () => close(null) }, icon('x'))), form));
      document.body.append(wrap);
      document.body.classList.add('modal-open');
      others.forEach((c) => { c.inert = true; });
      document.addEventListener('keydown', onKey, true);
      const first = $('select, input', form) || buttons[buttons.length - 1];
      if (first) first.focus();
    });
  }
  const confirmBox = (title, msg, label) => dialog({ title, sm: true, body: el('p', null, msg), actions: [{ label: '취소', value: false }, { label, value: true, cls: 'btn-danger' }] });
  const field = (label, input) => el('label', { class: 'field' }, el('span', null, label), input);
  const accountSelect = (list) => el('select', null, list.map((a) => el('option', { value: a.id }, accName(a))));

  /** 숫자 칸: 쉼표를 자동으로 넣음. read() 는 숫자 또는 null */
  function numberInput({ value, decimals = 0, placeholder }) {
    const fmt = (t) => {
      const m = t.replace(/[^\d.]/g, '').match(/^(\d*)(\.\d*)?/);
      const whole = m[1].replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+$)/g, ',');
      return whole + (decimals && m[2] ? (whole ? '' : '0') + m[2].slice(0, decimals + 1) : '');
    };
    const input = el('input', { type: 'text', inputmode: decimals ? 'decimal' : 'numeric', autocomplete: 'off', placeholder, maxlength: 20, value: value == null ? '' : fmt(String(Number(Number(value).toFixed(decimals)))) });
    input.addEventListener('input', (e) => {
      if (e.isComposing) return;
      const back = input.value.length - input.selectionEnd, next = fmt(input.value);
      if (next !== input.value) { input.value = next; const at = Math.max(0, next.length - back); input.setSelectionRange(at, at); }
    });
    return { input, read: () => { const t = input.value.replace(/,/g, ''); return t === '' || t === '.' ? null : Number(t); } };
  }

  /** 종목 고르기: 이미 쓰는 종목 또는 새 종목(코드로 확인). none 을 주면 '종목 없이'도 고를 수 있음 */
  function symbolPicker({ none, onchange } = {}) {
    const known = state.symbols.filter((s) => s.market !== 'FX').sort((a, b) => a.name.localeCompare(b.name, 'ko'));
    let market = 'KR', found = null;
    const select = el('select', { onchange: () => toggle() },
      none && el('option', { value: '' }, none), known.map((s) => el('option', { value: s.symbol }, `${s.name} (${code(s.symbol)})`)), el('option', { value: '+' }, '+ 새 종목'));
    const codeIn = el('input', { type: 'text', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', maxlength: 10, oninput: () => { found = null; info.textContent = ''; },
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); check(); } } });
    const nameIn = el('input', { type: 'text', autocomplete: 'off', maxlength: 60, placeholder: '화면에 보일 이름' });
    const info = el('p', { class: 'p-found', role: 'status' });
    const checkBtn = el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => check() }, '확인');
    const seg = el('div');
    const drawSeg = () => {
      seg.replaceChildren(segmented('시장', [['KR', '국내'], ['US', '미국']], market, (v) => { market = v; found = null; info.textContent = ''; drawSeg(); }));
      codeIn.placeholder = market === 'KR' ? '6자리 코드 (예: 360750)' : '티커 (예: VOO)';
    };
    const box = el('div', { class: 'p-new' }, seg, el('div', { class: 'field' }, el('span', null, '종목 코드'), el('div', { class: 'p-code' }, codeIn, checkBtn)), info, field('이름', nameIn));
    codeIn.setAttribute('aria-label', '종목 코드');
    function toggle() { box.hidden = select.value !== '+'; if (onchange) onchange(select.value); }
    async function check() {
      if (!codeIn.value.trim()) { info.textContent = '종목 코드를 적어 주세요.'; return; }
      checkBtn.disabled = true; info.textContent = '찾는 중…';
      const asked = market + codeIn.value;
      const { data, error } = await state.sb.functions.invoke('pf-refresh', { body: { action: 'lookup', market, code: codeIn.value } });
      checkBtn.disabled = false;
      if (asked !== market + codeIn.value) return;
      if (error) {
        const status = error.context && error.context.status;
        info.textContent = status === 404 || status === 400 ? '이 코드로는 종목을 찾지 못했어요. 시장과 코드를 확인해 주세요.' : '지금은 확인할 수 없어요. 잠시 뒤 다시 눌러 주세요.';
        return;
      }
      found = data;
      info.textContent = `찾았어요: ${data.name} · ${priceText(data)}`;
      if (!nameIn.value.trim()) nameIn.value = data.name;
    }
    drawSeg(); toggle();
    return {
      nodes: [field('종목', select), box],
      value: () => select.value,
      problem: () => (select.value !== '+' ? '' : !found ? '종목 코드를 적고 [확인]을 눌러 주세요.' : !nameIn.value.trim() ? '종목 이름을 적어 주세요.' : ''),
      /** 고른 종목 코드(새 종목이면 먼저 등록) */
      async commit() {
        if (select.value !== '+') return select.value || null;
        if (!state.symbols.some((s) => s.symbol === found.symbol)) {
          const res = await state.sb.from('pf_symbols').insert({ symbol: found.symbol, name: nameIn.value.trim(), market, currency: found.currency });
          if (res.error && res.error.code !== '23505') ok(res);
          state.newSymbol = true;
        }
        return found.symbol;
      },
    };
  }
  /** 저장 뒤 마무리: 다시 읽고, 새 종목이면 시세도 받음 */
  async function after(msg) {
    toast(msg);
    await reload();
    if (state.newSymbol) { state.newSymbol = false; refreshQuotes(false); }
  }

  async function editHolding(p) {
    const qty = numberInput({ value: p && p.qty, decimals: 6, placeholder: '0' });
    const cost = numberInput({ value: p && p.cost, placeholder: '0' });
    const acc = p ? null : accountSelect(accountsNow());
    const pick = p ? null : symbolPicker();
    const v = await dialog({
      title: p ? nameOf(p.symbol, p.info) : '종목 추가', sm: true,
      body: [p ? el('p', { class: 'small muted' }, `${accName(p.account)} · ${code(p.symbol)}`) : [field('계좌', acc), pick.nodes],
        field('보유 수량', qty.input), field('매입금액 (원, 전체 합계)', cost.input)],
      actions: [p ? { label: '삭제', value: 'delete', cls: 'btn-ghost danger left' } : { label: '취소', value: null }, { label: '저장', cls: 'btn-primary', run: async (error) => {
        const q = qty.read(), c = cost.read();
        if (pick && pick.problem()) return void error(pick.problem());
        if (q == null || c == null) return void error('수량과 매입금액을 적어 주세요.');
        if (p) {
          const rows = ok(await state.sb.from('pf_holdings').update({ quantity: q, cost_krw: c }).eq('id', p.id).select('id'));
          if (!rows.length) return void error('이미 지워진 종목이에요. 화면을 새로 고쳐 주세요.');
        } else ok(await state.sb.from('pf_holdings').insert({ account_id: acc.value, symbol: await pick.commit(), quantity: q, cost_krw: c }));
        return 'saved';
      } }],
    });
    if (v === 'saved') return after('저장했어요.');
    if (v !== 'delete') return;
    if (!(await confirmBox('종목 삭제', `${accName(p.account)}의 ${nameOf(p.symbol, p.info)} ${qtyText(p.qty)}를 목록에서 지울까요? 되돌릴 수 없어요.`, '삭제'))) return;
    try { ok(await state.sb.from('pf_holdings').delete().eq('id', p.id)); } catch (e) { return toast(errText(e), true); }
    after('지웠어요.');
  }

  async function addBuy() {
    const acc = accountSelect(state.accounts.filter((a) => a.plan === 'save'));
    const day = el('input', { type: 'date', value: seoulDay(), max: seoulDay() });
    const amount = numberInput({ placeholder: '예: 500,000' });
    const qty = numberInput({ decimals: 6, placeholder: '0' });
    const memo = el('input', { type: 'text', maxlength: 200, autocomplete: 'off', placeholder: '없어도 돼요' });
    const apply = el('input', { type: 'checkbox', checked: true });
    const qtyField = field('산 수량', qty.input);
    const applyField = el('label', { class: 'check' }, apply, '보유 수량·매입금액에도 더하기');
    const pick = symbolPicker({ none: '종목 없이 금액만', onchange: (v) => { qtyField.hidden = applyField.hidden = v === ''; } });
    const v = await dialog({
      title: '적립 기록 추가', sm: true,
      body: [el('div', { class: 'two-col' }, field('계좌', acc), field('날짜', day)), pick.nodes, field('투자금액 (원)', amount.input), qtyField, field('메모', memo), applyField],
      actions: [{ label: '취소', value: null }, { label: '저장', cls: 'btn-primary', run: async (error) => {
        const withSymbol = pick.value() !== '', a = amount.read(), q = withSymbol ? qty.read() : null;
        if (!day.value || day.value > seoulDay()) return void error('날짜를 확인해 주세요.');
        if (pick.problem()) return void error(pick.problem());
        if (!a) return void error('투자금액을 적어 주세요.');
        if (withSymbol && apply.checked && !q) return void error('보유 내역에 더하려면 산 수량이 필요해요.');
        ok(await state.sb.rpc('pf_add_buy', { p_account: acc.value, p_day: day.value, p_symbol: withSymbol ? await pick.commit() : null, p_quantity: q || null, p_amount: a, p_memo: memo.value.trim(), p_apply: withSymbol && apply.checked }));
        return day.value.slice(0, 7);
      } }],
    });
    if (!v) return;
    if (state.openMonths) state.openMonths.add(v);
    after('기록했어요.');
  }
  async function removeBuy(b) {
    const extra = b.applied ? ' 보유 수량과 매입금액에서도 함께 빠져요.' : '';
    if (!(await confirmBox('적립 기록 삭제', `${dayText(b.day)} ${won(Number(b.amount_krw))} 기록을 지울까요?${extra}`, '삭제'))) return;
    try { ok(await state.sb.rpc('pf_remove_buy', { p_id: b.id })); } catch (e) { return toast(errText(e), true); }
    after('지웠어요.');
  }

  async function editTargets() {
    const list = [...new Set(state.holdings.map((h) => h.symbol).concat(state.targets.map((t) => t.symbol)))]
      .map((symbol) => state.symbols.find((s) => s.symbol === symbol)).filter(Boolean);
    const now = new Map(model().rows.map((r) => [r.symbol, r.weight]));
    list.sort((a, b) => (now.get(b.symbol) || 0) - (now.get(a.symbol) || 0));
    const goal = new Map(state.targets.map((t) => [t.symbol, Number(t.pct)]));
    const sum = el('p', { class: 'p-goal-sum', role: 'status' });
    const rows = list.map((s) => ({ s, num: numberInput({ value: goal.get(s.symbol), decimals: 2, placeholder: '–' }) }));
    const total = () => Math.round(rows.reduce((a, r) => a + (r.num.read() || 0), 0) * 100) / 100;
    const draw = () => { const t = total(); sum.textContent = `합계 ${t}%` + (t > 100 ? ' · 100%를 넘었어요' : t > 0 && t < 100 ? ` · ${Math.round((100 - t) * 100) / 100}% 남음` : ''); };
    rows.forEach((r) => r.num.input.addEventListener('input', draw)); draw();
    const v = await dialog({
      title: '목표 비중', sm: true,
      body: [el('div', { class: 'p-goals' }, rows.map((r) => el('label', null, el('span', null, r.s.name), el('small', null, `지금 ${pct(now.get(r.s.symbol) || 0)}`), r.num.input, el('span', null, '%')))), sum,
        el('p', { class: 'small muted' }, '비워 두면 목표 없음이에요. 아직 안 산 종목은 [종목 추가]에서 수량 0으로 넣으면 여기에 나와요.')],
      actions: [{ label: '취소', value: null }, { label: '저장', cls: 'btn-primary', run: async (error) => {
        if (total() > 100) return void error('합계가 100%를 넘지 않게 맞춰 주세요.');
        const keep = rows.filter((r) => r.num.read() > 0).map((r) => ({ symbol: r.s.symbol, pct: r.num.read() }));
        const drop = rows.filter((r) => !(r.num.read() > 0) && goal.has(r.s.symbol)).map((r) => r.s.symbol);
        if (keep.length) ok(await state.sb.from('pf_targets').upsert(keep, { onConflict: 'user_id,symbol' }));
        if (drop.length) ok(await state.sb.from('pf_targets').delete().in('symbol', drop));
        return true;
      } }],
    });
    if (v) after('저장했어요.');
  }

  /* ---------------- 화면 그리기 ---------------- */
  function model() {
    const positions = C.positions(state).filter((p) => !state.broker || p.account.broker === state.broker), total = C.total(positions);
    return { positions, total, rows: C.bySymbol(positions) };
  }
  /** 지금 보는 화면의 계좌: 전체 또는 고른 증권사 */
  const accountsNow = () => state.accounts.filter((a) => !state.broker || a.broker === state.broker);
  function render() {
    drawTabs();
    const m = model();
    drawStatus(); drawSummary(m); drawTrend(m); drawWeights(m); drawAccounts(m); drawHoldings(m); drawBuys();
  }

  /** 맨 위 버튼: 전체(합산) · 증권사마다 하나. 처음 열면 늘 전체 */
  function drawTabs() {
    const box = $('#p-tabs'), brokers = [...new Set(state.accounts.map((a) => a.broker))];
    if (!brokers.includes(state.broker)) state.broker = null;
    box.hidden = brokers.length < 2;
    $('#p-app').classList.toggle('by-broker', !!state.broker);
    const focused = box.contains(document.activeElement);
    box.replaceChildren(segmented('증권사', [['', '전체'], ...brokers.map((b) => [b, b])], state.broker || '', (v) => { state.broker = v || null; render(); }));
    if (focused) $('.active', box).focus();
  }

  function drawStatus() {
    const rows = used(), times = rows.map((s) => s.ok_at).filter(Boolean).sort();
    const bad = rows.filter((s) => s.error || s.price == null);
    const failed = state.callFailed || bad.length > 0;
    const up = $('#p-updated');
    up.textContent = times.length ? '마지막 갱신 ' + when(times[0]) : '';
    up.classList.toggle('is-stale', failed);
    $('#p-alert').replaceChildren(...(!failed ? [] : [el('div', { class: 's-alert' },
      el('p', { class: 's-alert-title' }, '새 시세를 받지 못했어요'),
      el('p', { class: 's-alert-text' }, (bad.length ? bad.map((s) => `${s.name}(${s.error || '아직 못 받음'})`).join(', ') + ' — ' : '') + (times.length ? `마지막으로 제대로 받은 ${when(times[0])} 값으로 보여드려요.` : '아직 받은 시세가 없어요.')))]));
  }

  function drawSummary({ total: t }) {
    const fx = state.symbols.find((s) => s.market === 'FX');
    const tile = (k, v, cls) => el('div', { class: 'p-tile' }, el('span', { class: 'p-k' }, k), el('b', { class: cls }, v));
    $('#p-sum').replaceChildren(
      el('div', { class: 'p-hero' }, el('span', { class: 'p-k' }, state.broker ? state.broker + ' 평가금액' : '총 평가금액'), el('b', null, int(t.value), el('small', null, '원'))),
      el('div', { class: 'p-tiles' }, tile('투자원금', won(t.cost)), tile('평가손익', signed(t.gain), tone(t.gain)), tile('수익률', signedPct(t.rate), tone(t.gain))),
      el('p', { class: 'p-fx' }, fx && fx.price != null ? `환율 1달러 = ${Number(fx.price).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}원` : '환율을 아직 받지 못했어요',
        t.missing ? ` · 시세가 없는 ${t.missing}건은 평가에서 뺐어요` : ''));
  }

  /** 막대·꺾은선 공용 풍선 도움말 */
  function tipFor(box) {
    const tip = el('div', { class: 'p-tip', hidden: true });
    box.append(tip);
    return {
      show(x, y, title, rows) {
        tip.replaceChildren(el('p', null, title), ...rows.map(([label, value, color]) => el('div', null, color && el('i', { style: '--c:' + color }), el('span', null, label), el('b', null, value))));
        tip.hidden = false;
        const w = tip.offsetWidth, max = box.clientWidth - w;
        tip.style.transform = `translate(${Math.max(0, Math.min(max, x + 12 + w > box.clientWidth ? x - w - 12 : x + 12))}px, ${Math.max(0, y)}px)`;
      },
      hide() { tip.hidden = true; },
    };
  }
  const miniTable = (heads, rows) => el('details', { class: 'p-tbl-toggle' }, el('summary', null, '표로 보기'),
    el('div', null, el('table', { class: 'p-mini-tbl' }, el('thead', null, el('tr', null, heads.map((h) => el('th', { scope: 'col' }, h)))),
      el('tbody', null, rows.map((r) => el('tr', null, el('th', { scope: 'row' }, r[0]), r.slice(1).map((c) => el('td', null, c))))))));

  function drawTrend({ total }) {
    const box = $('#p-trend'), wasOpen = !!$('details[open]', box);
    const ids = new Set(accountsNow().map((a) => a.id));
    const days = C.daily(state.snapshots.filter((s) => ids.has(s.account_id)), { day: seoulDay(), cost: total.cost, value: total.value, missing: total.missing });
    const month = state.view.trend === 'month';
    const pts = month ? C.monthly(days) : days.slice(-DAYS);
    const label = (p) => (month ? monthText(p.day.slice(0, 7)) : dayText(p.day)) + (p.live ? ' (지금)' : '');
    const head = el('div', { class: 'p-head' }, el('h2', null, '자산 추이'), el('div', { class: 'p-head-r' },
      segmented('추이 단위', [['day', '일별'], ['month', '월별']], state.view.trend, (v) => { state.view.trend = v; saveView(); drawTrend(model()); })));
    if (pts.length < 2) {
      const first = days[0];
      box.replaceChildren(head, el('p', { class: 'p-empty' }, !first ? '보유 종목을 넣으면 하루에 한 번 자동으로 기록해요.'
        : month ? '다음 달부터 달마다 비교할 수 있어요.' : `${dayText(first.day)}부터 기록을 시작했어요. 평일마다 하루치씩 쌓여요.`));
      return;
    }
    const chart = el('div', { class: 'p-chart' });
    box.replaceChildren(head, el('div', { class: 'p-legend' }, el('span', null, el('i', { style: '--c:var(--primary)' }), '평가금액'), el('span', null, el('i', { style: '--c:var(--p-line2)' }), '투자원금')), chart,
      miniTable([month ? '달' : '날짜', '투자원금', '평가금액', '수익률'], pts.slice().reverse().map((p) => [label(p), won(p.cost), won(p.value), p.cost > 0 ? signedPct((p.value / p.cost - 1) * 100) : '–'])));
    if (wasOpen) $('details', box).open = true;

    const W = Math.max(280, chart.clientWidth), H = W < 560 ? 220 : 260, L = 54, R = 64, T = 12, B = 26;
    const vals = pts.flatMap((p) => [p.cost, p.value]), tk = C.ticks(Math.min(...vals), Math.max(...vals));
    const lo = tk[0], hi = tk[tk.length - 1];
    const x = (i) => L + (W - L - R) * i / (pts.length - 1), y = (v) => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
    const path = (key) => pts.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p[key]).toFixed(1)).join('');
    const every = Math.max(1, Math.ceil(pts.length / Math.floor((W - L - R) / 64)));
    const last = pts[pts.length - 1], li = pts.length - 1;
    const apart = Math.abs(y(last.value) - y(last.cost)) >= 16;
    const cross = svg('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' });
    const dots = ['dc', 'dv'].map((c) => svg('circle', { class: 'dot ' + c, r: 5, visibility: 'hidden' }));
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', tabindex: 0, 'aria-label': `${label(pts[0])}부터 ${label(last)}까지 자산 추이. 지금 평가금액 ${won(last.value)}, 투자원금 ${won(last.cost)}. 화살표 키로 값을 볼 수 있어요.` },
      tk.map((v) => [svg('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }), svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, short(v))]),
      pts.map((p, i) => ((li - i) % every ? null : svg('text', { x: x(i), y: H - 6, 'text-anchor': 'middle' }, month ? `${p.day.slice(2, 4)}.${Number(p.day.slice(5, 7))}` : `${Number(p.day.slice(5, 7))}.${Number(p.day.slice(8))}`))),
      svg('path', { class: 'ln c', d: path('cost') }), svg('path', { class: 'ln v', d: path('value') }), cross,
      svg('circle', { class: 'dot dc', cx: x(li), cy: y(last.cost), r: 5 }), svg('circle', { class: 'dot dv', cx: x(li), cy: y(last.value), r: 5 }), dots,
      apart && [svg('text', { class: 'end', x: x(li) + 10, y: y(last.value) + 4 }, short(last.value)), svg('text', { class: 'end', x: x(li) + 10, y: y(last.cost) + 4 }, short(last.cost))]);
    chart.append(s);
    const tip = tipFor(chart);
    let at = -1;
    const show = (i) => {
      at = i;
      const p = pts[i];
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i));
      dots.forEach((d, k) => { d.setAttribute('cx', x(i)); d.setAttribute('cy', y(k ? p.value : p.cost)); });
      [cross, ...dots].forEach((n) => n.setAttribute('visibility', 'visible'));
      tip.show(x(i) * chart.clientWidth / W, 8, label(p), [['평가금액', won(p.value), 'var(--primary)'], ['투자원금', won(p.cost), 'var(--p-line2)'], ['평가손익', signed(p.value - p.cost)]]);
    };
    const hide = () => { at = -1; [cross, ...dots].forEach((n) => n.setAttribute('visibility', 'hidden')); tip.hide(); };
    const move = (e) => { const r = s.getBoundingClientRect(); show(Math.max(0, Math.min(li, Math.round(((e.clientX - r.left) * W / r.width - L) / (W - L - R) * li)))); };
    s.addEventListener('pointermove', move); s.addEventListener('pointerdown', move);
    s.addEventListener('pointerleave', hide); s.addEventListener('blur', hide);
    s.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!step) return;
      e.preventDefault(); show(Math.max(0, Math.min(li, (at < 0 ? li + (step < 0 ? 1 : 0) : at) + step)));
    });
  }

  /** 증권사 화면의 파이 그래프: 그 증권사 안에서 종목마다 차지하는 비율 */
  function drawPie({ rows }) {
    const box = $('#p-weight'), head = el('div', { class: 'p-head' }, el('h2', null, '종목별 비율'));
    const list = C.slices(rows, 8);
    if (!list.length) return box.replaceChildren(head, el('p', { class: 'p-empty' }, rows.length ? '아직 받은 시세가 없어요.' : '보유 종목이 없어요.'));
    const R = 84, xy = (deg, r) => { const a = (deg - 90) * Math.PI / 180; return [(Math.cos(a) * r).toFixed(2), (Math.sin(a) * r).toFixed(2)]; };
    const name = (p) => (p.symbol ? nameOf(p.symbol, p.info) : `기타 ${p.count}종목`), color = (i) => `var(--p-s${i + 1})`;
    const chart = el('div', { class: 'p-pie' }), tip = tipFor(chart);
    const light = (i) => { box.querySelectorAll('[data-i]').forEach((x) => x.classList.toggle('dim', i != null && x.dataset.i !== String(i))); };
    let from = 0;
    const parts = list.map((p, i) => {
      const to = from + p.pct * 3.6, mid = (from + to) / 2, [x1, y1] = xy(from, R), [x2, y2] = xy(to, R), [tx, ty] = xy(mid, R + 15);
      const show = () => { light(i); tip.show((Number(xy(mid, R * 0.6)[0]) + 120) * chart.clientWidth / 240, (Number(xy(mid, R * 0.6)[1]) + 112) * chart.clientWidth / 240 - 24, name(p), [['비율', pct(p.pct), color(i)], ['평가금액', won(p.value)]]); };
      const hide = () => { light(null); tip.hide(); };
      const shape = { 'data-i': i, class: 'slice', style: '--c:' + color(i), tabindex: 0, role: 'img', 'aria-label': `${name(p)} ${pct(p.pct)}, ${won(p.value)}`, onpointerenter: show, onpointerdown: show, onfocus: show, onpointerleave: hide, onblur: hide };
      const out = [list.length === 1 ? svg('circle', { ...shape, r: R }) : svg('path', { ...shape, d: `M0 0L${x1} ${y1}A${R} ${R} 0 ${to - from > 180 ? 1 : 0} 1 ${x2} ${y2}Z` }),
        p.pct >= 5 && svg('text', { x: tx, y: Number(ty) + 4, 'text-anchor': Math.abs(tx) < 18 ? 'middle' : tx > 0 ? 'start' : 'end' }, Math.round(p.pct) + '%')];
      from = to;
      return out;
    });
    chart.prepend(svg('svg', { viewBox: '-120 -112 240 224', role: 'group', 'aria-label': `${state.broker} 종목별 비율` }, parts.map((p) => p[0]), parts.map((p) => p[1])));
    const missing = rows.filter((r) => r.value == null).length;
    box.replaceChildren(head, el('div', { class: 'p-pie-wrap' }, chart, el('ul', { class: 'p-pie-list' }, list.map((p, i) =>
      el('li', { 'data-i': i, onpointerenter: () => light(i), onpointerleave: () => light(null) }, el('i', { style: '--c:' + color(i) }), el('span', null, name(p)), el('b', null, pct(p.pct)), el('small', null, won(p.value)))))),
    ...(missing ? [el('p', { class: 'p-bar-s' }, `시세가 없는 ${missing}종목은 뺐어요`)] : []));
  }

  function drawWeights({ rows }) {
    if (state.broker) return drawPie({ rows });
    const list = C.weights(rows, state.targets, state.symbols), hasGoal = list.some((r) => r.target != null);
    const max = Math.max(1, ...list.map((r) => Math.max(r.weight || 0, r.target || 0)));
    const head = el('div', { class: 'p-head' }, el('h2', null, '종목별 비중'), state.holdings.length > 0 && el('div', { class: 'p-head-r' }, el('button', { type: 'button', class: 'btn btn-ghost p-btn', onclick: editTargets }, icon('goal'), '목표 비중')));
    $('#p-weight').replaceChildren(head, ...(!list.length ? [el('p', { class: 'p-empty' }, '보유 종목이 없어요.')] : [
      hasGoal && el('div', { class: 'p-legend' }, el('span', null, el('i', { style: '--c:var(--primary)' }), '현재'), el('span', null, el('i', { class: 'mark', style: '--c:var(--text)' }), '목표')),
      el('ul', { class: 'p-bars' }, list.map((r) => el('li', null,
        el('div', { class: 'p-bar-t' }, el('span', null, nameOf(r.symbol, r.info)), el('b', null, r.weight == null ? '시세 없음' : pct(r.weight))),
        el('div', { class: 'p-track', 'aria-hidden': 'true' }, r.weight > 0 && el('div', { class: 'fill', style: `width:${r.weight / max * 100}%` }), r.target != null && el('div', { class: 'goal', style: `left:${r.target / max * 100}%` })),
        el('div', { class: 'p-bar-s' }, won(r.value), r.target != null && ` · 목표 ${pct(r.target)}`, r.diff != null && (Math.abs(r.diff) < 0.05 ? ' · 목표와 같음' : ` · ${pct(r.diff)}p ${r.diff > 0 ? '많음' : '모자람'}`))))),
    ]).filter(Boolean));
  }

  const gainText = (t) => el('span', { class: tone(t.gain) }, t.missing && !t.value ? '–' : `${signed(t.gain)} (${signedPct(t.rate)})`);
  function drawAccounts({ positions }) {
    const brokers = [...new Set(accountsNow().map((a) => a.broker))];
    $('#p-accounts').replaceChildren(el('div', { class: 'p-head' }, el('h2', null, state.broker ? '계좌별' : '증권사·계좌별')), ...brokers.map((b) => {
      const accs = state.accounts.filter((a) => a.broker === b), t = C.total(positions.filter((p) => p.account.broker === b));
      return el('div', { class: 'p-broker' }, el('div', { class: 'p-row' }, el('span', null, b), el('span', null, won(t.value))),
        accs.map((a) => {
          const mine = positions.filter((p) => p.account.id === a.id), at = C.total(mine);
          return el('div', { class: 'p-acc' }, el('div', { class: 'p-row' }, el('span', null, a.name), el('span', null, mine.length ? won(at.value) : '아직 없음')),
            mine.length > 0 && [el('div', { class: 'p-row' }, el('span', null, '원금 ' + won(at.cost)), gainText(at)),
              el('div', { class: 'p-row' }, el('span', null, `${mine.length}종목`), el('span', null, a.as_of ? `${dayText(a.as_of)} 기준` : ''))]);
        }));
    }));
  }

  function drawHoldings({ positions, rows }) {
    const split = state.view.hold === 'acc';
    const head = el('div', { class: 'p-head' }, el('h2', null, '보유 종목'),
      segmented('보기', [['sum', '종목 합산'], ['acc', '계좌별']], split ? 'acc' : 'sum', (v) => { state.view.hold = v; saveView(); drawHoldings(model()); }),
      el('div', { class: 'p-head-r' }, el('button', { type: 'button', class: 'btn btn-ghost p-btn', onclick: () => editHolding(null) }, icon('plus'), '종목 추가')));
    const sum = C.total(positions).value;
    const row = (r, sub, action) => el('tr', null,
      el('td', { class: 'name' }, el('b', null, nameOf(r.symbol, r.info)), el('small', null, sub)),
      el('td', { class: 'qty' }, qtyText(r.qty), el('small', null, priceText(r.info))),
      el('td', { class: 'cost', 'data-k': '매입' }, won(r.cost)),
      el('td', { class: 'val r' }, el('b', null, won(r.value))),
      el('td', { class: 'gain r ' + tone(r.gain) }, signed(r.gain), el('small', { class: tone(r.gain) }, signedPct(r.rate))),
      el('td', { class: 'wt r', 'data-k': '비중' }, pct(r.weight)),
      split && el('td', { class: 'act' }, action));
    let body;
    if (!split) body = rows.map((r) => row(r, code(r.symbol) + (r.rows.length > 1 ? ` · 계좌 ${r.rows.length}곳` : '')));
    else body = accountsNow().map((a) => {
      const mine = positions.filter((p) => p.account.id === a.id).sort((x, y) => (y.value ?? -1) - (x.value ?? -1));
      return !mine.length ? null : [el('tr', { class: 'p-group' }, el('td', { colspan: 7 }, accName(a))), mine.map((p) => {
        const gain = p.value == null ? null : p.value - p.cost;
        return row({ ...p, gain, rate: gain == null || !p.cost ? null : gain / p.cost * 100, weight: p.value == null || !sum ? null : p.value / sum * 100 }, code(p.symbol),
          el('button', { type: 'button', class: 'p-edit', title: '고치기', 'aria-label': `${nameOf(p.symbol, p.info)} 고치기`, onclick: () => editHolding(p) }, icon('pen')));
      })];
    });
    $('#p-holdings').replaceChildren(head, positions.length
      ? el('table', { class: 'p-table' }, el('thead', null, el('tr', null, ['종목', '수량 · 현재가', '매입금액', '평가금액', '평가손익', '비중'].map((h) => el('th', { scope: 'col' }, h)), split && el('th', { 'aria-label': '고치기' }))), el('tbody', null, body))
      : el('p', { class: 'p-empty' }, '보유 종목이 없어요. [종목 추가]로 넣어 주세요.'));
  }

  function drawBuys() {
    const saving = accountsNow().filter((a) => a.plan === 'save'), box = $('#p-buys');
    box.hidden = !saving.length;               // 적립하지 않는 증권사 화면에서는 숨김
    if (box.hidden) return;
    const groups = C.buysByMonth(state.buys.filter((b) => saving.some((a) => a.id === b.account_id) || !state.broker));
    if (!state.openMonths) state.openMonths = new Set(groups.slice(0, 1).map((g) => g.month));
    const head = el('div', { class: 'p-head' }, el('h2', null, '월별 적립'), el('div', { class: 'p-head-r' }, el('button', { type: 'button', class: 'btn btn-ghost p-btn', onclick: addBuy }, icon('plus'), '기록 추가')));
    if (!groups.length) { box.replaceChildren(head, el('p', { class: 'p-empty' }, '나무증권에서 적립한 날과 금액을 적으면 달마다 모아 보여드려요.')); return; }
    const chart = el('div', { class: 'p-chart' });
    const symOf = (b) => state.symbols.find((s) => s.symbol === b.symbol);
    const list = el('div', { class: 'p-months' }, groups.map((g) => el('details', { open: state.openMonths.has(g.month), ontoggle: (e) => { if (e.target.open) state.openMonths.add(g.month); else state.openMonths.delete(g.month); } },
      el('summary', null, icon('next'), monthText(g.month), el('b', null, won(g.sum))),
      g.items.map((b) => {
        const acc = state.accounts.find((a) => a.id === b.account_id);
        return el('div', { class: 'p-buy' }, el('div', null, b.symbol ? nameOf(b.symbol, symOf(b)) + (b.quantity ? ' ' + qtyText(Number(b.quantity)) : '') : '금액만 기록',
          el('small', null, [dayText(b.day), accName(acc), b.memo].filter(Boolean).join(' · '))), el('b', null, won(Number(b.amount_krw))),
        el('button', { type: 'button', class: 'p-edit', title: '삭제', 'aria-label': `${dayText(b.day)} 적립 기록 삭제`, onclick: () => removeBuy(b) }, icon('trash')));
      }))));
    box.replaceChildren(head, chart, list);

    const months = C.lastMonths(groups, seoulDay(), 12), W = Math.max(280, chart.clientWidth), H = 180, L = 54, R = 8, T = 20, B = 26;
    const tk = C.ticks(0, Math.max(...months.map((m) => m.sum), 10000)), hi = tk[tk.length - 1];
    const slot = (W - L - R) / 12, bw = Math.min(24, slot * 0.6), y = (v) => T + (H - T - B) * (1 - v / hi);
    const tip = tipFor(chart), top = Math.max(...months.map((m) => m.sum));
    chart.prepend(svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': '최근 12달 월별 적립금액' },
      tk.map((v) => [svg('line', { class: 'grid', x1: L, x2: W - R, y1: y(v), y2: y(v) }), svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, short(v))]),
      months.map((m, i) => {
        const cx = L + slot * (i + 0.5), h = y(0) - y(m.sum), r = Math.min(4, h), x0 = cx - bw / 2;
        const show = () => tip.show(cx * chart.clientWidth / W, 0, monthText(m.month), [['적립금액', won(m.sum)]]);
        return [svg('rect', { class: 'slot', x: L + slot * i, y: T, width: slot, height: H - T - B, tabindex: 0, role: 'img', 'aria-label': `${monthText(m.month)} ${won(m.sum)}`, onpointerenter: show, onfocus: show, onpointerleave: tip.hide, onblur: tip.hide }),
          m.sum > 0 && svg('path', { class: 'col', 'pointer-events': 'none', d: `M${x0} ${y(0)}v${-(h - r)}q0 ${-r} ${r} ${-r}h${bw - 2 * r}q${r} 0 ${r} ${r}v${h - r}z` }),
          m.sum > 0 && m.sum === top && months.findIndex((k) => k.sum === top) === i && svg('text', { class: 'end', x: cx, y: y(m.sum) - 6, 'text-anchor': 'middle' }, short(m.sum)),
          (W >= 560 || i % 2 === 1) && svg('text', { x: cx, y: H - 6, 'text-anchor': 'middle' }, `${Number(m.month.slice(5))}월`)];
      })));
  }

  /* ---------------- 시작 ---------------- */
  function show(which) {
    for (const id of ['boot', 'login', 'denied', 'fatal', 'app']) $('#p-' + id).hidden = id !== which;
    $('#p-refresh').hidden = which !== 'app';
    state.ready = which === 'app';
    if (which === 'login') {        // 로그아웃하면 화면에서 금액을 치움
      state.broker = null;
      for (const id of ['tabs', 'alert', 'sum', 'trend', 'weight', 'accounts', 'holdings', 'buys']) $('#p-' + id).replaceChildren();
      $('#p-updated').textContent = '';
      document.querySelectorAll('.modal').forEach((m) => m.remove());
      for (const c of document.body.children) c.inert = false;
      document.body.classList.remove('modal-open');
      Object.assign(state, { holdings: [], buys: [], targets: [], snapshots: [] });
    }
  }
  const oldQuotes = () => used().some((s) => !s.tried_at || Date.now() - Date.parse(s.tried_at) > STALE_MS);

  async function boot() {
    let cfg = window.MW_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      try { const s = JSON.parse(localStorage.getItem('mw-config')); if (s) cfg = { SUPABASE_URL: s.url, SUPABASE_ANON_KEY: s.key }; } catch (e) {}
    }
    $('#p-retry').addEventListener('click', () => location.reload());
    $('#p-refresh').addEventListener('click', () => refreshQuotes(true));
    if (!window.supabase || !cfg.SUPABASE_URL) return show('fatal');
    state.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'mw-auth', storage: authStorage },
    });
    let session = null;
    try { session = (await state.sb.auth.getSession()).data.session; } catch (e) {}
    if (!session) return show('login');
    state.sb.auth.onAuthStateChange((ev, s) => { if (ev === 'SIGNED_OUT' || !s) show('login'); });
    try { await loadAll(); } catch (e) { return show(isAuthError(e) ? 'login' : 'fatal'); }
    if (!state.accounts.length) return show('denied');
    show('app'); render();
    if (oldQuotes()) refreshQuotes(false);

    let width = $('#p-trend').clientWidth;
    new ResizeObserver(() => { const w = $('#p-trend').clientWidth; if (state.ready && w && w !== width) { width = w; drawTrend(model()); drawBuys(); } }).observe($('#p-app'));
    document.addEventListener('visibilitychange', async () => {
      if (document.visibilityState !== 'visible' || !state.ready || $('.modal') || Date.now() - state.loadedAt < 60000) return;
      try { await loadAll(); render(); } catch (e) { return; }
      if (oldQuotes()) refreshQuotes(false);
    });
  }
  document.addEventListener('DOMContentLoaded', boot);
})();
