/* =====================================================================
   점포 정보 (개인용)
   - 워크스페이스와 같은 Supabase 프로젝트·같은 로그인(storageKey 'mw-auth')
   - 표 store_sheets: 자료 종류(kind)마다 엑셀에서 붙여넣은 표 1벌(headers + rows)
   - RLS로 등록된 계정만 읽기·쓰기 (로그아웃·다른 계정 = 0건)
   - 회사 자료는 저장소에 없음. 화면에서 붙여넣어 Supabase 에만 저장
   ===================================================================== */
(function () {
  'use strict';

  /* 자료 종류. view 가 없는 종류는 기본 표 보기로 보여 줌 */
  const KINDS = [
    { k: 'renov', label: '환경개선', file: '신조직 환경개선 마스터' },
    { k: 'dev', label: '점포개발', file: '점포개발 주간 진행현황' },
    { k: 'closed', label: '휴점관리', file: '휴점관리 대상점 현황' },
  ];
  const INPUT_TAB = { k: 'input', label: '자료 넣기' };
  /* 환경개선 마스터 머리글 (머리글 없이 붙여넣었을 때 열 17개면 이 순서로 봄) */
  const RENOV_HEADERS = ['구분', '사업부', '팀', '담당SV', '기존코드(5자리)', '점포코드', '대표코드', '점포명',
    '환경개선구분', '환경개선중복', '시행月', '시행日', '날짜', '기안日', '카페전환', '기존평수', '평수'];
  const TYPE_ORDER = ['점주교체', '대체점', '이전', '명의변경', '리뉴얼', '확장'];
  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
  const LS_TAB = 'st-tab';

  const $ = (s, root) => (root || document).querySelector(s);
  const state = { sb: null, sheets: new Map(), tab: 'renov', bu: '', q: '', showAll: false };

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
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
  const mdw = (d) => `${md(d)}(${WEEK[d.getDay()]})`;
  const num = (n) => Number(n).toLocaleString('ko-KR');
  const normHead = (h) => String(h || '').replace(/[\s\u00a0\u3000]+/g, '');
  const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  function weekStart(d) {               // 월요일 시작
    const x = new Date(d); x.setHours(0, 0, 0, 0);
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  }
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  function fmtStamp(iso) {
    const p = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(new Date(iso)).reduce((o, x) => (o[x.type] = x.value, o), {});
    return `${p.month}/${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
  }

  /* ---------------- 엑셀 붙여넣기 읽기 (탭 구분, 따옴표 안 줄바꿈 허용) ---------------- */
  function parseTSV(text) {
    text = String(text || '').replace(/\r\n?/g, '\n');
    const rows = []; let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"' && cell === '') q = true;
      else if (c === '\t') { row.push(cell); cell = ''; }
      else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.map((r) => r.map((v) => v.trim())).filter((r) => r.some((v) => v !== ''));
  }

  /** 붙여넣은 글 → { headers, rows, note } */
  function toSheet(kind, text) {
    const all = parseTSV(text);
    if (!all.length) return { error: '붙여넣은 내용이 없어요' };
    const first = all[0];
    const looksHeader = first.some((v) => /점포|코드|구분|사업부|팀|SV|상태|일자|날짜/.test(v)) && !first.some((v) => /^\d{5,}$/.test(v));
    let headers, body, note = '';
    if (looksHeader) { headers = first.map(normHead); body = all.slice(1); }
    else if (kind === 'renov' && first.length >= 15 && first.length <= RENOV_HEADERS.length) {
      headers = RENOV_HEADERS.slice(); body = all; note = '머리글이 없어 환경개선 마스터 열 순서로 읽었어요';
    } else return { error: '첫 줄에 머리글(점포명, 점포코드 …)이 있어야 해요. 머리글 줄까지 같이 복사해 주세요.' };
    headers = headers.map((h, i) => h || `열${i + 1}`);
    const width = Math.max(headers.length, ...body.map((r) => r.length));
    while (headers.length < width) headers.push(`열${headers.length + 1}`);
    const rows = body.map((r) => { const x = r.slice(0, width); while (x.length < width) x.push(''); return x; });
    if (!rows.length) return { error: '머리글 아래 자료 줄이 없어요' };
    return { headers, rows, note };
  }

  /* ---------------- 환경개선 자료 해석 ---------------- */
  function colIndex(headers, ...names) {
    const H = headers.map(normHead);
    for (const n of names) { const i = H.indexOf(normHead(n)); if (i >= 0) return i; }
    for (const n of names) { const i = H.findIndex((h) => h.startsWith(normHead(n))); if (i >= 0) return i; }
    return -1;
  }
  function parseDate(s, yearHint, m, d) {
    s = String(s || '').trim();
    let x = s.match(/^(\d{2}|\d{4})[-./](\d{1,2})[-./](\d{1,2})/);
    if (x) { let y = Number(x[1]); if (y < 100) y += 2000; return new Date(y, Number(x[2]) - 1, Number(x[3])); }
    if (/^\d{5}$/.test(s)) { const t = new Date(Date.UTC(1899, 11, 30) + Number(s) * 864e5); return new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()); }
    if (yearHint && m && d) return new Date(yearHint, Number(m) - 1, Number(d));
    return null;
  }

  function renovItems(sheet) {
    const h = sheet.headers;
    const C = {
      gubun: colIndex(h, '구분'), bu: colIndex(h, '사업부'), team: colIndex(h, '팀'), sv: colIndex(h, '담당SV', 'SV'),
      old: colIndex(h, '기존코드(5자리)', '기존코드'), code: colIndex(h, '점포코드'), rep: colIndex(h, '대표코드'),
      name: colIndex(h, '점포명'), type: colIndex(h, '환경개선구분'), dup: colIndex(h, '환경개선중복'),
      m: colIndex(h, '시행月', '시행월'), d: colIndex(h, '시행日', '시행일'), date: colIndex(h, '날짜'),
      py0: colIndex(h, '기존평수'), py1: colIndex(h, '평수'),
    };
    const g = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
    return sheet.rows.map((r) => {
      const gubun = g(r, C.gubun);
      const yy = gubun.match(/^(\d{2})/);
      const date = parseDate(g(r, C.date), yy ? 2000 + Number(yy[1]) : 0, g(r, C.m), g(r, C.d));
      return {
        gubun, bu: g(r, C.bu), team: g(r, C.team), sv: g(r, C.sv), old: g(r, C.old), code: g(r, C.code), rep: g(r, C.rep),
        name: g(r, C.name), type: g(r, C.type) || '(빈칸)', dup: g(r, C.dup), date, py0: g(r, C.py0), py1: g(r, C.py1),
      };
    });
  }

  function qualityIssues(items) {
    const t0 = today0();
    const checks = [
      { k: 'future', ref: true, label: "'실적'인데 시행일이 아직 안 옴", hint: "구분의 '26실적'이 연도 표시인지, 실제 완료인지 확인", test: (x) => /실적/.test(x.gubun) && x.date && x.date > t0 },
      { k: 'code', ref: true, label: '기존코드가 5자리가 아님', hint: '점주교체·명의변경은 새 코드(7자리)가 들어가는 것으로 보임. 다른 파일과 연결할 때는 대표코드 기준', test: (x) => x.old && !/^\d{5}$/.test(x.old) },
      { k: 'area', label: '이전·확장인데 평수 빈칸', hint: '기존평수·평수 둘 다 필요', test: (x) => /이전|확장/.test(x.type) && (!x.py0 || !x.py1) },
      { k: 'py0', label: '기존평수 빈칸', hint: '', test: (x) => !x.py0 },
      { k: 'date', label: '날짜를 읽을 수 없음', hint: '날짜 칸 형식 확인', test: (x) => !x.date },
    ];
    return checks.map((c) => ({ ...c, rows: items.filter(c.test) })).filter((c) => c.rows.length)
      .sort((a, b) => Number(!!a.ref) - Number(!!b.ref));
  }

  /* ---------------- 화면 전환 ---------------- */
  function show(which) {
    for (const id of ['boot', 'login', 'denied']) $(`#st-${id}`).hidden = which !== id;
    $('#st-view').hidden = which !== 'app';
    $('#st-tabs').hidden = which !== 'app';
  }
  function fatal(msg) {
    show('denied');
    $('#st-denied .s-state-title').textContent = msg;
    $('#st-denied .muted').textContent = '잠시 뒤 다시 열어 주세요.';
  }
  const isAuthError = (res) => res && (res.status === 401 || (res.error && /JWT|jwt|PGRST30[1-3]/.test(`${res.error.code} ${res.error.message}`)));

  function renderTabs() {
    const box = $('#st-tabs');
    box.replaceChildren(...[...KINDS, INPUT_TAB].map((t) => {
      const has = state.sheets.has(t.k);
      return el('button', {
        type: 'button', class: 's-tab' + (t.k !== 'input' && !has ? ' st-empty' : ''), role: 'tab',
        'aria-selected': String(state.tab === t.k), onclick: () => setTab(t.k),
      }, t.label);
    }));
  }
  function setTab(k) {
    state.tab = k;
    try { sessionStorage.setItem(LS_TAB, k); } catch (e) {}
    render();
    window.scrollTo(0, 0);
  }

  function render() {
    renderTabs();
    const view = $('#st-view');
    const sheet = state.sheets.get(state.tab);
    $('#st-updated').textContent = sheet ? `${sheet.base_date ? sheet.base_date.slice(2).replace(/-/g, '.') + ' 기준' : ''}\n${fmtStamp(sheet.updated_at)} 넣음` : '';
    if (state.tab === 'input') return view.replaceChildren(inputView());
    if (!sheet) return view.replaceChildren(emptyView(state.tab));
    view.replaceChildren(state.tab === 'renov' ? renovView(sheet) : tableView(sheet));
  }

  function emptyView(k) {
    const kind = KINDS.find((x) => x.k === k);
    return el('div', { class: 's-state' },
      el('p', { class: 's-state-title' }, `${kind.label} 자료가 아직 없어요`),
      el('p', { class: 'muted' }, `회사 PC에서 '${kind.file}' 엑셀을 머리글 줄부터 복사해 [자료 넣기]에 붙여넣어 주세요.`),
      el('button', { type: 'button', class: 'btn btn-primary s-state-btn', onclick: () => { state.inputKind = k; setTab('input'); } }, '자료 넣기'));
  }

  /* ---------------- 공용 조각 ---------------- */
  const section = (title, sub, ...body) => el('section', { class: 'st-sec' },
    el('div', { class: 'st-sec-head' }, el('h2', null, title), sub ? el('span', { class: 'st-sec-sub' }, sub) : null), ...body);
  const kpi = (label, value, cls) => el('div', { class: 'st-kpi' + (cls ? ' ' + cls : '') }, el('span', { class: 'st-kpi-l' }, label), el('strong', null, value));
  const typeBadge = (t) => el('span', { class: 'st-badge t-' + (TYPE_ORDER.indexOf(t) + 1) }, t);

  function crossTable(rowKeys, colKeys, cell, rowLabel, opts) {
    opts = opts || {};
    const colTot = colKeys.map(() => 0); let all = 0;
    const tbody = rowKeys.map((rk) => {
      let tot = 0;
      const tds = colKeys.map((ck, j) => { const v = cell(rk, ck); tot += v; colTot[j] += v; return el('td', { class: v ? '' : 'zero' }, v ? num(v) : '–'); });
      all += tot;
      return el('tr', null, el('th', { scope: 'row' }, rowLabel(rk)), ...tds, el('td', { class: 'tot' }, num(tot)));
    });
    return el('div', { class: 'st-tbl-wrap' }, el('table', { class: 'st-tbl' },
      el('thead', null, el('tr', null, el('th', null, opts.corner || ''), ...colKeys.map((c) => el('th', { scope: 'col' }, c)), el('th', { scope: 'col', class: 'tot' }, '합계'))),
      el('tbody', null, ...tbody),
      el('tfoot', null, el('tr', null, el('th', { scope: 'row' }, '합계'), ...colTot.map((v) => el('td', null, num(v))), el('td', { class: 'tot' }, num(all))))));
  }

  function itemRow(x, opts) {
    opts = opts || {};
    const area = x.py0 && x.py1 && x.py0 !== x.py1 ? `${x.py0}→${x.py1}평` : x.py0 ? `${x.py0}평` : '';
    return el('li', { class: 'st-item' },
      el('span', { class: 'st-item-date' + (opts.pastDim && x.date && x.date < today0() ? ' past' : '') }, x.date ? mdw(x.date) : '날짜?'),
      el('div', { class: 'st-item-main' },
        el('p', { class: 'st-item-name' }, x.name || '(점포명 없음)', ' ', typeBadge(x.type), x.dup ? el('span', { class: 'st-badge dup' }, '+' + x.dup) : null),
        el('p', { class: 'st-item-meta' }, [x.bu, x.team, x.sv, area].filter(Boolean).join(' · '))));
  }

  /* ---------------- 환경개선 화면 ---------------- */
  function renovView(sheet) {
    const allItems = renovItems(sheet);
    const bus = [...new Set(allItems.map((x) => x.bu).filter(Boolean))].sort();
    const qn = normHead(state.q).toLowerCase();
    const items = allItems.filter((x) => (!state.bu || x.bu === state.bu)
      && (!qn || normHead(`${x.name}${x.team}${x.sv}${x.code}${x.rep}`).toLowerCase().includes(qn)));
    const dated = items.filter((x) => x.date).sort((a, b) => a.date - b.date || a.name.localeCompare(b.name, 'ko'));

    const t0 = today0(), w0 = weekStart(t0), w1 = addDays(w0, 7), w2 = addDays(w0, 14);
    const thisWeek = dated.filter((x) => x.date >= w0 && x.date < w1);
    const nextWeek = dated.filter((x) => x.date >= w1 && x.date < w2);
    const upcoming = dated.filter((x) => x.date >= t0);
    const issues = qualityIssues(items);
    const issueCount = new Set(issues.filter((c) => !c.ref).flatMap((c) => c.rows)).size;

    const root = el('div', { class: 'st-renov' });

    /* 필터 */
    const search = el('input', { type: 'search', placeholder: '점포명·팀·SV·코드 검색', 'aria-label': '검색', value: state.q, autocomplete: 'off', spellcheck: 'false' });
    let timer = 0;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.q = search.value; const pos = search.selectionStart; render(); const s2 = $('.st-filter input'); if (s2) { s2.focus(); try { s2.setSelectionRange(pos, pos); } catch (e) {} } }, 250); });
    root.append(el('div', { class: 'st-filter' },
      el('div', { class: 'st-seg', role: 'group', 'aria-label': '사업부' },
        ...['', ...bus].map((b) => el('button', { type: 'button', class: state.bu === b ? 'on' : '', onclick: () => { state.bu = b; render(); } }, b ? b.replace('사업부', '') + '사업부' : '전체'))),
      search));

    /* 요약 숫자 */
    root.append(el('div', { class: 'st-kpis' },
      kpi('전체', `${num(items.length)}건`),
      kpi(`이번 주 ${md(w0)}~`, `${num(thisWeek.length)}건`, 'hl'),
      kpi('다음 주', `${num(nextWeek.length)}건`),
      kpi('빈칸·오류', `${num(issueCount)}건`, issueCount ? 'warn' : '')));

    /* 이번 주 · 다음 주 */
    const weekList = (arr, emptyMsg) => arr.length ? el('ul', { class: 'st-items' }, ...arr.map((x) => itemRow(x, { pastDim: true }))) : el('p', { class: 'st-none' }, emptyMsg);
    root.append(section('이번 주 시행', `${mdw(w0)} ~ ${mdw(addDays(w1, -1))}`, weekList(thisWeek, '이번 주 시행 건이 없어요')));
    root.append(section('다음 주 시행', `${mdw(w1)} ~ ${mdw(addDays(w2, -1))}`, weekList(nextWeek, '다음 주 시행 건이 없어요')));

    /* SV 일정 몰림 (오늘 이후, 같은 주 2건 이상) */
    const svWeek = new Map();
    for (const x of upcoming) {
      if (!x.sv) continue;
      const k = `${x.sv}|${ymd(weekStart(x.date))}`;
      if (!svWeek.has(k)) svWeek.set(k, []);
      svWeek.get(k).push(x);
    }
    const heavy = [...svWeek.entries()].filter(([, v]) => v.length >= 2)
      .sort((a, b) => a[1][0].date - b[1][0].date || b[1].length - a[1].length);
    const dayMap = new Map();
    for (const x of upcoming) { const k = ymd(x.date); dayMap.set(k, (dayMap.get(k) || []).concat(x)); }
    const busyDays = [...dayMap.values()].filter((v) => v.length >= 4).sort((a, b) => a[0].date - b[0].date);
    root.append(section('일정 몰림', '오늘 이후',
      heavy.length ? el('ul', { class: 'st-heavy' }, ...heavy.map(([k, v]) => el('li', null,
        el('p', { class: 'st-heavy-head' }, el('strong', null, k.split('|')[0]), ` · ${md(weekStart(v[0].date))} 주 `, el('span', { class: 'st-badge warn' }, `${v.length}건`)),
        el('p', { class: 'st-heavy-list' }, v.map((x) => `${mdw(x.date)} ${x.name}(${x.type})`).join(', ')))))
        : el('p', { class: 'st-none' }, '같은 주에 2건 이상 몰린 SV가 없어요'),
      busyDays.length ? el('p', { class: 'st-note' }, '하루 4건 이상: ', busyDays.map((v) => `${mdw(v[0].date)} ${v.length}건`).join(' · ')) : null));

    /* 월별 · 유형별 */
    const monthKey = (x) => `${x.date.getFullYear()}-${pad(x.date.getMonth() + 1)}`;
    const months = [...new Set(dated.map(monthKey))].sort();
    const typeCount = new Map(); for (const x of items) typeCount.set(x.type, (typeCount.get(x.type) || 0) + 1);
    const types = [...typeCount.keys()].sort((a, b) => typeCount.get(b) - typeCount.get(a));
    const mLabel = (k) => `${k.slice(2, 4)}년 ${Number(k.slice(5))}월`;
    const cnt = (f) => dated.filter(f).length;
    root.append(section('월별 · 유형별 건수', null, crossTable(months, types, (m, t) => cnt((x) => monthKey(x) === m && x.type === t), mLabel)));
    if (!state.bu && bus.length > 1) {
      root.append(section('월별 · 사업부별 건수', null, crossTable(months, bus, (m, b) => cnt((x) => monthKey(x) === m && x.bu === b), mLabel)));
    }

    /* 확인 필요 */
    root.append(section('확인이 필요한 자료', issueCount ? `빈칸·오류 ${num(issueCount)}건` : '빈칸·오류 없음',
      issues.length ? el('div', { class: 'st-issues' }, ...issues.map((c) => {
        const d = el('details', { class: 'st-issue' },
          el('summary', null, el('span', null, c.label), el('span', { class: 'st-badge ' + (c.ref ? 'ref' : 'warn') }, `${c.ref ? '참고 ' : ''}${c.rows.length}건`)),
          c.hint ? el('p', { class: 'st-note' }, c.hint) : null,
          el('ul', { class: 'st-items compact' }, ...c.rows.slice().sort((a, b) => (a.date || 0) - (b.date || 0)).map((x) => itemRow(x))));
        return d;
      })) : el('p', { class: 'st-none' }, '눈에 띄는 문제가 없어요')));

    /* 전체 목록 */
    const list = el('details', { class: 'st-issue st-all', open: state.showAll || !!qn },
      el('summary', null, el('span', null, `전체 목록 (${num(dated.length)}건)`)),
      el('ul', { class: 'st-items' }, ...dated.map((x) => itemRow(x, { pastDim: true }))));
    list.addEventListener('toggle', () => { state.showAll = list.open; });
    root.append(section('전체 목록', '날짜순', list));
    return root;
  }

  /* ---------------- 기본 표 보기 (아직 전용 화면이 없는 자료) ---------------- */
  function tableView(sheet) {
    const qn = normHead(state.q).toLowerCase();
    const rows = qn ? sheet.rows.filter((r) => normHead(r.join('')).toLowerCase().includes(qn)) : sheet.rows;
    const search = el('input', { type: 'search', placeholder: '검색', 'aria-label': '검색', value: state.q, autocomplete: 'off' });
    let timer = 0;
    search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.q = search.value; render(); const s2 = $('.st-filter input'); if (s2) s2.focus(); }, 250); });
    const LIMIT = 300;
    return el('div', null,
      el('div', { class: 'st-filter' }, search),
      el('p', { class: 'st-note' }, `${num(rows.length)}줄 · 열 ${sheet.headers.length}개. 전용 화면(요약·경고)은 자료 구조를 본 뒤 만들 예정이에요.`),
      el('div', { class: 'st-tbl-wrap tall' }, el('table', { class: 'st-tbl raw' },
        el('thead', null, el('tr', null, ...sheet.headers.map((h) => el('th', { scope: 'col' }, h)))),
        el('tbody', null, ...rows.slice(0, LIMIT).map((r) => el('tr', null, ...r.map((v) => el('td', null, v))))))),
      rows.length > LIMIT ? el('p', { class: 'st-note' }, `앞 ${LIMIT}줄만 보여요. 검색으로 좁혀 주세요.`) : null);
  }

  /* ---------------- 자료 넣기 ---------------- */
  function inputView() {
    const kindSel = el('select', { 'aria-label': '자료 종류' }, ...KINDS.map((k) => el('option', { value: k.k, selected: (state.inputKind || 'renov') === k.k }, `${k.label} — ${k.file}`)));
    const dateIn = el('input', { type: 'date', value: ymd(new Date()), 'aria-label': '기준일' });
    const ta = el('textarea', { rows: '8', placeholder: '엑셀에서 머리글 줄부터 자료 끝까지 선택 → Ctrl+C → 여기에 Ctrl+V', spellcheck: 'false' });
    const info = el('div', { class: 'st-preview' });
    const save = el('button', { type: 'button', class: 'btn btn-primary', disabled: true }, '저장');
    let parsed = null;

    function preview() {
      parsed = ta.value.trim() ? toSheet(kindSel.value, ta.value) : null;
      save.disabled = !parsed || !!parsed.error;
      if (!parsed) return info.replaceChildren();
      if (parsed.error) return info.replaceChildren(el('p', { class: 'st-err' }, parsed.error));
      const old = state.sheets.get(kindSel.value);
      info.replaceChildren(...[
        el('p', null, el('strong', null, `${num(parsed.rows.length)}줄`), ` · 열 ${parsed.headers.length}개`,
          old ? ` · 지금 저장된 ${num(old.row_count)}줄을 바꿔요` : ''),
        parsed.note ? el('p', { class: 'st-note' }, parsed.note) : null,
        el('p', { class: 'st-note' }, '머리글: ', parsed.headers.join(' / ')),
        el('div', { class: 'st-tbl-wrap' }, el('table', { class: 'st-tbl raw' },
          el('thead', null, el('tr', null, ...parsed.headers.map((h) => el('th', null, h)))),
          el('tbody', null, ...parsed.rows.slice(0, 3).map((r) => el('tr', null, ...r.map((v) => el('td', null, v)))))))].filter(Boolean));
    }
    ta.addEventListener('input', preview);
    kindSel.addEventListener('change', () => { state.inputKind = kindSel.value; preview(); });

    save.addEventListener('click', async () => {
      if (!parsed || parsed.error) return;
      save.disabled = true; save.textContent = '저장 중…';
      const kind = kindSel.value;
      const res = await state.sb.from('store_sheets').upsert({
        kind, base_date: dateIn.value || null, headers: parsed.headers, rows: parsed.rows, row_count: parsed.rows.length,
      }, { onConflict: 'user_id,kind' }).select('kind,base_date,headers,rows,row_count,updated_at').single();
      if (res.error) {
        save.disabled = false; save.textContent = '저장';
        info.prepend(el('p', { class: 'st-err' }, isAuthError(res) ? '로그인이 끊겼어요. 워크스페이스에서 다시 로그인해 주세요.' : '저장하지 못했어요. 다시 시도해 주세요.'));
        return;
      }
      state.sheets.set(kind, res.data);
      ta.value = ''; parsed = null;
      state.q = ''; state.bu = '';
      setTab(kind);
    });

    return el('div', { class: 'st-input' },
      section('엑셀 자료 넣기', '붙여넣기',
        el('ol', { class: 'st-steps' },
          el('li', null, '회사 PC에서 엑셀을 열고 ', el('strong', null, '머리글 줄부터 마지막 줄까지'), ' 선택해 복사'),
          el('li', null, '아래 칸에 붙여넣기 → 미리보기 확인'),
          el('li', null, '[저장] — 같은 종류의 예전 자료는 새 자료로 바뀌어요')),
        el('label', { class: 'st-field' }, el('span', null, '자료 종류'), kindSel),
        el('label', { class: 'st-field' }, el('span', null, '기준일 (파일 날짜)'), dateIn),
        ta, info, el('div', { class: 'st-actions' }, save)),
      el('p', { class: 'st-note' }, '자료는 내 계정의 Supabase 에만 저장되고, 공개 저장소(코드)에는 들어가지 않아요.'));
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

    const res = await state.sb.from('store_sheets').select('kind,base_date,headers,rows,row_count,updated_at');
    if (isAuthError(res)) return show('login');
    if (res.error) return fatal('불러오지 못했어요');
    for (const s of res.data) state.sheets.set(s.kind, s);

    let tab = '';
    try { tab = sessionStorage.getItem(LS_TAB) || ''; } catch (e) {}
    if (location.hash.length > 1) tab = location.hash.slice(1);
    state.tab = [...KINDS, INPUT_TAB].some((t) => t.k === tab) ? tab : (state.sheets.size ? 'renov' : 'input');
    show('app');
    render();
  }

  // 테스트용 (브라우저 밖에서 해석 함수 확인)
  if (typeof window !== 'undefined') window.__stores = { parseTSV, toSheet, renovItems, qualityIssues, weekStart };
  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', boot);
})();
