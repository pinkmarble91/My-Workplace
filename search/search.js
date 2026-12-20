/* =====================================================================
   지적 이력 검색 (개인용)
   - 워크스페이스와 같은 Supabase 프로젝트·같은 로그인(storageKey 'mw-auth')을 씀
   - 읽기 전용: 표 hyg_findings / hyg_checklist_items / hyg_sync / 보기 hyg_inspectors
   - '내 점검 확인': 함수 hyg_my_check (내 지적을 다른 점검자 기록과 비교 → 항목·오타 의심)
   - 데이터는 RLS로 등록된 계정만 보임 (로그아웃·다른 계정 = 0건)
   ===================================================================== */
(function () {
  'use strict';

  const PAGE = 50;
  const COLS = 'id,inspection_key,inspected_on,inspector,store_code,store_name,brand,major,grade,mid,item,item_no,comment,detail';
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
  const GRADES = [{ k: '', label: '전체' }, { k: 'MA', label: 'MA' }, { k: 'MI', label: 'MI' }, { k: 'CR', label: 'CR(법규)' }];
  const isMulti = (name) => /,/.test(name || '');
  const showName = (name) => String(name || '').split(/\s*,\s*/).join(', ');
  const SPACE = /[\s 　​]/;          // DB search_text 와 같은 기준
  const SPACES = /[\s 　​]+/;
  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
  const ME_DAYS = [{ d: 14, label: '2주' }, { d: 30, label: '1달' }];
  const ME_TTL = 10 * 60 * 1000;   // 내 점검 확인 결과를 다시 쓰는 시간
  const LS = { me: 'hyg-me', days: 'hyg-me-days', typoOk: 'hyg-typo-ok', mode: 'hyg-mode' };
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
  const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} };

  const $ = (s, el) => (el || document).querySelector(s);

  const state = {
    sb: null,
    checklist: new Map(),   // 'major|no' → {mid,title}
    checklistRows: [],
    inspectors: null, brands: null,
    q: '', terms: [],
    period: DEFAULT_PERIOD, brand: '', inspector: '', item: { major: '', no: 0 }, grade: '',
    rows: [], total: 0, offset: 0, hasMore: false,
    reqId: 0, others: new Map(), syncAt: 0,
    mode: 'search', sheet: '',
    me: '', meDays: 14, meData: null, meKey: '', meAt: 0, meReq: 0, typoOk: new Set(),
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
    right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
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
    const app = which === 'app', me = state.mode === 'me';
    $('#s-boot').hidden = which !== 'boot';
    $('#s-login').hidden = which !== 'login';
    $('#s-denied').hidden = which !== 'denied';
    $('#s-tabs').hidden = !app;
    $('#s-controls').hidden = !app || me;
    $('#s-mebar').hidden = !app || !me;
    $('#s-app').hidden = !app || me;
    $('#s-me').hidden = !app || !me;
    if (!app) { $('#s-updated').textContent = ''; $('#s-alert').hidden = true; }
  }

  function setMode(mode) {
    if (state.mode === mode) return;
    state.mode = mode;
    try { sessionStorage.setItem(LS.mode, mode); } catch (e) {}
    for (const b of document.querySelectorAll('.s-tab')) b.setAttribute('aria-selected', String(b.dataset.mode === mode));
    show('app');
    window.scrollTo(0, 0);
    if (mode === 'me') loadMe(false);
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

    state.me = lsGet(LS.me) || '';
    state.meDays = Number(lsGet(LS.days)) === 30 ? 30 : 14;
    try { state.typoOk = new Set(JSON.parse(lsGet(LS.typoOk) || '[]')); } catch (e) {}
    let mode = '';
    try { mode = sessionStorage.getItem(LS.mode); } catch (e) {}
    if (location.hash === '#me') mode = 'me';
    state.mode = mode === 'me' ? 'me' : 'search';
    for (const b of document.querySelectorAll('.s-tab')) b.setAttribute('aria-selected', String(b.dataset.mode === state.mode));

    show('app');
    bindUI();
    loadSync();
    runSearch(true);
    if (state.mode === 'me') loadMe(false);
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
    if (state.brand) q = q.eq('brand', state.brand);
    if (state.inspector) q = q.eq('inspector', state.inspector);
    if (state.item.major) q = q.eq('major', state.item.major);
    if (state.item.no) q = q.eq('item_no', state.item.no);
    if (state.grade) q = q.eq('grade', state.grade);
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

  // 귀책(법규 CR만 엑셀에 있음, 12/20 사용자 요청): '#점주, BM' → '점주, BM'
  function blameOf(r) {
    const v = r.detail && typeof r.detail === 'object' ? r.detail['귀책'] : '';
    return typeof v === 'string' ? v.replace(/#/g, '').trim() : '';
  }

  function card(r) {
    const li = el('li', { class: 's-card', 'data-id': r.id });
    const cmt = el('p', { class: 's-cmt' }); cmt.append(highlight(r.comment, state.terms));
    const dot = () => el('span', { class: 's-dot', 'aria-hidden': 'true' }, '·');
    const meta = el('p', { class: 's-meta' },
      r.grade === 'MA' || r.grade === 'MI' ? el('span', { class: `s-grade g-${r.grade}` }, r.grade) : null,
      el('span', { class: 's-item' }, itemLabel(r)), dot(),
      showName(r.inspector), dot(), fmtShort(r.inspected_on), dot(), r.store_name,
      ...(blameOf(r) ? [dot(), el('span', { class: 's-blame' }, `귀책 ${blameOf(r)}`)] : []));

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
    row('브랜드', r.brand);
    row('점검자', showName(r.inspector));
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

  /* ---------------- 내 점검 확인 ---------------- */
  const daysLabel = (d) => (ME_DAYS.find((x) => x.d === d) || ME_DAYS[0]).label;
  const typoKey = (t) => `${t.word}→${t.suggest}`;
  const liveTypos = (f) => (f.typos || []).filter((t) => !state.typoOk.has(typoKey(t)));

  function updateMeChips() {
    $('#chip-me-v').textContent = state.me || '고르기';
    $('#chip-me').classList.toggle('on', !state.me);
    $('#chip-days-v').textContent = daysLabel(state.meDays);
  }

  function pickMe(name) {
    closeSheet();
    if (!name || name === state.me) return;
    state.me = name; lsSet(LS.me, name);
    state.meData = null;
    updateMeChips();
    loadMe(true);
  }

  function fillDays(body) {
    for (const p of ME_DAYS) {
      body.append(opt([el('span', { class: 's-opt-t' }, `최근 ${p.label}`), el('span', { class: 's-opt-n' }, p.d === 14 ? '빠름' : '몇 초 더')],
        state.meDays === p.d, () => {
          closeSheet();
          if (state.meDays === p.d) return;
          state.meDays = p.d; lsSet(LS.days, String(p.d));
          updateMeChips();
          loadMe(false);
        }));
    }
  }

  async function loadMe(force) {
    updateMeChips();
    const list = $('#s-me-list'), foot = $('#s-me-foot'), count = $('#s-me-count');
    if (!state.me) {
      count.textContent = '';
      foot.replaceChildren();
      list.replaceChildren(el('li', { class: 's-pick' },
        el('p', null, '내가 쓴 지적을 다른 점검자들이 쓴 비슷한 지적과 비교해서', el('br'), '항목이 다를 수 있는 것과 오타를 찾아 드려요.'),
        el('button', { type: 'button', class: 'btn btn-primary', onclick: (e) => openSheet('me', e.currentTarget) }, '본인 이름 고르기')));
      return;
    }
    const key = `${state.me}|${state.meDays}`;
    if (!force && state.meData && state.meKey === key && Date.now() - state.meAt < ME_TTL) return renderMe();
    const id = ++state.meReq;
    count.textContent = '';
    list.replaceChildren();
    foot.replaceChildren(el('div', { class: 's-loading' }, el('div', { class: 'spinner' })), el('p', { class: 's-wait' }, '다른 점검자 기록과 비교하는 중… (몇 초 걸려요)'));
    let res;
    try { res = await state.sb.rpc('hyg_my_check', { p_inspector: state.me, p_days: state.meDays }); } catch (e) { res = { error: e }; }
    if (id !== state.meReq) return;
    if (isAuthError(res)) return show('login');
    if (res.error || !res.data) {
      const slow = res.error && (res.error.code === '57014' || /timeout|canceling statement/i.test(res.error.message || ''));
      foot.replaceChildren(el('div', { class: 's-error' },
        slow ? '시간이 너무 오래 걸렸어요.' : '불러오지 못했어요. 인터넷 연결을 확인해 주세요.', el('br'),
        slow && state.meDays > 14 ? el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { state.meDays = 14; lsSet(LS.days, '14'); loadMe(true); } }, '2주로 다시 보기') : null,
        el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => loadMe(true) }, '다시 시도')));
      return;
    }
    state.meData = res.data; state.meKey = key; state.meAt = Date.now();
    renderMe();
  }

  function renderMe() {
    const data = state.meData || {};
    const all = Array.isArray(data.findings) ? data.findings : [];
    const total = Number(data.total) || all.length;
    const flagged = all.filter((f) => f.check || liveTypos(f).length);
    const okOnes = all.filter((f) => !f.check && !liveTypos(f).length);
    const list = $('#s-me-list'), foot = $('#s-me-foot');
    $('#s-me-count').textContent = `최근 ${daysLabel(state.meDays)} 내 지적 ${total.toLocaleString('ko-KR')}건 · 확인 필요 ${flagged.length.toLocaleString('ko-KR')}건`;
    list.replaceChildren();
    foot.replaceChildren();
    if (!total) {
      list.append(el('li', { class: 's-empty' }, el('b', null, `최근 ${daysLabel(state.meDays)} 동안 '${state.me}' 이름의 지적이 없어요`),
        state.meDays < 30 ? '기간을 1달로 늘리거나 이름을 확인해 주세요.' : '이름(점검자)을 확인해 주세요.'));
      return;
    }
    if (!flagged.length) list.append(el('li', { class: 's-empty' }, el('b', null, '확인할 지적이 없어요'), '항목과 낱말이 다른 점검자 기록과 잘 맞아요.'));
    for (const f of flagged) list.append(meCard(f));

    if (okOnes.length) {
      const box = el('ul', { class: 's-list s-ok-list', hidden: true });
      const btn = el('button', { type: 'button', class: 's-more', 'aria-expanded': 'false' }, `문제 없는 지적 ${okOnes.length.toLocaleString('ko-KR')}건 보기`);
      btn.addEventListener('click', () => {
        const open = box.hidden;
        box.hidden = !open;
        btn.setAttribute('aria-expanded', String(open));
        btn.textContent = open ? '접기' : `문제 없는 지적 ${okOnes.length.toLocaleString('ko-KR')}건 보기`;
        if (open && !box.childElementCount) for (const f of okOnes) box.append(meCard(f));
      });
      foot.append(btn, box);
    }
    if (total > all.length) foot.append(el('p', { class: 's-wait' }, `최근 ${all.length}건까지만 확인했어요`));
    foot.append(el('p', { class: 's-wait' }, '다른 점검자 기록과 비교한 추정이에요. 맞는지는 직접 판단해 주세요.'));
  }

  /** 오타 의심 낱말을 표시한 조각 */
  function markWords(text, words) {
    const frag = document.createDocumentFragment();
    text = String(text || '');
    const on = new Uint8Array(text.length);
    for (const w of words) {
      if (!w) continue;
      let from = 0, at;
      while ((at = text.indexOf(w, from)) !== -1) { on.fill(1, at, at + w.length); from = at + w.length; }
    }
    let i = 0;
    while (i < text.length) {
      let j = i; const v = on[i];
      while (j < text.length && on[j] === v) j++;
      const part = text.slice(i, j);
      frag.append(v ? el('mark', { class: 's-typo' }, part) : part);
      i = j;
    }
    return frag;
  }

  function copyButton(text) {
    const b = el('button', { type: 'button', class: 's-btn s-copy', 'aria-label': '지적 내용 복사' }, svg(ICON.copy), el('span', null, '복사'));
    let timer = 0;
    b.addEventListener('click', async () => {
      const ok = await copyText(text || '');
      clearTimeout(timer);
      b.replaceChildren(svg(ok ? ICON.check : ICON.copy), el('span', null, ok ? '복사됨' : '복사 실패'));
      b.classList.toggle('done', ok);
      timer = setTimeout(() => { b.replaceChildren(svg(ICON.copy), el('span', null, '복사')); b.classList.remove('done'); }, 1500);
    });
    return b;
  }

  function meCard(f) {
    const typos = liveTypos(f);
    const li = el('li', { class: `s-card${f.check || typos.length ? ' flag' : ''}`, 'data-id': f.id });
    const cmt = el('p', { class: 's-cmt' });
    const paint = () => cmt.replaceChildren(markWords(f.comment, liveTypos(f).map((t) => t.word)));
    paint();
    const dot = () => el('span', { class: 's-dot', 'aria-hidden': 'true' }, '·');
    li.append(cmt, el('p', { class: 's-meta' }, f.grade === 'MA' || f.grade === 'MI' ? el('span', { class: `s-grade g-${f.grade}` }, f.grade) : null, el('span', { class: 's-item' }, itemLabel(f)), dot(), fmtShort(f.inspected_on), dot(), f.store_name));

    const c = f.check;
    if (c) {
      const target = { major: c.major, item_no: c.item_no, mid: c.mid, item: c.item };
      const ex = el('ul', { class: 's-ex', hidden: true });
      const exBtn = el('button', { type: 'button', class: 's-mini', 'aria-expanded': 'false' }, '비슷한 지적 보기');
      exBtn.addEventListener('click', () => {
        const open = ex.hidden;
        ex.hidden = !open;
        exBtn.setAttribute('aria-expanded', String(open));
        exBtn.textContent = open ? '접기' : '비슷한 지적 보기';
        if (open && !ex.childElementCount) {
          for (const e of (c.examples || [])) ex.append(el('li', null, e.comment, el('span', { class: 's-ex-m' }, `${showName(e.inspector)} · ${fmtShort(e.inspected_on)}`)));
          if (!ex.childElementCount) ex.append(el('li', { class: 'muted' }, '없음'));
        }
      });
      const goBtn = el('button', { type: 'button', class: 's-mini', onclick: () => goItem(c.major, c.item_no) }, '이 항목 지적 보기');
      li.append(el('div', { class: 's-hint' },
        el('span', { class: 's-hint-t' }, '항목 확인'),
        el('span', null, `다른 점검자의 비슷한 지적 ${c.total}건 중 ${c.n}건이 `, el('span', { class: 's-item' }, itemLabel(target)), '에 있어요',
          c.my_n ? ` (내 항목은 ${c.my_n}건)` : ''),
        el('div', { class: 's-hint-row', style: 'margin-top:6px;justify-content:flex-start' }, exBtn, goBtn),
        ex));
    }
    if (typos.length) {
      const box = el('div', { class: 's-hint' }, el('span', { class: 's-hint-t' }, '오타 의심'));
      for (const t of typos) {
        const row = el('div', { class: 's-hint-row' },
          el('span', null, el('b', null, t.word), ' → ', el('b', null, t.suggest), ` (다른 기록 ${Number(t.n).toLocaleString('ko-KR')}번)`));
        row.append(el('button', { type: 'button', class: 's-mini', 'aria-label': `${t.word} 오타 아님`, onclick: () => {
          state.typoOk.add(typoKey(t));
          lsSet(LS.typoOk, JSON.stringify([...state.typoOk].slice(-500)));
          row.remove();
          paint();
          if (!box.querySelector('.s-hint-row')) box.remove();
          if (!f.check && !liveTypos(f).length) li.classList.remove('flag');
          const n = (state.meData.findings || []).filter((x) => x.check || liveTypos(x).length).length;
          $('#s-me-count').textContent = $('#s-me-count').textContent.replace(/확인 필요 [\d,]+건/, `확인 필요 ${n.toLocaleString('ko-KR')}건`);
        } }, '아니에요'));
        box.append(row);
      }
      li.append(box);
    }
    li.append(el('div', { class: 's-actions' }, copyButton(f.comment)));
    return li;
  }

  // 지적 검색으로 가서 그 항목의 지적을 봄
  function goItem(major, no) {
    state.item = { major, no: no || 0 };
    state.inspector = ''; state.grade = ''; state.brand = '';
    state.q = ''; state.terms = [];
    $('#s-q').value = ''; $('#s-clear').hidden = true;
    updateChips();
    setMode('search');
    runSearch(true);
  }

  /* ---------------- 필터 선택 창 ---------------- */
  let sheetReturn = null;
  function openSheet(kind, trigger) {
    sheetReturn = trigger;
    const body = $('#s-sheet-body');
    body.replaceChildren();
    state.sheet = kind;
    $('#s-sheet-title').textContent = { period: '기간', brand: '브랜드', inspector: '점검자', multi: '복수 점검자 (합동 점검)', item: '항목', me: '나는 누구? (점검자)', days: '확인할 기간' }[kind];
    $('#s-sheet-back').hidden = false;
    $('#s-sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    if (kind === 'period') fillPeriod(body);
    else if (kind === 'brand') fillBrand(body);
    else if (kind === 'inspector') fillInspector(body, isMulti(state.inspector) ? '' : state.inspector, pickInspector, true, false);
    else if (kind === 'multi') fillInspector(body, isMulti(state.inspector) ? state.inspector : '', pickInspector, true, true);
    else if (kind === 'me') fillInspector(body, state.me, pickMe, false);
    else if (kind === 'days') fillDays(body);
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
    state.sheet = '';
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

  async function fillBrand(body) {
    const pick = (b) => () => { state.brand = b; afterFilter(); };
    body.append(opt(el('span', { class: 's-opt-t' }, '전체'), !state.brand, pick('')));
    if (!state.brands) {
      const wait = el('div', { class: 's-loading' }, el('div', { class: 'spinner' }));
      body.append(wait);
      const res = await state.sb.from('hyg_brands').select('brand,findings');
      wait.remove();
      if (res.error) { body.append(el('p', { class: 's-error' }, '불러오지 못했어요')); return; }
      state.brands = res.data.sort((a, b) => b.findings - a.findings || a.brand.localeCompare(b.brand, 'ko'));
    }
    if ($('#s-sheet').hidden || state.sheet !== 'brand') return;
    if (!state.brands.length) { body.append(el('p', { class: 's-grp' }, '아직 브랜드 자료가 없어요. 회사 PC에서 점검 결과를 다시 받으면 채워져요.')); return; }
    for (const it of state.brands) {
      body.append(opt([el('span', { class: 's-opt-t' }, it.brand), el('span', { class: 's-opt-n' }, `${it.findings.toLocaleString('ko-KR')}건`)],
        state.brand === it.brand, pick(it.brand)));
    }
  }

  // 점검자·복수 점검자는 같은 칸(inspector)을 거름 → 하나를 고르면 다른 쪽은 풀림
  function pickInspector(name) {
    if (name || isMulti(state.inspector) === (state.sheet === 'multi')) state.inspector = name;
    afterFilter();
  }

  async function fillInspector(body, current, onPick, withAll, multi) {
    const kind = state.sheet;
    const pick = (name) => () => onPick(name);
    if (withAll) body.append(opt(el('span', { class: 's-opt-t' }, '전체'), !current, pick('')));
    else body.append(el('p', { class: 's-grp' }, '이 휴대폰에만 기억해요. 내 지적을 다른 점검자 기록과 비교할 때 써요.'));
    if (!state.inspectors) {
      const wait = el('div', { class: 's-loading' }, el('div', { class: 'spinner' }));
      body.append(wait);
      const res = await state.sb.from('hyg_inspectors').select('inspector,findings,last_on');
      wait.remove();
      if (res.error) { body.append(el('p', { class: 's-error' }, '불러오지 못했어요')); return; }
      state.inspectors = res.data.sort((a, b) => a.inspector.localeCompare(b.inspector, 'ko'));
    }
    if ($('#s-sheet').hidden || state.sheet !== kind) return;
    const names = state.inspectors.filter((it) => isMulti(it.inspector) === !!multi);
    const box = el('div');
    const row = (it) => opt([el('span', { class: 's-opt-t' }, showName(it.inspector)), el('span', { class: 's-opt-n' }, `${it.findings.toLocaleString('ko-KR')}건`)],
      current === it.inspector, pick(it.inspector));
    const draw = (f) => {
      box.replaceChildren();
      const ff = f.replace(SPACES, '').toLowerCase();
      const hit = (it) => !ff || it.inspector.replace(SPACES, '').toLowerCase().includes(ff);
      for (const it of names) if (hit(it)) box.append(row(it));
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
    // 등급(MA/MI/CR): 고르면 창은 그대로, 결과는 뒤에서 바로 바뀜
    const seg = el('div', { class: 's-seg', role: 'group', 'aria-label': '등급' }, el('span', { class: 's-seg-k' }, '등급'));
    for (const g of GRADES) {
      seg.append(el('button', { type: 'button', class: 's-seg-b', 'aria-pressed': String(state.grade === g.k), onclick: () => {
        if (state.grade === g.k) return;
        state.grade = g.k;
        // 등급과 안 맞는 항목을 골라 둔 상태면 항목은 풂
        if (state.item.major && !gradeFits(state.item.major)) state.item = { major: '', no: 0 };
        updateChips(); runSearch(true);
        const keep = body.scrollTop; body.replaceChildren(); fillItem(body); body.scrollTop = keep;
      } }, g.label));
    }
    body.append(seg);
    body.append(opt(el('span', { class: 's-opt-t' }, state.grade ? `${state.grade} 항목 전체` : '전체'), !state.item.major, pick('', 0)));
    for (const major of MAJORS) {
      if (!gradeFits(major)) continue;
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

  const gradeFits = (major) => !state.grade || (state.grade === 'CR' ? major !== '위생관리' : major === '위생관리');

  function afterFilter() {
    closeSheet();
    updateChips();
    runSearch(true);
  }

  function updateChips() {
    const p = PERIODS.find((x) => x.k === state.period);
    $('#chip-period-v').textContent = p ? p.label : '';
    $('#chip-period').classList.toggle('on', state.period !== DEFAULT_PERIOD);
    $('#chip-brand-v').textContent = state.brand || '전체';
    $('#chip-brand').classList.toggle('on', !!state.brand);
    const multi = isMulti(state.inspector);
    $('#chip-inspector-v').textContent = (!multi && state.inspector) || '전체';
    $('#chip-inspector').classList.toggle('on', !!state.inspector && !multi);
    $('#chip-multi-v').textContent = multi ? showName(state.inspector) : '전체';
    $('#chip-multi').classList.toggle('on', multi);
    let label = '전체';
    if (state.item.major && !state.item.no) label = state.item.major;
    else if (state.item.major) label = itemLabel({ major: state.item.major, item_no: state.item.no });
    if (state.grade) label = state.item.major ? `${state.grade} · ${label}` : state.grade;
    $('#chip-item-v').textContent = label;
    $('#chip-item').classList.toggle('on', !!state.item.major || !!state.grade);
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
    document.querySelectorAll('.s-tab').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
    $('#s-sheet-close').addEventListener('click', closeSheet);
    $('#s-sheet-back').addEventListener('click', closeSheet);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSheet(); });
    const recheck = (gap) => { if (document.visibilityState === 'visible' && state.sb && Date.now() - state.syncAt > gap) loadSync(); };
    document.addEventListener('visibilitychange', () => recheck(5 * 60 * 1000));
    setInterval(() => recheck(10 * 60 * 1000), 60 * 1000);   // 켜 둔 채로 있어도 10분마다 다시 확인
    updateChips();
    updateMeChips();
  }

  boot().catch(() => fatal('불러오지 못했어요'));
})();
