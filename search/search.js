/* =====================================================================
   지적 이력 검색 (개인용)
   - 워크스페이스와 같은 Supabase 프로젝트·같은 로그인(storageKey 'mw-auth')을 씀
   - 읽기 전용: 표 hyg_findings / hyg_checklist_items / hyg_sync / 보기 hyg_inspectors
   - 데이터는 RLS로 등록된 계정만 보임 (로그아웃·다른 계정 = 0건)
   ===================================================================== */
(function () {
  'use strict';

  const PAGE = 50;
  const COLS = 'id,inspection_key,inspected_on,inspector,store_code,store_name,major,grade,mid,item,item_no,comment,detail';
  const PERIODS = [
    { k: '3m', label: '3개월', months: 3 },
    { k: '6m', label: '6개월', months: 6 },
    { k: '1y', label: '1년', months: 12 },
    { k: '2y', label: '2년', months: 24 },
    { k: 'all', label: '전체', months: 0 },
  ];
  const DEFAULT_PERIOD = '2y';
  const STALE_HOURS = 24;        // 평일 이만큼 새 자료가 없으면 경고
  const MAJORS = ['중대법규', '기타법규', '위생관리'];
  const MAJOR_SHORT = { 중대법규: '중대', 기타법규: '기타', 위생관리: '위생' };
  const SPACE = /[\s 　​]/;          // DB search_text 와 같은 기준
  const SPACES = /[\s 　​]+/;
  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

  const $ = (s, el) => (el || document).querySelector(s);

  const state = {
    sb: null,
    checklist: new Map(),   // 'major|no' → {mid,title}
    checklistRows: [],
    inspectors: null,
    q: '', terms: [],
    period: DEFAULT_PERIOD, inspector: '', item: { major: '', no: 0 },
    rows: [], total: 0, offset: 0, hasMore: false,
    reqId: 0, others: new Map(), syncAt: 0,
  };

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
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
  }
  const svg = (path) => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = path;
    return s;
  };
  const ICON = {
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    down: '<path d="M6 9l6 6 6-6"/>',
    up: '<path d="M18 15l-6-6-6 6"/>',
  };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  function periodFrom(k) {
    const p = PERIODS.find((x) => x.k === k);
    if (!p || !p.months) return null;
    const d = new Date();
    d.setMonth(d.getMonth() - p.months);
    return ymd(d);
  }
  function fmtShort(s) {            // 올해 'MM/DD', 그 전 'YY/MM/DD'
    if (!s) return '';
    const [y, m, d] = s.split('-');
    return Number(y) === new Date().getFullYear() ? `${m}/${d}` : `${y.slice(2)}/${m}/${d}`;
  }
  function fmtLong(s) {
    if (!s) return '';
    const [y, m, d] = s.split('-').map(Number);
    return `${s} (${WEEK[new Date(y, m - 1, d).getDay()]})`;
  }
  function fmtStamp(iso) {          // 한국 시각 'MM/DD HH:MM'
    const parts = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(new Date(iso)).reduce((o, p) => (o[p.type] = p.value, o), {});
    return `${parts.month}/${parts.day} ${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
  }
  const shortTitle = (t) => { const s = String(t || '').replace(/\s*\([^()]*\)\s*$/, '').trim(); return s || String(t || ''); };

  function parseTerms(q) {
    const out = [];
    for (const raw of String(q || '').split(SPACES)) {
      const t = raw.toLowerCase().replace(/\*/g, '');
      if (t && !out.includes(t)) out.push(t);
    }
    return out.slice(0, 8);
  }
  const likeEsc = (t) => t.replace(/[\\%_]/g, (m) => '\\' + m);

  /** 띄어쓰기를 무시하고 검색어 부분을 <mark> 로 감싼 조각 */
  function highlight(text, terms) {
    const frag = document.createDocumentFragment();
    text = String(text || '');
    if (!terms.length || !text) { frag.append(text); return frag; }
    let flat = ''; const map = [];
    for (let i = 0; i < text.length; i++) {
      if (SPACE.test(text[i])) continue;
      const low = text[i].toLowerCase();
      for (let j = 0; j < low.length; j++) { flat += low[j]; map.push(i); }
    }
    const on = new Uint8Array(text.length);
    for (const t of terms) {
      let from = 0, at;
      while ((at = flat.indexOf(t, from)) !== -1) {
        const a = map[at], b = map[at + t.length - 1];
        for (let i = a; i <= b; i++) on[i] = 1;
        from = at + 1;
      }
    }
    let i = 0;
    while (i < text.length) {
      let j = i; const v = on[i];
      while (j < text.length && on[j] === v) j++;
      const part = text.slice(i, j);
      frag.append(v ? el('mark', null, part) : part);
      i = j;
    }
    return frag;
  }

  function itemLabel(r) {
    const ck = r.item_no ? state.checklist.get(`${r.major}|${r.item_no}`) : null;
    let name = r.item || (ck && ck.title) || r.mid || '';
    if (r.major === '위생관리') {
      name = shortTitle(name);
      return r.item_no ? `${r.item_no}. ${name}` : (name || '위생관리');
    }
    return `[${MAJOR_SHORT[r.major] || r.major}] ${name || r.major}`;
  }
  function itemPath(r) {
    const ck = r.item_no ? state.checklist.get(`${r.major}|${r.item_no}`) : null;
    const mid = r.mid || (ck && ck.mid) || '';
    let title = r.item || (ck && ck.title) || '';
    if (r.major === '위생관리' && ck) title = ck.title;
    if (r.item_no && r.major === '위생관리') title = `${r.item_no}. ${title}`;
    return [r.major, mid, title].filter(Boolean).join(' › ');
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 아래 방식으로 */ }
    try {
      const ta = el('textarea', { readonly: true, style: 'position:fixed;top:0;left:0;opacity:0;font-size:16px' });
      ta.value = text; document.body.append(ta);
      ta.select(); ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy'); ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  const isAuthError = (res) => res && (res.status === 401 || (res.error && /JWT|jwt|PGRST30[1-3]/.test(`${res.error.code} ${res.error.message}`)));

  /* ---------------- 화면 전환 ---------------- */
  function show(which) {
    $('#s-boot').hidden = which !== 'boot';
    $('#s-login').hidden = which !== 'login';
    $('#s-denied').hidden = which !== 'denied';
    $('#s-app').hidden = which !== 'app';
    $('#s-controls').hidden = which !== 'app';
    if (which !== 'app') { $('#s-updated').textContent = ''; $('#s-alert').hidden = true; }
  }
  function fatal(msg) {
    show('denied');
    $('#s-denied .s-state-title').textContent = msg;
    $('#s-denied .muted').textContent = '잠시 뒤 다시 열어 주세요.';
  }

  /* ---------------- 시작 ---------------- */
  async function boot() {
    let cfg = window.MW_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      try { const s = JSON.parse(localStorage.getItem('mw-config')); if (s) cfg = { SUPABASE_URL: s.url, SUPABASE_ANON_KEY: s.key }; } catch (e) {}
    }
    if (!window.supabase || !cfg.SUPABASE_URL) return fatal('인터넷 연결을 확인해 주세요');

    state.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'mw-auth', storage: authStorage },
    });

    let session = null;
    try { session = (await state.sb.auth.getSession()).data.session; } catch (e) {}
    if (!session) return show('login');
    state.sb.auth.onAuthStateChange((ev, s) => { if (ev === 'SIGNED_OUT' || !s) show('login'); });

    // 번호표 (권한 확인 겸: 등록된 계정이면 항상 있음)
    const ck = await state.sb.from('hyg_checklist_items').select('major,item_no,mid,title');
    if (isAuthError(ck)) return show('login');
    if (ck.error) return fatal('불러오지 못했어요');
    if (!ck.data.length) return show('denied');
    state.checklistRows = ck.data.sort((a, b) => MAJORS.indexOf(a.major) - MAJORS.indexOf(b.major) || a.item_no - b.item_no);
    for (const r of state.checklistRows) state.checklist.set(`${r.major}|${r.item_no}`, r);

    show('app');
    bindUI();
    loadSync();
    runSearch(true);
  }

  // 주말(토·일, 한국 시각)을 뺀 지난 시간(시) — 회사 PC는 평일에만 켜짐
  function weekdayHoursSince(iso, now) {
    const KST = 9 * 3600e3, DAY = 86400e3;
    let t = new Date(iso).getTime() + KST;
    const end = now + KST;
    let sum = 0;
    if (!(t < end)) return 0;
    while (t < end) {
      const dayStart = Math.floor(t / DAY) * DAY;
      const next = Math.min(dayStart + DAY, end);
      const dow = new Date(dayStart).getUTCDay();
      if (dow !== 0 && dow !== 6) sum += next - t;
      t = next;
    }
    return sum / 3600e3;
  }

  // 경고 고르기: 마지막 기록이 실패 > 평일 하루(24시간) 넘게 새 자료 없음
  function syncAlert(lastOk, last, now) {
    const okAt = lastOk ? new Date(lastOk.ran_at).getTime() : 0;
    if (last && last.ok === false && new Date(last.ran_at).getTime() > okAt) {
      const msg = String(last.message || '').replace(/\s+/g, ' ').trim();
      return {
        title: '최근 자동 수집이 실패했어요',
        lines: [`${fmtStamp(last.ran_at)} · ${msg.length > 120 ? msg.slice(0, 119) + '…' : (msg || '이유 없음')}`,
          lastOk ? `마지막 성공 ${fmtStamp(lastOk.ran_at)} · 회사 PC 자동 등록 탭을 확인해 주세요` : '회사 PC 자동 등록 탭을 확인해 주세요'],
      };
    }
    if (lastOk && weekdayHoursSince(lastOk.ran_at, now) > STALE_HOURS) {
      return {
        title: '자동 수집이 멈춘 것 같아요',
        lines: [`${fmtStamp(lastOk.ran_at)} 이후 새 자료가 없어요 (주말 빼고 하루 넘음)`,
          '회사 PC에서 그룹웨어 로그인 · 확장 프로그램(아이콘 !) · 자동 등록 탭을 확인해 주세요'],
      };
    }
    return null;
  }

  async function loadSync() {
    state.syncAt = Date.now();
    const q = () => state.sb.from('hyg_sync').select('ran_at,ok,message').order('ran_at', { ascending: false }).limit(1);
    const [okR, lastR] = await Promise.all([q().eq('ok', true), q()]);
    const box = $('#s-updated');
    const alertBox = $('#s-alert');
    box.textContent = '';
    box.classList.remove('is-stale');
    alertBox.replaceChildren();
    alertBox.hidden = true;
    if (okR.error) { box.append('최종 업데이트', el('br'), '-'); return; }
    const lastOk = okR.data[0] || null;
    box.append('최종 업데이트', el('br'), lastOk ? fmtStamp(lastOk.ran_at) : '-');
    const a = syncAlert(lastOk, lastR.error ? null : lastR.data[0], Date.now());
    if (!a) return;
    box.classList.add('is-stale');
    alertBox.append(el('p', { class: 's-alert-title', text: a.title }), ...a.lines.map((t) => el('p', { class: 's-alert-text', text: t })));
    alertBox.hidden = false;
  }

  /* ---------------- 검색 ---------------- */
  function buildQuery(offset, withCount) {
    let q = state.sb.from('hyg_findings').select(COLS, withCount ? { count: 'exact' } : {});
    const from = periodFrom(state.period);
    if (from) q = q.gte('inspected_on', from);
    if (state.inspector) q = q.eq('inspector', state.inspector);
    if (state.item.major) q = q.eq('major', state.item.major);
    if (state.item.no) q = q.eq('item_no', state.item.no);
    for (const t of state.terms) q = q.ilike('search_text', `%${likeEsc(t)}%`);
    return q.order('inspected_on', { ascending: false })
      .order('inspection_key', { ascending: true })
      .order('item_no', { ascending: true, nullsFirst: true })
      .order('id', { ascending: true })
      .range(offset, offset + PAGE - 1);
  }

  async function runSearch(reset) {
    const id = ++state.reqId;
    if (reset) {
      state.offset = 0;
      $('#s-count').textContent = '';
      $('#s-list').replaceChildren();
      $('#s-foot').replaceChildren(el('div', { class: 's-loading' }, el('div', { class: 'spinner' })));
    } else {
      const b = $('#s-foot .s-more'); if (b) { b.disabled = true; b.textContent = '불러오는 중…'; }
    }
    let res;
    try { res = await buildQuery(state.offset, reset); } catch (e) { res = { error: e }; }
    if (id !== state.reqId) return;                     // 더 새 검색이 시작됨
    if (isAuthError(res)) return show('login');
    if (res.error) return renderError(reset);

    const rows = res.data || [];
    if (reset) { state.rows = rows; state.total = typeof res.count === 'number' ? res.count : rows.length; state.others.clear(); }
    else state.rows.push(...rows);
    state.offset += rows.length;
    state.hasMore = rows.length === PAGE && state.offset < state.total;
    render(rows, reset);
  }

  function render(rows, reset) {
    const list = $('#s-list');
    if (reset) {
      $('#s-count').textContent = `${state.total.toLocaleString('ko-KR')}건 · 최신순`;
      list.replaceChildren();
      if (!state.total) {
        list.append(el('li', { class: 's-empty' },
          el('b', null, state.terms.length ? '검색 결과가 없어요' : '이 조건에 맞는 지적이 없어요'),
          state.period !== 'all' ? '기간을 늘리거나 다른 말로 찾아보세요.' : '다른 말로 찾아보세요.'));
      }
    }
    for (const r of rows) list.append(card(r));
    const foot = $('#s-foot');
    foot.replaceChildren();
    if (state.hasMore) {
      foot.append(el('button', { type: 'button', class: 's-more', onclick: () => runSearch(false) },
        `더 보기 (${Math.min(PAGE, state.total - state.offset).toLocaleString('ko-KR')}건)`));
    } else if (state.total > PAGE) {
      foot.append(el('span', { class: 's-end' }, '마지막 결과예요'));
    }
  }

  function renderError(reset) {
    const foot = $('#s-foot');
    if (reset) $('#s-list').replaceChildren();
    foot.replaceChildren(el('div', { class: 's-error' },
      '불러오지 못했어요. 인터넷 연결을 확인해 주세요.', el('br'),
      el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => runSearch(reset) }, '다시 시도')));
  }

  function card(r) {
    const li = el('li', { class: 's-card', 'data-id': r.id });
    const cmt = el('p', { class: 's-cmt' }); cmt.append(highlight(r.comment, state.terms));
    const dot = () => el('span', { class: 's-dot', 'aria-hidden': 'true' }, '·');
    const meta = el('p', { class: 's-meta' },
      el('span', { class: 's-item' }, itemLabel(r)), dot(),
      r.inspector, dot(), fmtShort(r.inspected_on), dot(), r.store_name);

    const copyBtn = el('button', { type: 'button', class: 's-btn s-copy', 'aria-label': '지적 내용 복사' }, svg(ICON.copy), el('span', null, '복사'));
    let timer = 0;
    copyBtn.addEventListener('click', async () => {
      const ok = await copyText(r.comment || '');
      clearTimeout(timer);
      copyBtn.replaceChildren(svg(ok ? ICON.check : ICON.copy), el('span', null, ok ? '복사됨' : '복사 실패'));
      copyBtn.classList.toggle('done', ok);
      timer = setTimeout(() => { copyBtn.replaceChildren(svg(ICON.copy), el('span', null, '복사')); copyBtn.classList.remove('done'); }, 1500);
    });

    const detailBox = el('div', { class: 's-detail', hidden: true });
    const moreBtn = el('button', { type: 'button', class: 's-btn s-toggle', 'aria-expanded': 'false' }, svg(ICON.down), el('span', null, '자세히'));
    moreBtn.addEventListener('click', () => {
      const open = detailBox.hidden;
      detailBox.hidden = !open;
      li.classList.toggle('open', open);
      moreBtn.setAttribute('aria-expanded', String(open));
      moreBtn.replaceChildren(svg(open ? ICON.up : ICON.down), el('span', null, open ? '접기' : '자세히'));
      if (open && !detailBox.childElementCount) fillDetail(detailBox, r);
    });

    li.append(cmt, meta, el('div', { class: 's-actions' }, copyBtn, moreBtn), detailBox);
    return li;
  }

  function fillDetail(box, r) {
    const dl = el('dl', { class: 's-dl' });
    const row = (k, v, cls) => { if (v != null && String(v).trim() !== '') dl.append(el('dt', null, k), el('dd', { class: cls || null }, v)); };
    const d = (r.detail && typeof r.detail === 'object') ? r.detail : {};
    row('날짜', fmtLong(r.inspected_on));
    row('점포', r.store_code ? `${r.store_name} (${r.store_code})` : r.store_name);
    row('점검자', r.inspector);
    row('유형', [r.grade, d['위반유형']].filter(Boolean).join(' · '));
    row('항목', itemPath(r), 's-path');
    const full = el('dd'); full.append(highlight(r.comment, state.terms));
    dl.append(el('dt', null, '내용'), full);
    row('개선 요청', d['개선요청'] || d['개선 요청']);
    const skip = new Set(['위반유형', '개선요청', '개선 요청']);
    for (const [k, v] of Object.entries(d)) {
      if (skip.has(k) || v == null || typeof v === 'object') continue;
      row(k, String(v));
    }
    box.append(dl);

    const sub = el('p', { class: 's-sub' }, '같은 점검의 다른 지적');
    const list = el('ul', { class: 's-others' }, el('li', { class: 'muted' }, '불러오는 중…'));
    box.append(sub, list);
    loadOthers(r).then((rows) => {
      list.replaceChildren();
      if (!rows) { list.append(el('li', { class: 'muted' }, '불러오지 못했어요')); return; }
      sub.textContent = `같은 점검의 다른 지적 (${rows.length})`;
      if (!rows.length) { list.append(el('li', { class: 'muted' }, '없음')); return; }
      for (const o of rows) {
        const t = el('span'); t.append(highlight(o.comment, state.terms));
        list.append(el('li', null, el('span', { class: 's-item' }, itemLabel(o)), t));
      }
    });
  }

  async function loadOthers(r) {
    if (state.others.has(r.id)) return state.others.get(r.id);
    const res = await state.sb.from('hyg_findings').select('id,major,grade,mid,item,item_no,comment')
      .eq('inspection_key', r.inspection_key).neq('id', r.id)
      .order('item_no', { ascending: true, nullsFirst: true }).order('id').limit(200);
    if (res.error) return null;
    const rows = res.data.sort((a, b) => MAJORS.indexOf(a.major) - MAJORS.indexOf(b.major) || (a.item_no || 0) - (b.item_no || 0));
    state.others.set(r.id, rows);
    return rows;
  }

  /* ---------------- 필터 선택 창 ---------------- */
  let sheetReturn = null;
  function openSheet(kind, trigger) {
    sheetReturn = trigger;
    const body = $('#s-sheet-body');
    body.replaceChildren();
    $('#s-sheet-title').textContent = { period: '기간', inspector: '점검자', item: '항목' }[kind];
    $('#s-sheet-back').hidden = false;
    $('#s-sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    if (kind === 'period') fillPeriod(body);
    else if (kind === 'inspector') fillInspector(body);
    else fillItem(body);
    body.scrollTop = 0;
    const sel = $('.s-opt.sel', body);
    if (sel) { sel.scrollIntoView({ block: 'center' }); sel.focus({ preventScroll: true }); }
    else $('#s-sheet-close').focus();
  }
  function closeSheet() {
    if ($('#s-sheet').hidden) return;
    $('#s-sheet').hidden = true;
    $('#s-sheet-back').hidden = true;
    document.body.style.overflow = '';
    if (sheetReturn) sheetReturn.focus({ preventScroll: true });
  }
  const opt = (label, selected, onPick, extra) => el('button', { type: 'button', class: `s-opt${selected ? ' sel' : ''}${extra ? ' ' + extra : ''}`, 'aria-pressed': String(!!selected), onclick: onPick }, ...[].concat(label));

  function fillPeriod(body) {
    for (const p of PERIODS) {
      body.append(opt([el('span', { class: 's-opt-t' }, p.k === 'all' ? '전체 기간' : `최근 ${p.label}`), p.k === DEFAULT_PERIOD ? el('span', { class: 's-opt-n' }, '기본') : null],
        state.period === p.k, () => { state.period = p.k; afterFilter(); }));
    }
  }

  async function fillInspector(body) {
    const pick = (name) => () => { state.inspector = name; afterFilter(); };
    body.append(opt(el('span', { class: 's-opt-t' }, '전체'), !state.inspector, pick('')));
    if (!state.inspectors) {
      const wait = el('div', { class: 's-loading' }, el('div', { class: 'spinner' }));
      body.append(wait);
      const res = await state.sb.from('hyg_inspectors').select('inspector,findings,last_on');
      wait.remove();
      if (res.error) { body.append(el('p', { class: 's-error' }, '불러오지 못했어요')); return; }
      state.inspectors = res.data.sort((a, b) => a.inspector.localeCompare(b.inspector, 'ko'));
    }
    if ($('#s-sheet').hidden || $('#s-sheet-title').textContent !== '점검자') return;
    const names = state.inspectors;
    const box = el('div');
    const draw = (f) => {
      box.replaceChildren();
      const ff = f.replace(SPACES, '').toLowerCase();
      for (const it of names) {
        if (ff && !it.inspector.replace(SPACES, '').toLowerCase().includes(ff)) continue;
        box.append(opt([el('span', { class: 's-opt-t' }, it.inspector), el('span', { class: 's-opt-n' }, `${it.findings.toLocaleString('ko-KR')}건`)],
          state.inspector === it.inspector, pick(it.inspector)));
      }
      if (!box.childElementCount) box.append(el('p', { class: 's-empty' }, '없어요'));
    };
    if (names.length > 12) {
      const inp = el('input', { type: 'search', placeholder: '이름 찾기', 'aria-label': '점검자 이름 찾기', autocomplete: 'off' });
      inp.addEventListener('input', () => draw(inp.value));
      body.prepend(el('div', { class: 's-sheet-find' }, inp));
    }
    draw('');
    body.append(box);
    const sel = $('.s-opt.sel', body);
    if (sel) sel.scrollIntoView({ block: 'center' });
  }

  function fillItem(body) {
    const pick = (major, no) => () => { state.item = { major, no }; afterFilter(); };
    body.append(opt(el('span', { class: 's-opt-t' }, '전체'), !state.item.major, pick('', 0)));
    for (const major of MAJORS) {
      body.append(opt(el('span', { class: 's-opt-t' }, `${major} 전체`), state.item.major === major && !state.item.no, pick(major, 0), 's-major'));
      let mid = null;
      for (const r of state.checklistRows) {
        if (r.major !== major) continue;
        if (r.mid !== mid) { mid = r.mid; body.append(el('p', { class: 's-grp' }, mid)); }
        body.append(opt(el('span', { class: 's-opt-t' }, el('span', { class: 's-no' }, `${r.item_no}.`), ' ', r.title),
          state.item.major === major && state.item.no === r.item_no, pick(major, r.item_no)));
      }
    }
  }

  function afterFilter() {
    closeSheet();
    updateChips();
    runSearch(true);
  }

  function updateChips() {
    const p = PERIODS.find((x) => x.k === state.period);
    $('#chip-period-v').textContent = p ? p.label : '';
    $('#chip-period').classList.toggle('on', state.period !== DEFAULT_PERIOD);
    $('#chip-inspector-v').textContent = state.inspector || '전체';
    $('#chip-inspector').classList.toggle('on', !!state.inspector);
    let label = '전체';
    if (state.item.major && !state.item.no) label = state.item.major;
    else if (state.item.major) label = itemLabel({ major: state.item.major, item_no: state.item.no });
    $('#chip-item-v').textContent = label;
    $('#chip-item').classList.toggle('on', !!state.item.major);
  }

  /* ---------------- 입력 연결 ---------------- */
  let bound = false;
  function bindUI() {
    if (bound) return; bound = true;
    const input = $('#s-q'), clear = $('#s-clear');
    let t = 0;
    const apply = () => {
      clearTimeout(t);
      const terms = parseTerms(input.value);
      if (terms.join('\u0001') === state.terms.join('\u0001')) return;
      state.q = input.value; state.terms = terms;
      runSearch(true);
    };
    input.addEventListener('input', () => {
      clear.hidden = !input.value;
      clearTimeout(t); t = setTimeout(apply, 300);
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); input.blur(); } });
    clear.addEventListener('click', () => { input.value = ''; clear.hidden = true; apply(); input.focus(); });

    document.querySelectorAll('.s-chip').forEach((b) => b.addEventListener('click', () => openSheet(b.dataset.sheet, b)));
    $('#s-sheet-close').addEventListener('click', closeSheet);
    $('#s-sheet-back').addEventListener('click', closeSheet);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
    const recheck = (gap) => { if (document.visibilityState === 'visible' && state.sb && Date.now() - state.syncAt > gap) loadSync(); };
    document.addEventListener('visibilitychange', () => recheck(5 * 60 * 1000));
    setInterval(() => recheck(10 * 60 * 1000), 60 * 1000);   // 켜 둔 채로 있어도 10분마다 다시 확인
    updateChips();
  }

  boot().catch(() => fatal('불러오지 못했어요'));
})();
