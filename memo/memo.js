/* =====================================================================
   메모 & 업무 매뉴얼 (개인용)
   - 워크스페이스와 같은 Supabase 프로젝트·같은 로그인(storageKey 'mw-auth')
   - 표: memo_notes(메모·매뉴얼) · memo_categories(분류) · memo_history(수정 이력)
     첨부 원본: 비공개 보관함 memo-files / 구조: ../supabase/memo.sql
   - RLS로 등록된 계정만 읽기·쓰기 (로그아웃·다른 계정 = 0건)
   - 메모 내용은 저장소에 없음. 화면에서 적어 Supabase 에만 저장
   ===================================================================== */
(function () {
  'use strict';

  const BUCKET = 'memo-files';
  const MAX_FILE = 50 * 1024 * 1024;
  const URL_SEC = 3600;                     // 첨부 임시 주소가 살아 있는 시간
  const TEXT = ['title', 'body', 'steps', 'tags'];
  const CONTENT = TEXT.concat('links', 'files');
  const META = 'id,kind,category_id,favorite,version,text_at,created_at,updated_at';
  const COLS = META + ',title,body,steps,tags,links,files';
  const CAT_COLS = 'id,scope,parent_id,name,sort_order,created_at';
  const HIST_COLS = 'id,note_id,version,title,body,steps,tags,saved_at';
  const LS_DRAFT = 'mw-memo-draft';         // 저장에 실패한 글만 잠시 보관
  const SS_MENU = 'mm-menu';
  const PAGE = 100;
  const phone = window.matchMedia('(max-width: 959px)');

  const $ = (s, root) => (root || document).querySelector(s);
  const state = { sb: null, uid: '', cats: new Map(), notes: new Map(), menu: 'all', q: '', open: '', limit: PAGE, ready: false, gone: new Set(), urls: new Map() };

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
  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') n.className = v;
      else if (k === 'value') n.value = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return n;
  }
  const ICONS = {
    all: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
    work: 'M4 8h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zM8 8V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v3M3 13h18',
    manual: 'M12 6.5C10 5 7 4.5 3 4.5v14c4 0 7 .5 9 2 2-1.5 5-2 9-2v-14c-4 0-7 .5-9 2zM12 6.5v14',
    personal: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0',
    star: 'M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z',
    folder: 'M3 6a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z',
    backup: 'M12 3v12M7 10l5 5 5-5M4 20h16',
    plus: 'M12 5v14M5 12h14', more: 'M12 5h.01M12 12h.01M12 19h.01', x: 'M18 6L6 18M6 6l12 12', back: 'M15 18l-6-6 6-6',
    up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6', clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
    trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
    clip: 'M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.5-8.5a3.4 3.4 0 0 1 4.8 4.8l-8.5 8.4a1.7 1.7 0 0 1-2.4-2.4l7.8-7.7',
    link: 'M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2',
  };
  function icon(name) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', ICONS[name]);
    svg.append(p);
    return svg;
  }
  const iconBtn = (name, label, onclick, cls) => el('button', { type: 'button', class: cls || 'm-mini', title: label, 'aria-label': label, onclick }, icon(name));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
  /** 값이 같은지 (DB 를 다녀오면 {이름, 주소} 순서가 바뀌므로 순서는 안 봄) */
  const plain = (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : 1))) : v);
  const same = (a, b) => JSON.stringify(a, plain) === JSON.stringify(b, plain);
  const pad = (n) => String(n).padStart(2, '0');
  const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
  function fmtFull(iso) {
    const d = new Date(iso);
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function fmtShort(iso) {
    const d = new Date(iso), now = new Date();
    if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '.') + `${d.getMonth() + 1}.${d.getDate()}`;
  }
  function fmtSize(n) { return n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round((n || 0) / 1024)) + 'KB'; }
  function toast(msg, bad) {
    const t = el('div', { class: 'toast' + (bad ? ' error' : '') }, msg);
    $('#m-toasts').append(t);
    setTimeout(() => t.remove(), bad ? 5000 : 2800);
  }
  /** http(s) 주소만 허용 */
  function normalizeUrl(raw) {
    const v = String(raw || '').trim();
    if (!v || /\s/.test(v)) return '';
    try {
      const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'https://' + v);
      return (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname.includes('.') || u.hostname === 'localhost') ? u.href : '';
    } catch (e) { return ''; }
  }
  const isAuthError = (e) => !!e && (e.status === 401 || /^PGRST30/.test(e.code || '') || /JWT/i.test(e.message || ''));
  function fail(res) { if (res.error) throw Object.assign(new Error(res.error.message || '오류'), { code: res.error.code, status: res.status || res.error.status }); return res.data; }
  function errText(e) {
    if (isAuthError(e)) return '로그인이 끊겼어요. 워크스페이스에서 다시 로그인해 주세요.';
    if (e.code === '42501') return '이 계정으로는 저장할 수 없어요.';
    if (e.code === '23505') return '이미 같은 이름이 있어요.';
    if (/fetch|network|load failed/i.test(e.message || '')) return '인터넷 연결을 확인해 주세요.';
    return '잠시 뒤 다시 시도해 주세요.';
  }

  /* ---------------- 팝업 ---------------- */
  /** actions: [{ label, value, cls, run }] — run 이 undefined 를 돌려주면 팝업을 닫지 않음 */
  function dialog({ title, body, actions, sm }) {
    return new Promise((resolve) => {
      const last = document.activeElement;
      const err = el('p', { class: 'form-error', hidden: true, role: 'alert' });
      const wrap = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title });
      const others = [...document.body.children].filter((c) => !c.inert && c.id !== 'm-toasts');
      const close = (v) => {
        others.forEach((c) => { c.inert = false; });
        document.removeEventListener('keydown', onKey, true);
        wrap.remove();
        if (last && last.isConnected) last.focus({ preventScroll: true });
        resolve(v);
      };
      const onKey = (e) => { if (e.key === 'Escape' && !wrap.inert && !e.isComposing) { e.stopPropagation(); close(null); } };
      const buttons = (actions || []).map((a) => {
        const b = el('button', { type: a.run ? 'submit' : 'button', class: 'btn ' + (a.cls || 'btn-ghost') }, a.label);
        if (!a.run) b.addEventListener('click', () => close(a.value));
        return b;
      });
      const main = (actions || []).find((a) => a.run);
      const form = el('form', { class: 'modal-body m-dlg', novalidate: true, onsubmit: async (e) => {
        e.preventDefault();
        if (!main) return;
        err.hidden = true;
        buttons.forEach((b) => { b.disabled = true; });
        try {
          const v = await main.run((m) => { err.textContent = m; err.hidden = false; });
          if (v !== undefined) return close(v);
        } catch (x) { err.textContent = errText(x); err.hidden = false; }
        buttons.forEach((b) => { b.disabled = false; });
      } }, typeof body === 'function' ? body(close) : body, err, buttons.length ? el('div', { class: 'modal-foot' }, buttons) : null);
      wrap.append(el('div', { class: 'modal-backdrop', onclick: () => close(null) }),
        el('div', { class: 'modal-panel' + (sm ? ' sm' : '') },
          el('div', { class: 'modal-head' }, el('h3', null, title), iconBtn('x', '닫기', () => close(null), 'icon-btn')), form));
      document.body.append(wrap);
      others.forEach((c) => { c.inert = true; });
      document.addEventListener('keydown', onKey, true);
      const first = $('input:not([type=radio]):not([type=file])', form) || buttons[0];
      if (first) first.focus();
    });
  }
  const confirmBox = (title, msg, ok) => dialog({ title, sm: true, body: el('p', null, msg),
    actions: [{ label: '취소', value: false }, { label: ok, value: true, cls: 'btn-danger' }] });

  /* ---------------- 분류 ---------------- */
  const byOrder = (a, b) => a.sort_order - b.sort_order || String(a.created_at).localeCompare(String(b.created_at));
  const catsOf = (scope, parent) => [...state.cats.values()].filter((c) => c.scope === scope && (c.parent_id || null) === (parent || null)).sort(byOrder);
  const parentOf = (c) => (c && c.parent_id ? state.cats.get(c.parent_id) : null);
  function placeLabel(n) {
    const c = state.cats.get(n.category_id);
    if (n.kind === 'work') return '업무 메모';
    if (n.kind === 'personal') return '개인 메모';
    if (n.kind === 'custom') return c ? c.name : '미분류';
    const p = parentOf(c);
    return c ? (p ? `${p.name} › ${c.name}` : c.name) : '업무 매뉴얼';
  }
  function inMenu(n, menu) {
    if (menu === 'all') return true;
    if (menu === 'fav') return n.favorite;
    if (menu === 'none') return n.kind === 'custom' && !state.cats.has(n.category_id);
    if (menu.startsWith('cat:')) {
      const id = menu.slice(4), c = state.cats.get(n.category_id);
      return !!c && (c.id === id || c.parent_id === id);
    }
    return n.kind === menu;
  }
  function menuTitle(menu) {
    const fixed = { all: '전체 메모', work: '업무 메모', manual: '업무 매뉴얼', personal: '개인 메모', fav: '즐겨찾기', none: '미분류' };
    if (fixed[menu]) return fixed[menu];
    const c = state.cats.get(menu.slice(4)), p = parentOf(c);
    return c ? (p ? `${p.name} › ${c.name}` : c.name) : '';
  }

  async function editCategory({ cat, scope, parent }) {
    const what = scope === 'custom' ? '카테고리' : (parent || (cat && cat.parent_id) ? '소분류' : '대분류');
    const input = el('input', { type: 'text', maxlength: 30, value: cat ? cat.name : '', autocomplete: 'off', placeholder: scope === 'custom' ? '예: 회의록' : what === '대분류' ? '예: 위생점검' : '예: 점검 준비' });
    const saved = await dialog({
      title: cat ? `${what} 이름 바꾸기` : `${what} 추가`, sm: true,
      body: el('label', { class: 'field' }, el('span', null, '이름'), input),
      actions: [{ label: '취소', value: null }, { label: cat ? '바꾸기' : '추가', cls: 'btn-primary', run: async (error) => {
        const name = input.value.trim();
        if (!name) return void error('이름을 입력해 주세요.');
        if (cat) {
          fail(await state.sb.from('memo_categories').update({ name }).eq('id', cat.id).select('id'));
          return Object.assign(cat, { name });
        }
        const order = catsOf(scope, parent && parent.id).reduce((m, c) => Math.max(m, c.sort_order), -1) + 1;
        return fail(await state.sb.from('memo_categories').insert({ scope, parent_id: parent ? parent.id : null, name, sort_order: order }).select(CAT_COLS).single());
      } }],
    });
    if (!saved) return;
    state.cats.set(saved.id, saved);
    if (cat) { renderAll(); refreshDetail(); } else { setMenu('cat:' + saved.id); refreshDetail(); }
  }

  async function removeCategory(c) {
    const kids = catsOf(c.scope, c.id);
    const count = [...state.notes.values()].filter((n) => inMenu(n, 'cat:' + c.id) && !hidden(n)).length;
    const msg = (kids.length ? `소분류 ${kids.length}개도 함께 지워져요. ` : '') +
      (count ? `안에 있는 ${c.scope === 'manual' ? '매뉴얼' : '메모'} ${count}개는 지워지지 않고 '${c.scope === 'manual' ? '업무 매뉴얼' : '미분류'}'에 남아요.` : '안에 있는 글은 없어요.');
    if (!(await confirmBox(`'${c.name}' 지우기`, msg, '지우기'))) return;
    try { fail(await state.sb.from('memo_categories').delete().eq('id', c.id).select('id')); }
    catch (e) { return toast('지우지 못했어요. ' + errText(e), true); }
    const ids = new Set([c.id, ...kids.map((k) => k.id)]);
    ids.forEach((id) => state.cats.delete(id));
    state.notes.forEach((n) => { if (ids.has(n.category_id)) n.category_id = null; });
    if (ids.has(state.menu.slice(4))) setMenu(c.scope === 'manual' ? 'manual' : 'all'); else renderAll();
    refreshDetail();
  }

  let popEl = null;
  function closePop() { if (popEl) { popEl.remove(); popEl = null; } }
  function openPop(btn, items) {
    closePop();
    popEl = el('div', { class: 'm-pop', role: 'menu' }, items.map(([label, fn, cls]) => el('button', { type: 'button', role: 'menuitem', class: cls, onclick: () => { closePop(); fn(); } }, label)));
    document.body.append(popEl);
    const r = btn.getBoundingClientRect(), p = popEl.getBoundingClientRect();
    popEl.style.left = Math.max(8, Math.min(r.left, innerWidth - p.width - 8)) + 'px';
    popEl.style.top = (r.bottom + p.height + 8 > innerHeight ? r.top - p.height - 4 : r.bottom + 4) + 'px';
    popEl.firstChild.focus();
  }

  /* ---------------- 메모 자료 ---------------- */
  const arr = (v) => (Array.isArray(v) ? v : []);
  function applyRow(row) {
    let n = state.notes.get(row.id);
    if (!n) state.notes.set(row.id, n = { dirty: new Set(), removed: new Set(), up: 0, failed: 0, touched: 0 });
    Object.assign(n, row, { isNew: false, hay: null, steps: arr(row.steps).map(String), tags: arr(row.tags), links: arr(row.links), files: arr(row.files) });
    return n;
  }
  /** 저장할 내용 (빈 단계는 뺌) */
  const pack = (n) => ({ title: n.title, body: n.body, steps: n.steps.filter((s) => s.trim()), tags: n.tags, links: n.links, files: n.files });
  function isBlank(n) {
    const c = pack(n);
    return !c.title.trim() && !c.body.trim() && !c.steps.length && !c.tags.length && !c.links.length && !c.files.length;
  }
  const hidden = (n) => n.gone || (n.isNew && isBlank(n));
  function patchOf(n, fields) {
    const c = pack(n), p = {};
    for (const f of fields) {
      if (f === 'place') { p.kind = n.kind; p.category_id = n.category_id; }
      else if (f === 'favorite') p.favorite = n.favorite;
      else p[f] = c[f];
    }
    return JSON.parse(JSON.stringify(p));
  }

  /* ---------------- 자동 저장 ---------------- */
  /** 고친 칸 표시 → 0.8초 멈추면(계속 쓰는 중이면 4초마다) 저장 */
  function touch(n, field) {
    n.dirty.add(field);
    n.hay = null; n.err = null;
    if (CONTENT.includes(field)) n.updated_at = new Date().toISOString();
    if (!n.dirtyAt) n.dirtyAt = Date.now();
    clearTimeout(n.timer);
    n.timer = setTimeout(() => save(n), Math.max(0, Math.min(800, n.dirtyAt + 4000 - Date.now())));
    showStatus(n);
    renderListSoon();
  }
  function save(n) {
    clearTimeout(n.timer);
    if (n.saving) return n.saving.then(() => (n.dirty.size && !n.err ? save(n) : undefined));
    if (n.gone || !n.dirty.size || (n.isNew && isBlank(n))) return Promise.resolve();
    n.saving = doSave(n).finally(() => { n.saving = null; n.touched = Date.now(); showStatus(n); renderListSoon(); });
    return n.saving;
  }
  async function doSave(n) {
    const fields = [...n.dirty];
    n.dirty.clear(); n.dirtyAt = 0; n.err = null;
    clearTimeout(n.retry);
    showStatus(n);
    try {
      const before = n.sent;
      n.sent = JSON.parse(JSON.stringify(pack(n)));
      const row = n.isNew ? await insertNote(n) : await updateNote(n, patchOf(n, fields), fields, before);
      Object.assign(n, { isNew: false, sent: null, failed: 0, version: row.version, text_at: row.text_at, created_at: row.created_at });
      if (![...n.dirty].some((f) => CONTENT.includes(f))) n.updated_at = row.updated_at;
      if (!n.dirty.has('place')) { n.kind = row.kind; n.category_id = row.category_id; }
      if (n.dirty.size) touch(n, [...n.dirty][0]);
      dropDraft(n.id);
    } catch (e) {
      fields.forEach((f) => n.dirty.add(f));
      n.err = e; n.failed += 1;
      writeDraft(n);
      const lasting = isAuthError(e) || (e.status >= 400 && e.status < 500);
      if (!lasting) n.retry = setTimeout(() => save(n), Math.min(60000, 3000 * 2 ** (n.failed - 1)));
      else if (n.failed === 1) toast('저장하지 못했어요. ' + errText(e), true);
    }
  }
  async function insertNote(n) {
    const res = await state.sb.from('memo_notes').insert(Object.assign({ id: n.id }, patchOf(n, ['place', 'favorite', ...CONTENT]))).select(META).single();
    if (res.error && res.error.code === '23505') {            // 앞 저장이 됐는데 응답만 못 받은 경우
      n.isNew = false; n.version = 0;
      const all = ['place', 'favorite', ...CONTENT];
      return updateNote(n, patchOf(n, all), all, n.sent);
    }
    if (res.error && badCategory(res.error) && n.category_id) { n.category_id = null; return insertNote(n); }
    return fail(res);
  }
  const badCategory = (e) => e.code === '23503' || /category does not match/.test(e.message || '');
  async function updateNote(n, patch, fields, before, depth) {
    let q = state.sb.from('memo_notes').update(patch).eq('id', n.id);
    if (fields.some((f) => CONTENT.includes(f))) q = q.eq('version', n.version);   // 다른 기기에서 고친 글을 모르고 덮어쓰지 않게
    const res = await q.select(META);
    if (res.error && badCategory(res.error) && patch.category_id && !depth) {      // 분류가 다른 기기에서 지워짐
      return updateNote(n, Object.assign(patch, { category_id: null }), fields, before, 1);
    }
    const rows = fail(res);
    if (rows.length) return rows[0];
    if (depth > 3) throw new Error('저장이 겹쳤어요');

    const cur = fail(await state.sb.from('memo_notes').select(COLS).eq('id', n.id).maybeSingle());
    if (!cur) {
      n.files = [];
      toast('다른 기기에서 지운 메모라 새로 저장했어요');
      return insertNote(n);
    }
    // 다른 기기에서 고친 글은 '수정 이력'에 남기고, 지금 쓰는 글로 저장
    const clash = TEXT.some((f) => fields.includes(f) && !same(cur[f], patch[f]) && !(before && same(cur[f], before[f])));
    if (clash) {
      await keepHistory(cur);
      toast("다른 기기에서 고친 글은 '수정 이력'에 보관했어요");
    }
    for (const f of CONTENT) if (!fields.includes(f) && !n.dirty.has(f)) n[f] = arr(cur[f]).length || typeof cur[f] === 'string' ? cur[f] : [];
    for (const [f, key] of [['files', 'path'], ['links', 'url']]) {
      if (!fields.includes(f)) continue;
      const mine = new Set(n[f].map((x) => x[key]));
      n[f] = arr(cur[f]).filter((x) => !mine.has(x[key]) && !n.removed.has(x[key])).concat(n[f]);
      patch[f] = JSON.parse(JSON.stringify(n[f]));
    }
    n.version = cur.version;
    if (state.open === n.id) refreshDetail();
    return updateNote(n, patch, fields, null, (depth || 0) + 1);
  }
  /** 글 한 벌을 수정 이력에 남김 (같은 version 이 이미 있으면 건너뜀) */
  async function keepHistory(row) {
    const has = fail(await state.sb.from('memo_history').select('id').eq('note_id', row.id).eq('version', row.version).limit(1));
    if (has.length) return;
    fail(await state.sb.from('memo_history').insert({ note_id: row.id, version: row.version, title: row.title, body: row.body, steps: row.steps, tags: row.tags, saved_at: row.text_at }));
  }
  const pending = () => [...state.notes.values()].filter((n) => !n.gone && (n.saving || n.up || (n.dirty.size && !(n.isNew && isBlank(n)))));
  const flush = () => Promise.all(pending().map((n) => save(n)));

  /* 저장에 실패한 글만 이 기기에 잠시 보관 → 다음에 열 때 이어서 저장 */
  const readDrafts = () => { try { return JSON.parse(localStorage.getItem(LS_DRAFT)) || {}; } catch (e) { return {}; } };
  function putDrafts(d) { try { if (Object.keys(d).length) localStorage.setItem(LS_DRAFT, JSON.stringify(d)); else localStorage.removeItem(LS_DRAFT); } catch (e) {} }
  function writeDraft(n) {
    if (n.gone || (n.isNew && isBlank(n))) return;
    const d = readDrafts();
    const fields = n.saving && !n.dirty.size ? ['place', ...CONTENT] : [...new Set([...n.dirty, ...(n.saving ? CONTENT : [])])];
    d[n.id] = { uid: state.uid, isNew: !!n.isNew, version: n.version, fields, note: Object.assign({ kind: n.kind, category_id: n.category_id, favorite: n.favorite, created_at: n.created_at }, pack(n)) };
    putDrafts(d);
  }
  function dropDraft(id) { const d = readDrafts(); if (d[id]) { delete d[id]; putDrafts(d); } }
  function recoverDrafts() {
    let found = 0;
    for (const [id, d] of Object.entries(readDrafts())) {
      if (d.uid !== state.uid || !d.note) continue;
      let n = state.notes.get(id);
      const all = ['place', 'favorite', ...CONTENT];
      if (!n) { n = applyRow(Object.assign({ id, version: 1, updated_at: new Date().toISOString() }, d.note)); n.isNew = true; n.dirty = new Set(all); }
      else {
        for (const f of d.fields) { if (f === 'place') { n.kind = d.note.kind; n.category_id = d.note.category_id; } else n[f] = d.note[f]; }
        n.version = d.isNew ? 0 : d.version; n.dirty = new Set(d.fields); n.hay = null;
      }
      found += 1;
      save(n);
    }
    if (found) toast('저장하지 못했던 메모를 이어서 저장했어요');
  }

  /* ---------------- 불러오기·기기 간 맞추기 ---------------- */
  /** 1000건 제한이 있어 나눠 받음 */
  async function fetchAll(table, cols) {
    const out = [];
    for (let from = 0; ; from += 1000) {
      const rows = fail(await state.sb.from(table).select(cols).order('id').range(from, from + 999));
      out.push(...rows);
      if (rows.length < 1000) return out;
    }
  }
  const setCats = (rows) => { state.cats = new Map(rows.map((c) => [c.id, c])); };
  async function loadAll() {
    const [cats, notes] = await Promise.all([fetchAll('memo_categories', CAT_COLS), fetchAll('memo_notes', COLS)]);
    setCats(cats); notes.forEach(applyRow);
  }
  /** 바뀐 메모만 다시 받음 */
  let syncing = null, syncTimer = 0, syncAt = 0;
  function syncSoon(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, ms); }
  function sync() {
    if (syncing) { syncSoon(500); return syncing; }
    syncing = doSync().catch((e) => { if (isAuthError(e)) show('login'); }).finally(() => { syncing = null; });
    return syncing;
  }
  async function doSync() {
    const started = syncAt = Date.now();
    const busy = (n) => n.isNew || n.saving || n.dirty.size || n.up || n.touched >= started;
    const [cats, heads] = await Promise.all([fetchAll('memo_categories', CAT_COLS), fetchAll('memo_notes', 'id,version,kind,category_id,favorite')]);
    setCats(cats);
    const seen = new Set(), want = [];
    for (const r of heads) {
      seen.add(r.id);
      const n = state.notes.get(r.id);
      if (state.gone.has(r.id) || (n && busy(n))) continue;
      if (!n || n.version !== r.version || n.kind !== r.kind || n.category_id !== r.category_id || n.favorite !== r.favorite) want.push(r.id);
    }
    let openChanged = false;
    for (const ids of chunk(want, 80)) {
      for (const row of fail(await state.sb.from('memo_notes').select(COLS).in('id', ids))) {
        const n = state.notes.get(row.id);
        if (state.gone.has(row.id) || (n && busy(n))) continue;
        applyRow(row);
        if (row.id === state.open) openChanged = true;
      }
    }
    for (const [id, n] of state.notes) {
      if (seen.has(id) || busy(n)) continue;
      state.notes.delete(id);
      if (id === state.open) { closeDetail(); toast('다른 기기에서 지운 메모예요'); }
    }
    if (state.menu.startsWith('cat:') && !state.cats.has(state.menu.slice(4))) state.menu = 'all';
    renderAll();
    if (openChanged) refreshDetail();
  }
  function onRemote(p) {
    if (p.table === 'memo_notes' && p.eventType !== 'DELETE') {
      const n = state.notes.get(p.new.id), r = p.new;
      if (n && (n.saving || (n.version >= r.version && n.kind === r.kind && n.category_id === r.category_id && n.favorite === r.favorite))) return;   // 내가 방금 저장한 것
    }
    if (p.table === 'memo_notes' && p.eventType === 'DELETE' && !state.notes.has(p.old.id)) return;
    syncSoon(400);
  }

  /* ---------------- 검색 ---------------- */
  const squash = (s) => String(s).toLowerCase().replace(/\s+/g, '');
  function hayOf(n) {
    if (!n.hay) n.hay = [n.title, n.body, ...n.steps, ...n.tags, ...n.files.map((f) => f.name), ...n.links.map((l) => `${l.label}\u0001${l.url}`)].map(squash).join('\u0001');
    return n.hay;
  }
  /** 여러 단어는 모두 포함, 띄어쓰기 무시. #단어 는 태그만 */
  function readQuery(q) {
    const words = q.trim().split(/\s+/).filter(Boolean);
    return { words: words.filter((w) => !/^#./.test(w)).map(squash), tags: words.filter((w) => /^#./.test(w)).map((w) => squash(w.slice(1))) };
  }
  function findNotes() {
    const Q = readQuery(state.q), searching = Q.words.length + Q.tags.length > 0;
    const list = [...state.notes.values()].filter((n) => !hidden(n) && (searching
      ? Q.words.every((w) => hayOf(n).includes(w)) && Q.tags.every((t) => n.tags.some((x) => squash(x).startsWith(t)))
      : inMenu(n, state.menu)));
    const top = (n) => (searching && Q.words.length && Q.words.every((w) => squash(n.title).includes(w)) ? 0 : 1);   // 제목에 있으면 먼저
    list.sort((a, b) => top(a) - top(b) || String(b.updated_at).localeCompare(String(a.updated_at)));
    return { list, searching, words: Q.words };
  }
  /** 원래 글에서 찾은 자리들 [[시작, 끝], …] (띄어쓰기를 건너뛰고 맞춤) */
  function findRanges(text, words) {
    const at = []; let s = '';
    for (let i = 0; i < text.length; i++) if (!/\s/.test(text[i])) { const c = text[i].toLowerCase(); s += c.length === 1 ? c : text[i]; at.push(i); }
    const out = [];
    for (const w of words) for (let i = s.indexOf(w); i >= 0; i = s.indexOf(w, i + w.length)) out.push([at[i], at[i + w.length - 1] + 1]);
    out.sort((a, b) => a[0] - b[0]);
    const merged = [];
    for (const r of out) { const l = merged[merged.length - 1]; if (l && r[0] <= l[1]) l[1] = Math.max(l[1], r[1]); else merged.push(r); }
    return merged;
  }
  function marked(text, words) {
    if (!words.length) return [text];
    const out = []; let p = 0;
    for (const [a, b] of findRanges(text, words)) { out.push(text.slice(p, a), el('mark', null, text.slice(a, b))); p = b; }
    out.push(text.slice(p));
    return out.filter((x) => x !== '');
  }
  function snippet(n, words) {
    const text = [n.body, ...n.steps].join('\n').slice(0, 200000).replace(/\s+/g, ' ').trim();
    if (!words.length) return [text.slice(0, 140)];
    const hit = findRanges(text, words)[0];
    const from = hit ? Math.max(0, hit[0] - 24) : 0;
    return [from ? '…' : '', ...marked(text.slice(from, from + 140), words)];
  }

  /* ---------------- 메뉴·목록 그리기 ---------------- */
  function setMenu(menu) {
    state.menu = menu; state.limit = PAGE;
    if (state.q) { state.q = ''; $('#m-q').value = ''; $('#m-q-clear').hidden = true; }
    try { sessionStorage.setItem(SS_MENU, menu); } catch (e) {}
    toggleSide(false);
    renderAll();
    $('#m-list').scrollTop = 0;
  }
  function toggleSide(open) {
    $('#m-side').classList.toggle('open', open);
    $('#m-shade').hidden = !open;
    if (open) $('#m-side button').focus();
  }
  function renderSide() {
    const notes = [...state.notes.values()].filter((n) => !hidden(n));
    const nav = (menu, ic, label, cls, tail) => el('div', { class: `m-nav ${cls || ''}${state.menu === menu && !state.q ? ' on' : ''}` },
      el('button', { type: 'button', class: 'm-nav-go', 'aria-current': state.menu === menu && !state.q ? 'page' : null, onclick: () => setMenu(menu) },
        ic ? icon(ic) : null, el('span', null, label), el('span', { class: 'm-n' }, notes.filter((n) => inMenu(n, menu)).length)),
      tail);
    const catNav = (c, cls, ic) => nav('cat:' + c.id, ic, c.name, cls, iconBtn('more', `${c.name} 관리`, (e) => openPop(e.currentTarget, [
      ['이름 바꾸기', () => editCategory({ cat: c, scope: c.scope })],
      ...(c.scope === 'manual' && !c.parent_id ? [['소분류 추가', () => editCategory({ scope: 'manual', parent: c })]] : []),
      ['지우기', () => removeCategory(c), 'danger']])));
    const mine = catsOf('custom');
    const side = $('#m-side'), top = side.scrollTop;
    side.replaceChildren(...[
      nav('all', 'all', '전체 메모'),
      nav('work', 'work', '업무 메모'),
      nav('manual', 'manual', '업무 매뉴얼', '', iconBtn('plus', '매뉴얼 대분류 추가', () => editCategory({ scope: 'manual' }))),
      catsOf('manual').map((c) => [catNav(c, 'lv1'), catsOf('manual', c.id).map((s) => catNav(s, 'lv2'))]),
      nav('personal', 'personal', '개인 메모'),
      nav('fav', 'star', '즐겨찾기'),
      el('div', { class: 'm-side-head' }, '내 카테고리', iconBtn('plus', '카테고리 추가', () => editCategory({ scope: 'custom' }))),
      mine.map((c) => catNav(c, '', 'folder')),
      mine.length ? null : el('p', { class: 'm-side-empty' }, '+ 를 눌러 만들어 보세요'),
      notes.some((n) => inMenu(n, 'none')) ? nav('none', 'folder', '미분류') : null,
      el('div', { class: 'm-side-foot' }, el('div', { class: 'm-nav' }, el('button', { type: 'button', class: 'm-nav-go', onclick: openBackup }, icon('backup'), el('span', null, '백업 · 복원')))),
    ].flat(3).filter(Boolean));
    side.scrollTop = top;
  }
  function renderList() {
    clearTimeout(listTimer); listTimer = 0;
    const { list, searching, words } = findNotes();
    $('#m-list-title').textContent = searching ? '검색 결과' : menuTitle(state.menu);
    $('#m-count').textContent = `${list.length}개`;
    const box = $('#m-list'), top = box.scrollTop;
    if (!list.length) {
      return box.replaceChildren(el('div', { class: 'm-empty' }, searching
        ? [el('b', null, '찾는 메모가 없어요'), '다른 단어로 검색해 보세요.']
        : [el('b', null, '아직 글이 없어요'), '[새 메모]를 눌러 적어 보세요.']));
    }
    const showPlace = searching || !['work', 'personal', 'none'].includes(state.menu);
    box.replaceChildren(el('ul', { class: 'm-list' }, list.slice(0, state.limit).map((n) => {
      const body = snippet(n, words), files = n.files.length + n.links.length;
      return el('li', null, el('button', { type: 'button', class: 'm-item' + (n.id === state.open ? ' on' : ''), 'data-id': n.id, 'aria-current': n.id === state.open ? 'true' : null, onclick: () => openNote(n.id) },
        el('span', { class: 'm-item-t' }, el('span', null, n.title.trim() ? marked(n.title, words) : '제목 없음'), n.favorite ? icon('star') : null),
        body.some(Boolean) ? el('span', { class: 'm-item-b' }, body) : null,
        el('span', { class: 'm-item-m' }, el('span', null, fmtShort(n.updated_at)),
          showPlace ? el('span', { class: 'm-where' }, placeLabel(n)) : null,
          files ? [icon('clip'), files] : null,
          n.tags.length ? el('span', { class: 'm-tag-s' }, n.tags.map((t) => '#' + t).join(' ')) : null)));
    })), list.length > state.limit ? el('button', { type: 'button', class: 'm-more', onclick: () => { state.limit += PAGE; renderList(); } }, `더 보기 (${list.length - state.limit}개)`) : '');
    box.scrollTop = top;
  }
  let listTimer = 0;
  function renderListSoon() { if (!listTimer) listTimer = setTimeout(() => { if (state.ready) renderAll(); }, 250); }
  function renderAll() { renderSide(); renderList(); }

  /* ---------------- 메모 열기·닫기 ---------------- */
  /** 다른 메모로 옮길 때: 빈 새 메모는 버리고, 쓰던 글은 저장 */
  function leave() {
    const n = state.notes.get(state.open);
    if (!n) return;
    if (n.isNew && !n.up && isBlank(n)) { clearTimeout(n.timer); state.notes.delete(n.id); }
    else save(n);
  }
  function openNote(id, focus) {
    if (state.open !== id) leave();
    const n = state.notes.get(id);
    if (!n) return;
    const wasList = $('#m-app').dataset.view === 'list';
    state.open = id;
    $('#m-app').dataset.view = 'detail';
    const url = '#' + id;
    if (phone.matches && wasList) history.pushState({ memo: 1 }, '', url); else history.replaceState(history.state, '', url);   // 휴대폰 뒤로 가기 = 목록
    renderAll(); renderDetail();
    if (focus) $('.m-in-title').focus();
  }
  function closeDetail() {
    leave();
    state.open = '';
    $('#m-app').dataset.view = 'list';
    history.replaceState(null, '', location.pathname + location.search);
    renderAll(); renderDetail();
  }
  function newNote() {
    const m = state.menu, c = m.startsWith('cat:') ? state.cats.get(m.slice(4)) : null;
    const kind = c ? c.scope : m === 'none' ? 'custom' : ['work', 'personal', 'manual'].includes(m) ? m : 'work';
    if (state.q) setMenu(m);
    leave();
    const now = new Date().toISOString();
    const n = applyRow({ id: uuid(), kind, category_id: c ? c.id : null, favorite: false, version: 1, created_at: now, updated_at: now, text_at: now, title: '', body: '', steps: kind === 'manual' ? [''] : [], tags: [], links: [], files: [] });
    n.isNew = true;
    openNote(n.id, true);
  }
  async function deleteNote(n) {
    if (!(await confirmBox('메모 지우기', `'${n.title.trim() || '제목 없음'}'을(를) 지울까요? ${n.files.length ? `첨부 ${n.files.length}개와 ` : ''}수정 이력도 함께 지워지고 되돌릴 수 없어요.`, '지우기'))) return;
    n.gone = true;
    clearTimeout(n.timer); clearTimeout(n.retry);
    if (n.saving) await n.saving;
    try { if (!n.isNew) fail(await state.sb.from('memo_notes').delete().eq('id', n.id).select('id')); }
    catch (e) { n.gone = false; return toast('지우지 못했어요. ' + errText(e), true); }
    state.gone.add(n.id); state.notes.delete(n.id); dropDraft(n.id);
    if (state.open === n.id) { state.open = ''; closeDetail(); } else renderAll();
    toast('지웠어요');
    try {                                                     // 첨부 원본 정리
      const box = state.sb.storage.from(BUCKET), dir = `${state.uid}/${n.id}`;
      const names = fail(await box.list(dir, { limit: 1000 })).map((f) => `${dir}/${f.name}`);
      if (names.length) fail(await box.remove(names));
    } catch (e) { toast('첨부 원본 일부를 지우지 못했어요', true); }
  }

  /* ---------------- 내용 그리기 ---------------- */
  const canGrow = window.CSS && CSS.supports('field-sizing', 'content');
  function grow(ta) {
    if (canGrow || !ta.isConnected) return;
    const box = $('.m-d-scroll'), top = box ? box.scrollTop : 0;
    ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px';
    if (box) box.scrollTop = top;
  }
  function showStatus(n) {
    if (state.open !== n.id) return;
    const s = $('.m-status'); if (!s) return;
    const text = n.err ? (isAuthError(n.err) ? '저장 안 됨 · 로그인이 끊겼어요' : (n.err.status >= 400 && n.err.status < 500 ? '저장 안 됨' : '저장 안 됨 · 다시 시도하는 중'))
      : n.isNew && isBlank(n) ? '적으면 자동으로 저장돼요' : n.saving || n.dirty.size ? '저장 중…' : '저장됨';
    if (s.textContent !== text) s.textContent = text;
    s.classList.toggle('err', !!n.err);
    $('.m-dates').textContent = `작성 ${fmtFull(n.created_at)} · 최종 수정 ${fmtFull(n.updated_at)}`;
    $('.m-hist-btn').disabled = !!n.isNew;
  }
  /** 다른 기기 내용이 들어왔을 때: 쓰던 칸·커서를 지키며 다시 그림 */
  function refreshDetail() {
    if (!state.notes.has(state.open)) return;
    const a = document.activeElement, key = a && a.dataset ? a.dataset.f : '';
    const sel = key && 'selectionStart' in a ? [a.selectionStart, a.selectionEnd] : null;
    const top = $('.m-d-scroll') ? $('.m-d-scroll').scrollTop : 0;
    renderDetail();
    $('.m-d-scroll').scrollTop = top;
    const b = key && $(`[data-f="${key}"]`);
    if (b) { b.focus({ preventScroll: true }); if (sel && b.setSelectionRange) b.setSelectionRange(...sel); }
  }
  function placeSelect(n) {
    const now = n.kind + (n.category_id ? ':' + n.category_id : '');
    const opt = (v, t) => el('option', { value: v, selected: v === now }, t);
    const mine = catsOf('custom');
    return el('select', { class: 'm-place', 'aria-label': '분류', 'data-f': 'place', onchange: (e) => {
      const [kind, id] = e.target.value.split(':');
      n.kind = kind; n.category_id = id || null;
      if (kind === 'manual' && !n.steps.length) n.steps = [''];
      touch(n, 'place'); refreshDetail();
    } }, opt('work', '업무 메모'), opt('personal', '개인 메모'),
      el('optgroup', { label: '업무 매뉴얼' }, opt('manual', '업무 매뉴얼 (분류 없음)'),
        catsOf('manual').map((c) => [opt('manual:' + c.id, c.name), catsOf('manual', c.id).map((s) => opt('manual:' + s.id, `${c.name} › ${s.name}`))]).flat(2)),
      mine.length || n.kind === 'custom' ? el('optgroup', { label: '내 카테고리' }, n.kind === 'custom' && !n.category_id ? opt('custom', '미분류') : null, mine.map((c) => opt('custom:' + c.id, c.name))) : null);
  }
  function renderDetail() {
    const box = $('#m-detail'), n = state.notes.get(state.open);
    if (!n) return box.replaceChildren(el('div', { class: 'm-empty' }, el('b', null, '메모를 골라 주세요'), '왼쪽 목록에서 고르거나 [새 메모]를 누르세요.'));

    const body = el('textarea', { class: 'm-in-body', 'data-f': 'body', maxlength: 200000, 'aria-label': '본문', placeholder: n.kind === 'manual' ? '이 업무의 개요, 주의할 점' : '내용을 적어 주세요', value: n.body,
      oninput: (e) => { n.body = e.target.value; grow(e.target); touch(n, 'body'); renderBodyLinks(n); } });
    const star = iconBtn('star', '즐겨찾기', () => { n.favorite = !n.favorite; star.classList.toggle('on', n.favorite); star.setAttribute('aria-pressed', n.favorite); touch(n, 'favorite'); }, 'icon-btn' + (n.favorite ? ' on' : ''));
    star.setAttribute('aria-pressed', n.favorite);

    const scroll = el('div', { class: 'm-d-scroll' + (n.kind === 'manual' ? ' is-manual' : '') },
      placeSelect(n),
      el('input', { class: 'm-in-title', type: 'text', 'data-f': 'title', maxlength: 200, placeholder: '제목', 'aria-label': '제목', autocomplete: 'off', value: n.title,
        oninput: (e) => { n.title = e.target.value; touch(n, 'title'); },
        onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); body.focus(); } } }),
      el('p', { class: 'm-dates' }),
      el('div', { class: 'm-tags' }),
      body,
      n.kind === 'manual' || n.steps.some((s) => s.trim()) ? el('section', { class: 'm-sec', 'aria-label': '업무 처리 절차' },
        el('h3', { class: 'm-sec-h' }, '업무 처리 절차'), el('ol', { class: 'm-steps' }),
        el('button', { type: 'button', class: 'btn btn-ghost m-btn-s m-step-add', onclick: () => { n.steps.push(''); drawSteps(n, n.steps.length - 1); } }, icon('plus'), '단계 추가')) : null,
      el('section', { class: 'm-sec m-attach', 'aria-label': '첨부' }));
    scroll.addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); scroll.classList.add('drop'); } });
    scroll.addEventListener('dragleave', (e) => { if (!scroll.contains(e.relatedTarget)) scroll.classList.remove('drop'); });
    scroll.addEventListener('drop', (e) => { scroll.classList.remove('drop'); if (e.dataTransfer.files.length) { e.preventDefault(); addFiles(n, e.dataTransfer.files); } });
    scroll.addEventListener('paste', (e) => {                 // 화면 캡처 붙여넣기 (글자가 함께 있으면 글자로)
      const d = e.clipboardData;
      if (d && d.files.length && !d.getData('text/plain')) { e.preventDefault(); addFiles(n, d.files, true); }
    });

    box.replaceChildren(
      el('div', { class: 'm-d-head' },
        el('button', { type: 'button', class: 'm-d-back', onclick: () => { if (history.state && history.state.memo) history.back(); else closeDetail(); } }, icon('back'), '목록'),
        el('span', { class: 'm-status', role: 'status' }), star,
        iconBtn('clock', '수정 이력', () => openHistory(n), 'icon-btn m-hist-btn'),
        iconBtn('trash', '지우기', () => deleteNote(n), 'icon-btn del')),
      scroll);
    drawTags(n); drawSteps(n); drawAttach(n); showStatus(n);
    grow(body);
  }

  function drawTags(n, focus) {
    const box = $('.m-tags'); if (!box) return;
    const add = (input) => {
      const t = input.value.replace(/[#,]/g, ' ').trim().replace(/\s+/g, ' ').slice(0, 20);
      input.value = '';
      if (!t || n.tags.includes(t)) return false;
      if (n.tags.length >= 20) { toast('태그는 20개까지 넣을 수 있어요', true); return false; }
      n.tags = n.tags.concat(t); touch(n, 'tags');
      return true;
    };
    const known = [...new Set([...state.notes.values()].flatMap((x) => x.tags))].filter((t) => !n.tags.includes(t)).sort();
    const input = el('input', { class: 'm-tag-in', type: 'text', 'data-f': 'tag', maxlength: 21, placeholder: '# 태그 추가', 'aria-label': '태그 추가', autocomplete: 'off', list: 'm-tag-list', enterkeyhint: 'done',
      onkeydown: (e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); if (add(e.target)) drawTags(n, true); }
        else if (e.key === 'Backspace' && !e.target.value && n.tags.length) { n.tags = n.tags.slice(0, -1); touch(n, 'tags'); drawTags(n, true); }
      },
      onblur: (e) => { if (e.target.isConnected && add(e.target)) drawTags(n); } });
    box.replaceChildren(...n.tags.map((t) => el('span', { class: 'm-tag' },
      el('button', { type: 'button', title: '이 태그로 검색', onclick: () => searchFor('#' + t.replace(/\s+/g, '')) }, '#' + t),
      el('button', { type: 'button', 'aria-label': `${t} 태그 빼기`, onclick: () => { n.tags = n.tags.filter((x) => x !== t); touch(n, 'tags'); drawTags(n); } }, icon('x')))),
      input, el('datalist', { id: 'm-tag-list' }, known.map((t) => el('option', { value: t }))));
    if (focus) input.focus();
  }

  function drawSteps(n, focus) {
    const box = $('.m-steps'); if (!box) return;
    const move = (i, d) => { const s = n.steps; [s[i], s[i + d]] = [s[i + d], s[i]]; touch(n, 'steps'); drawSteps(n, i + d); };
    box.replaceChildren(...n.steps.map((s, i) => el('li', { class: 'm-step' },
      el('span', { class: 'm-step-n', 'aria-hidden': 'true' }, i + 1),
      el('textarea', { rows: 1, 'data-f': 'step' + i, 'aria-label': `${i + 1}단계`, placeholder: `${i + 1}단계에 할 일`, value: s, oninput: (e) => { n.steps[i] = e.target.value; grow(e.target); touch(n, 'steps'); } }),
      el('span', { class: 'm-step-b' },
        Object.assign(iconBtn('up', `${i + 1}단계 위로`, () => move(i, -1)), { disabled: i === 0 }),
        Object.assign(iconBtn('down', `${i + 1}단계 아래로`, () => move(i, 1)), { disabled: i === n.steps.length - 1 }),
        iconBtn('x', `${i + 1}단계 지우기`, async () => {
          if (n.steps[i].trim() && !(await confirmBox(`${i + 1}단계 지우기`, '이 단계를 지울까요?', '지우기'))) return;
          n.steps.splice(i, 1); touch(n, 'steps'); drawSteps(n);
        })))));
    box.querySelectorAll('textarea').forEach(grow);
    if (focus != null) { const t = $(`[data-f="step${focus}"]`); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } }
  }

  /* ---------------- 첨부 (이미지·파일·링크) ---------------- */
  const isImage = (f) => /^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(f.type || '');
  const bodyUrls = (n) => [...new Set((([n.body, ...n.steps].join('\n')).match(/https?:\/\/[^\s<>"'`]+/gi) || []).map((u) => normalizeUrl(u.replace(/[).,;:!?\]}]+$/, ''))).filter(Boolean))].slice(0, 30);
  const outLink = (url, text) => el('a', { href: url, target: '_blank', rel: 'noopener noreferrer', title: url }, text);
  async function signUrls(paths) {
    const old = Date.now() - (URL_SEC - 600) * 1000;
    const need = paths.filter((p) => !state.urls.has(p) || state.urls.get(p).at < old);
    if (need.length) for (const r of fail(await state.sb.storage.from(BUCKET).createSignedUrls(need, URL_SEC))) if (r.signedUrl) state.urls.set(r.path, { url: r.signedUrl, at: Date.now() });
  }
  function drawAttach(n) {
    const box = $('.m-attach'); if (!box || state.open !== n.id) return;
    const picker = el('input', { type: 'file', multiple: true, hidden: true, onchange: (e) => { addFiles(n, e.target.files); e.target.value = ''; } });
    const links = {};                                         // 경로 → <a>
    const fileLink = (f, ...kids) => (links[f.path] = el('a', { target: '_blank', rel: 'noopener noreferrer', title: f.name, onclick: (e) => {
      const u = state.urls.get(f.path);
      if (!e.currentTarget.href || !u || Date.now() - u.at > (URL_SEC - 60) * 1000) { e.preventDefault(); drawAttach(n); toast('파일을 다시 준비했어요. 한 번 더 눌러 주세요'); }
    } }, kids));
    const imgs = n.files.filter(isImage), rest = n.files.filter((f) => !isImage(f));
    box.replaceChildren(
      el('div', { class: 'm-sec-h' }, el('span', null, '첨부'), el('span', { class: 'm-sec-btns' }, picker,
        el('button', { type: 'button', class: 'btn btn-ghost m-btn-s', onclick: () => picker.click() }, icon('clip'), '이미지·파일'),
        el('button', { type: 'button', class: 'btn btn-ghost m-btn-s', onclick: () => addLink(n) }, icon('link'), '링크'))),
      imgs.length ? el('div', { class: 'm-imgs' }, imgs.map((f) => el('div', { class: 'm-img' }, fileLink(f, el('img', { alt: f.name, loading: 'lazy' })), iconBtn('x', `${f.name} 지우기`, () => removeFile(n, f), 'm-img-x')))) : '',
      el('ul', { class: 'm-files' },
        rest.map((f) => el('li', { class: 'm-file' }, icon('clip'), fileLink(f, f.name), el('small', null, fmtSize(f.size)), iconBtn('x', `${f.name} 지우기`, () => removeFile(n, f)))),
        n.links.map((l) => el('li', { class: 'm-file' }, icon('link'), normalizeUrl(l.url) ? outLink(normalizeUrl(l.url), l.label || l.url) : el('span', null, l.label),
          iconBtn('x', '링크 빼기', () => { n.removed.add(l.url); n.links = n.links.filter((x) => x !== l); touch(n, 'links'); drawAttach(n); })))),
      el('ul', { class: 'm-files m-body-links' }),
      n.up ? el('p', { class: 'm-up', role: 'status' }, `파일 ${n.up}개 올리는 중…`) : '',
      n.files.length || n.links.length || n.up ? '' : el('p', { class: 'm-hint' }, '파일을 끌어 놓거나, 화면 캡처를 붙여넣어도 돼요. (파일당 50MB까지)'));
    renderBodyLinks(n);
    if (n.files.length) signUrls(n.files.map((f) => f.path)).then(() => {
      for (const f of n.files) {
        const a = links[f.path], u = state.urls.get(f.path);
        if (!a || !u) continue;
        a.href = isImage(f) ? u.url : u.url + '&download=' + encodeURIComponent(f.name);
        const img = $('img', a); if (img) img.src = u.url;
      }
    }).catch(() => {});
  }
  /** 본문에 적은 주소는 누를 수 있게 아래에 보여 줌 */
  function renderBodyLinks(n) {
    const box = $('.m-body-links'); if (!box) return;
    const have = new Set(n.links.map((l) => l.url)), urls = bodyUrls(n).filter((u) => !have.has(u));
    if (box.dataset.k === urls.join(' ')) return;
    box.dataset.k = urls.join(' ');
    box.style.marginTop = urls.length ? '6px' : '';
    box.replaceChildren(...urls.map((u) => el('li', { class: 'm-file' }, icon('link'), outLink(u, u), el('small', { style: 'padding-right:8px' }, '본문 속 주소'))));
  }
  async function addFiles(n, list, pasted) {
    const files = [...list];
    for (const f of files.filter((x) => x.size > MAX_FILE)) toast(`'${f.name}'은(는) 50MB가 넘어 넣을 수 없어요`, true);
    const ok = files.filter((f) => f.size <= MAX_FILE);
    if (!ok.length) return;
    n.up += ok.length; drawAttach(n);
    for (const f of ok) {
      const d = new Date();
      const ext = (f.name.match(/\.([a-z0-9]{1,8})$/i) || ['', ''])[1].toLowerCase();
      const name = pasted ? `붙여넣은 이미지 ${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${ext || 'png'}` : f.name.normalize('NFC').slice(0, 200);
      const path = `${state.uid}/${n.id}/${uuid()}${ext ? '.' + ext : ''}`;
      try {
        fail(await state.sb.storage.from(BUCKET).upload(path, f, { contentType: f.type || 'application/octet-stream' }));
        if (n.gone) { state.sb.storage.from(BUCKET).remove([path]); return; }
        n.files = n.files.concat({ path, name, size: f.size, type: f.type || '' });
        touch(n, 'files');
      } catch (e) { toast(`'${name}'을(를) 올리지 못했어요. ${errText(e)}`, true); }
      n.up -= 1; drawAttach(n);
    }
  }
  async function removeFile(n, f) {
    if (!(await confirmBox('첨부 지우기', `'${f.name}'을(를) 지울까요? 되돌릴 수 없어요.`, '지우기'))) return;
    n.removed.add(f.path);
    n.files = n.files.filter((x) => x.path !== f.path);
    touch(n, 'files'); drawAttach(n);
    await save(n);
    if (n.err) return;                                        // 메모에서 빠진 것이 저장된 뒤에만 원본을 지움
    try { fail(await state.sb.storage.from(BUCKET).remove([f.path])); } catch (e) { toast('첨부 원본을 지우지 못했어요', true); }
  }
  async function addLink(n) {
    const url = el('input', { type: 'url', inputmode: 'url', placeholder: 'https://', autocomplete: 'off' });
    const label = el('input', { type: 'text', maxlength: 60, placeholder: '예: 점검 기준 문서', autocomplete: 'off' });
    const link = await dialog({ title: '링크 추가', sm: true,
      body: el('div', { class: 'form' }, el('label', { class: 'field' }, el('span', null, '주소'), url), el('label', { class: 'field' }, el('span', null, '이름 (선택)'), label)),
      actions: [{ label: '취소', value: null }, { label: '추가', cls: 'btn-primary', run: async (error) => {
        const u = normalizeUrl(url.value);
        if (!u) return void error('주소를 확인해 주세요. 예) https://example.com');
        return { label: label.value.trim(), url: u };
      } }] });
    if (!link || n.links.some((l) => l.url === link.url)) return;
    n.removed.delete(link.url);
    n.links = n.links.concat(link); touch(n, 'links'); drawAttach(n);
  }

  /* ---------------- 수정 이력 ---------------- */
  async function openHistory(n) {
    await save(n);
    let rows;
    try { rows = fail(await state.sb.from('memo_history').select(HIST_COLS).eq('note_id', n.id).order('saved_at', { ascending: false }).limit(200)); }
    catch (e) { return toast('이력을 불러오지 못했어요. ' + errText(e), true); }
    await dialog({ title: '수정 이력', body: (close) => el('div', null,
      el('p', null, rows.length ? '고치기 전 글이에요. 되돌려도 지금 글은 이력에 남아요.' : '아직 이력이 없어요. 글을 쓴 지 10분이 지난 뒤 다시 고치면, 고치기 전 글이 여기에 남아요.'),
      el('ul', { class: 'm-hist' }, rows.map((r) => el('li', null, el('details', null,
        el('summary', null, fmtFull(r.saved_at), el('small', null, r.title.trim() || '제목 없음')),
        el('div', { class: 'm-old' }, el('h4', null, r.title.trim() || '제목 없음'),
          el('div', { class: 'm-old-b' }, r.body, arr(r.steps).length ? el('ol', null, arr(r.steps).map((s) => el('li', null, s))) : null),
          arr(r.tags).length ? el('p', null, r.tags.map((t) => '#' + t).join(' ')) : null,
          el('div', { class: 'btn-row' }, el('button', { type: 'button', class: 'btn btn-primary m-btn-s', onclick: async (e) => {
            e.currentTarget.disabled = true;
            if (await revert(n, r)) close(true);
          } }, '이 글로 되돌리기')))))))) });
  }
  async function revert(n, r) {
    try { await save(n); if (n.err) throw n.err; await keepHistory(Object.assign({ id: n.id, version: n.version, text_at: n.text_at }, pack(n))); }
    catch (e) { toast('되돌리지 못했어요. ' + errText(e), true); return false; }
    Object.assign(n, { title: r.title, body: r.body, steps: arr(r.steps).map(String), tags: arr(r.tags) });
    TEXT.forEach((f) => touch(n, f));
    await save(n);
    renderDetail(); renderAll();
    toast('되돌렸어요');
    return true;
  }

  /* ---------------- 백업·복원 ---------------- */
  async function openBackup() {
    toggleSide(false);
    const picker = el('input', { type: 'file', accept: '.json,application/json', hidden: true });
    await dialog({ title: '백업 · 복원', body: (close) => {
      const down = el('button', { type: 'button', class: 'btn btn-primary', onclick: async () => {
        down.disabled = true;
        try { await exportJson(); } catch (e) { toast('백업하지 못했어요. ' + errText(e), true); }
        down.disabled = false;
      } }, '백업 파일 저장');
      picker.addEventListener('change', async () => {
        const f = picker.files[0]; picker.value = '';
        if (!f) return;
        try { const data = readBackup(JSON.parse(await f.text())); close(); restoreBox(data); }
        catch (e) { toast(e.plain || '메모 백업 파일이 아니에요', true); }
      });
      return el('div', null,
        el('p', null, '메모·매뉴얼, 분류, 수정 이력을 파일 하나로 저장해요. 첨부 이미지·파일의 원본은 들어가지 않아요.'),
        el('div', { class: 'btn-row' }, down), el('hr'),
        el('p', null, '저장해 둔 백업 파일로 메모를 되살려요. 지금 있는 메모가 지워지는 일은 없어요.'),
        el('div', { class: 'btn-row' }, picker, el('button', { type: 'button', class: 'btn btn-ghost', onclick: () => picker.click() }, '백업 파일로 복원')));
    } });
  }
  async function exportJson() {
    await flush();
    const [cats, notes, history] = await Promise.all([fetchAll('memo_categories', CAT_COLS), fetchAll('memo_notes', COLS), fetchAll('memo_history', HIST_COLS)]);
    const d = new Date();
    const blob = new Blob([JSON.stringify({ app: 'MY WORKSPACE MEMO', version: 1, exported_at: d.toISOString(), categories: cats, notes, history }, null, 1)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: `my-workspace-memo-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast(`메모 ${notes.length}개를 파일로 저장했어요`);
  }
  /** 백업 파일 검사·정리 */
  function readBackup(raw) {
    if (!raw || raw.app !== 'MY WORKSPACE MEMO' || !Array.isArray(raw.notes)) throw Object.assign(new Error(), { plain: '메모 백업 파일이 아니에요' });
    const isId = (v) => typeof v === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v);
    const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const date = (v) => (v && !isNaN(Date.parse(v)) ? new Date(v).toISOString() : new Date().toISOString());
    const int = (v) => (Number.isInteger(v) && v > 0 ? v : 1);
    const text = (n) => ({ title: str(n.title, 200), body: str(n.body, 200000), steps: arr(n.steps).filter((s) => typeof s === 'string'), tags: arr(n.tags).filter((s) => typeof s === 'string').slice(0, 20) });
    return {
      at: date(raw.exported_at),
      cats: arr(raw.categories).filter((c) => c && isId(c.id) && str(c.name, 30).trim() && ['manual', 'custom'].includes(c.scope))
        .map((c) => ({ id: c.id, scope: c.scope, parent_id: isId(c.parent_id) ? c.parent_id : null, name: str(c.name, 30), sort_order: Number.isInteger(c.sort_order) ? c.sort_order : 0, created_at: date(c.created_at) })),
      notes: arr(raw.notes).filter((n) => n && isId(n.id)).map((n) => Object.assign(text(n), {
        id: n.id, kind: ['work', 'personal', 'manual', 'custom'].includes(n.kind) ? n.kind : 'work', category_id: isId(n.category_id) ? n.category_id : null, favorite: n.favorite === true, version: int(n.version),
        links: arr(n.links).filter((l) => l && normalizeUrl(l.url)).map((l) => ({ label: str(l.label, 60), url: normalizeUrl(l.url) })),
        files: arr(n.files).filter((f) => f && typeof f.path === 'string' && f.path.startsWith(`${state.uid}/${n.id}/`)).map((f) => ({ path: f.path, name: str(f.name, 200), size: Number(f.size) || 0, type: str(f.type, 100) })),
        text_at: date(n.text_at), created_at: date(n.created_at), updated_at: date(n.updated_at) })),
      history: arr(raw.history).filter((h) => h && isId(h.id) && isId(h.note_id)).map((h) => Object.assign(text(h), { id: h.id, note_id: h.note_id, version: h.version == null ? null : int(h.version), saved_at: date(h.saved_at) })),
    };
  }
  async function restoreBox(data) {
    const radio = (v, t, d, on) => el('label', { class: 'radio' }, el('input', { type: 'radio', name: 'mode', value: v, checked: on }), el('span', null, el('b', null, t), el('br'), el('span', { class: 'muted small' }, d)));
    let form;
    const done = await dialog({ title: '백업 파일로 복원',
      body: form = el('div', null, el('p', null, `${fmtFull(data.at)}에 저장한 백업 · 메모 ${data.notes.length}개`),
        radio('missing', '지워진 메모만 되살리기', '지금 있는 메모는 그대로 둬요', true),
        radio('all', '백업 때 내용으로 모두 되돌리기', "같은 메모는 백업 내용으로 바뀌고, 지금 글은 '수정 이력'에 남아요. 백업 뒤에 쓴 새 메모는 그대로예요")),
      actions: [{ label: '취소', value: null }, { label: '복원', cls: 'btn-primary', run: () => runRestore(data, $('input:checked', form).value) }] });
    if (done) toast(`되살린 메모 ${done.added}개` + (done.changed ? ` · 되돌린 메모 ${done.changed}개` : '') + (done.lost ? ` · 원본이 없는 첨부 ${done.lost}개는 뺐어요` : ''));
  }
  async function runRestore(data, mode) {
    await flush(); await sync();
    // 1) 분류: 같은 것이 있으면 그것을 쓰고, 없으면 만듦 (대분류 먼저)
    const map = new Map();
    for (const c of data.cats.slice().sort((a, b) => (a.parent_id ? 1 : 0) - (b.parent_id ? 1 : 0))) {
      const parent = c.parent_id ? map.get(c.parent_id) || null : null;
      if (c.parent_id && !parent) continue;
      const have = state.cats.get(c.id) || catsOf(c.scope, parent).find((x) => x.name === c.name);
      if (have) { map.set(c.id, have.id); continue; }
      const row = fail(await state.sb.from('memo_categories').insert(Object.assign({}, c, { parent_id: parent })).select(CAT_COLS).single());
      state.cats.set(row.id, row); map.set(c.id, row.id);
    }
    // 2) 메모: 첨부는 원본이 남아 있는 것만
    let lost = 0, changed = 0;
    const alive = async (n) => {
      if (!n.files.length) return [];
      const names = new Set(fail(await state.sb.storage.from(BUCKET).list(`${state.uid}/${n.id}`, { limit: 1000 })).map((f) => f.name));
      const ok = n.files.filter((f) => names.has(f.path.split('/').pop()));
      lost += n.files.length - ok.length;
      return ok;
    };
    const place = (n) => map.get(n.category_id) || null;
    const missing = data.notes.filter((n) => !state.notes.has(n.id));
    for (const n of missing) { n.category_id = place(n); n.files = await alive(n); }
    for (const part of chunk(missing, 50)) fail(await state.sb.from('memo_notes').insert(part).select('id'));
    const ids = new Set(missing.map((n) => n.id));
    for (const part of chunk(data.history.filter((h) => ids.has(h.note_id)), 50)) fail(await state.sb.from('memo_history').insert(part));
    ids.forEach((id) => state.gone.delete(id));
    if (mode === 'all') for (const b of data.notes) {
      const n = state.notes.get(b.id);
      if (!n || ids.has(b.id)) continue;
      const files = await alive(b), have = new Set(files.map((f) => f.path));
      const next = { title: b.title, body: b.body, steps: b.steps, tags: b.tags, links: b.links, files: files.concat(n.files.filter((f) => !have.has(f.path))), kind: b.kind, category_id: place(b), favorite: b.favorite };
      if (Object.keys(next).every((k) => same(next[k], n[k]))) continue;
      if (TEXT.some((k) => !same(next[k], n[k]))) await keepHistory(Object.assign({ id: n.id, version: n.version, text_at: n.text_at }, pack(n)));
      fail(await state.sb.from('memo_notes').update(next).eq('id', b.id).select('id'));
      changed += 1;
    }
    await sync();
    return { added: missing.length, changed, lost };
  }

  /* ---------------- 화면 연결 ---------------- */
  function searchFor(q) { $('#m-q').value = q; onSearch(); if (phone.matches && $('#m-app').dataset.view === 'detail') $('.m-d-back').click(); }
  function onSearch() {
    state.q = $('#m-q').value.trim(); state.limit = PAGE;
    $('#m-q-clear').hidden = !$('#m-q').value;
    renderAll();
    $('#m-list').scrollTop = 0;
  }
  function show(which) {
    for (const id of ['boot', 'login', 'fatal', 'app']) $('#m-' + id).hidden = id !== which;
    for (const id of ['searchbox', 'new']) $('#m-' + id).hidden = which !== 'app';
    state.ready = which === 'app';
    if (which === 'login') { state.notes.forEach((n) => { if (n.dirty.size || n.saving) writeDraft(n); }); state.notes.clear(); $('#m-list').replaceChildren(); $('#m-detail').replaceChildren(); }   // 로그아웃하면 화면에서 글을 치움
  }
  function bind() {
    let timer = 0;
    $('#m-q').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(onSearch, 120); });
    $('#m-q-clear').addEventListener('click', () => { $('#m-q').value = ''; onSearch(); $('#m-q').focus(); });
    $('#m-new').addEventListener('click', newNote);
    $('#m-menu-btn').addEventListener('click', () => toggleSide(true));
    $('#m-shade').addEventListener('click', () => toggleSide(false));
    $('#m-retry').addEventListener('click', () => location.reload());
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePop(); toggleSide(false); } });
    document.addEventListener('pointerdown', (e) => { if (popEl && !popEl.contains(e.target)) closePop(); }, true);
    window.addEventListener('popstate', () => { if (state.ready && phone.matches && $('#m-app').dataset.view === 'detail') closeDetail(); });

    // 저장이 끝난 뒤 워크스페이스로
    $('#m-home').addEventListener('click', (e) => {
      if (!pending().length || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      Promise.race([flush(), new Promise((r) => setTimeout(r, 3000))]).then(() => location.assign('../'));
    });
    document.addEventListener('visibilitychange', () => {
      if (!state.ready) return;
      if (document.visibilityState === 'hidden') { pending().forEach(writeDraft); flush(); }
      else if (Date.now() - syncAt > 5000) flush().then(sync);
    });
    window.addEventListener('pagehide', () => { if (state.ready) pending().forEach(writeDraft); });
    window.addEventListener('beforeunload', (e) => { if (state.ready && pending().length) { pending().forEach(writeDraft); e.preventDefault(); e.returnValue = ''; } });
    window.addEventListener('online', () => { if (state.ready) flush().then(sync); });
  }

  /* ---------------- 시작 ---------------- */
  async function boot() {
    let cfg = window.MW_CONFIG || {};
    if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
      try { const s = JSON.parse(localStorage.getItem('mw-config')); if (s) cfg = { SUPABASE_URL: s.url, SUPABASE_ANON_KEY: s.key }; } catch (e) {}
    }
    bind();
    if (!window.supabase || !cfg.SUPABASE_URL) return show('fatal');
    state.sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'mw-auth', storage: authStorage },
    });
    let session = null;
    try { session = (await state.sb.auth.getSession()).data.session; } catch (e) {}
    if (!session) return show('login');
    state.uid = session.user.id;
    state.sb.auth.onAuthStateChange((ev, s) => { if (ev === 'SIGNED_OUT' || !s) show('login'); });
    try { await loadAll(); } catch (e) { return show(isAuthError(e) ? 'login' : 'fatal'); }
    syncAt = Date.now();

    let menu = '';
    try { menu = sessionStorage.getItem(SS_MENU) || ''; } catch (e) {}
    if (['all', 'work', 'manual', 'personal', 'fav'].includes(menu) || (menu.startsWith('cat:') && state.cats.has(menu.slice(4)))) state.menu = menu;
    show('app');
    renderAll(); renderDetail();
    const id = location.hash.slice(1);
    if (state.notes.has(id)) { if (phone.matches) history.replaceState(null, '', location.pathname + location.search); openNote(id); }
    recoverDrafts();
    state.sb.channel('memo-sync')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'memo_notes' }, onRemote)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'memo_categories' }, onRemote)
      .subscribe();
  }
  document.addEventListener('DOMContentLoaded', boot);
})();
