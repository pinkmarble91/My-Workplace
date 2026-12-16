/* =====================================================================
   MY WORKSPACE — 메인 앱
   ===================================================================== */
(function () {
  'use strict';

  /* ---------------------------------------------------------------
     상수
  --------------------------------------------------------------- */
  const ICONS = [
    'app-window', 'layout-dashboard', 'chart-line', 'chart-bar', 'chart-pie', 'trending-up', 'activity', 'target',
    'briefcase', 'building-2', 'users', 'clipboard-list', 'list-checks', 'calendar', 'clock', 'bell',
    'file-text', 'folder', 'book-open', 'graduation-cap', 'lightbulb', 'sparkles', 'bot', 'zap',
    'database', 'server', 'cloud', 'code', 'terminal', 'cpu', 'wrench', 'rocket',
    'globe', 'link', 'mail', 'message-circle', 'smartphone', 'monitor', 'lock', 'key',
    'wallet', 'won-sign', 'banknote', 'coins', 'piggy-bank', 'circle-dollar-sign', 'hand-coins', 'receipt', 'calculator', 'shopping-cart', 'package', 'truck', 'map', 'plane', 'house',
    'heart', 'coffee', 'camera', 'image', 'music', 'video', 'gamepad-2', 'tag',
  ];
  const COLORS = ['#4056D6', '#0EA5E9', '#14B8A6', '#18A058', '#84CC16', '#F5A524', '#F97316', '#E5484D', '#EC4899', '#8B5CF6', '#64748B', '#1F2937'];
  const STATUS = { dev: '개발 중', live: '운영 중', archived: '보관' };
  const DEFAULT_CATEGORIES = ['회사 업무', '개인', '기타'];
  const SAMPLE_APPS = [
    { name: '업무 대시보드 (샘플)', cat: '회사 업무', icon: 'chart-line', color: '#4056D6', status: 'live', favorite: true,
      description: '테스트용 카드입니다. ⋮ 메뉴 > 수정에서 실제 이름과 URL을 입력하세요.' },
    { name: '가계부 (샘플)', cat: '개인', icon: 'wallet', color: '#18A058', status: 'dev', favorite: false,
      description: '테스트용 카드입니다. 필요 없으면 삭제하세요.' },
    { name: '메모 도구 (샘플)', cat: '기타', icon: 'file-text', color: '#F5A524', status: 'dev', favorite: false,
      description: '테스트용 카드입니다. 카드를 끌어서 순서를 바꿔 보세요.' },
  ];

  /* ---------------------------------------------------------------
     상태
  --------------------------------------------------------------- */
  const state = {
    store: null,
    user: null,
    inApp: false,
    categories: [],
    apps: [],
    settings: { theme: 'system', sort_mode: 'custom', seeded: false },
    filter: { q: '', cat: 'all', fav: false },
    dragging: false,
    busy: 0,
  };
  let gridSortable = null;
  let catSortable = null;

  /* ---------------------------------------------------------------
     유틸
  --------------------------------------------------------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  function pascal(name) {
    return name.split('-').map((s) => s.charAt(0).toUpperCase() + s.slice(1)).join('');
  }
  /** Lucide 에 없는 직접 만든 아이콘 (Lucide 와 같은 24x24, 선 굵기 2) */
  const CUSTOM_ICONS = {
    // 원화(₩) 기호
    'won-sign': [
      ['polyline', { points: '3 5 7.5 19 12 7 16.5 19 21 5' }],
      ['path', { d: 'M2 10h20' }],
      ['path', { d: 'M2 14h20' }],
    ],
  };
  /** Lucide 아이콘 SVG 요소 생성 */
  function icon(name) {
    if (CUSTOM_ICONS[name] && window.lucide) {
      const svg = window.lucide.createElement(CUSTOM_ICONS[name]);
      svg.classList.add('lucide', 'lucide-' + name);
      return svg;
    }
    const def = window.lucide && (window.lucide.icons[pascal(name)] || window.lucide.icons.AppWindow);
    if (!def) return document.createElement('span');
    const svg = window.lucide.createElement(def);
    svg.classList.add('lucide', 'lucide-' + name);
    return svg;
  }
  /** 안전한 요소 생성 (사용자 데이터는 항상 textContent 로 넣음 → XSS 방지) */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k === 'style') el.setAttribute('style', v);
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (k === 'dataset') Object.assign(el.dataset, v);
        else el.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const c of children.flat()) {
      if (c == null || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  function refreshStaticIcons(root) {
    if (window.lucide) window.lucide.createIcons({ root: root || document });
  }
  function toast(msg, type) {
    const el = h('div', { class: 'toast' + (type === 'error' ? ' error' : '') }, icon(type === 'error' ? 'triangle-alert' : 'check'), msg);
    $('#toasts').append(el);
    setTimeout(() => el.remove(), type === 'error' ? 4500 : 2400);
  }
  function errMsg(e) {
    const m = (e && (e.message || e.error_description)) || String(e);
    if (/Invalid login credentials/i.test(m)) return '이메일 또는 비밀번호가 올바르지 않습니다.';
    if (/Email not confirmed/i.test(m)) return '이메일 인증이 완료되지 않은 계정입니다.';
    if (/duplicate key|already exists|unique/i.test(m)) return '이미 같은 이름이 있습니다.';
    if (/Failed to fetch|NetworkError|network/i.test(m)) return '네트워크 연결을 확인하세요.';
    if (/JWT|session/i.test(m)) return '로그인이 만료되었습니다. 다시 로그인하세요.';
    return m;
  }
  /** http(s) 주소만 허용 */
  function normalizeUrl(raw) {
    const v = String(raw || '').trim();
    if (!v) return { ok: false, msg: 'URL을 입력하세요.' };
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'https://' + v;
    let u;
    try { u = new URL(withScheme); } catch (e) { return { ok: false, msg: '올바른 URL 형식이 아닙니다. 예) https://example.com' }; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, msg: 'http:// 또는 https:// 주소만 등록할 수 있습니다.' };
    if (!u.hostname || (!u.hostname.includes('.') && u.hostname !== 'localhost' && !/^\[/.test(u.hostname))) return { ok: false, msg: '도메인을 확인하세요. 예) https://example.com' };
    if (/\s/.test(withScheme)) return { ok: false, msg: 'URL에 공백이 들어갈 수 없습니다.' };
    return { ok: true, url: u.href };
  }
  function isHexColor(c) { return /^#[0-9a-f]{6}$/i.test(String(c || '')); }
  function timeAgo(iso) {
    if (!iso) return '';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return '방금 실행';
    if (s < 3600) return Math.floor(s / 60) + '분 전 실행';
    if (s < 86400) return Math.floor(s / 3600) + '시간 전 실행';
    if (s < 86400 * 30) return Math.floor(s / 86400) + '일 전 실행';
    return new Date(iso).toLocaleDateString('ko-KR') + ' 실행';
  }
  async function withBusy(fn) {
    state.busy++;
    try { return await fn(); } finally { state.busy--; }
  }

  /* ---------------------------------------------------------------
     화면 전환
  --------------------------------------------------------------- */
  function show(id) {
    ['#setup-screen', '#login-screen', '#reset-screen', '#app'].forEach((s) => { $(s).hidden = s !== id; });
    $('#boot').hidden = true;
  }

  /* ---------------------------------------------------------------
     테마
  --------------------------------------------------------------- */
  const darkMQ = window.matchMedia('(prefers-color-scheme: dark)');
  function applyTheme(theme) {
    const dark = theme === 'dark' || (theme === 'system' && darkMQ.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    $('meta[name="theme-color"]').setAttribute('content', dark ? '#0F1117' : '#F5F6F9');
    try { localStorage.setItem('mw-theme', theme); } catch (e) {}
    const btn = $('#theme-btn');
    btn.replaceChildren(icon(dark ? 'sun' : 'moon'));
    btn.title = dark ? '라이트모드로 전환' : '다크모드로 전환';
    $$('#theme-seg button').forEach((b) => b.classList.toggle('active', b.dataset.themeVal === theme));
  }
  async function setTheme(theme) {
    state.settings.theme = theme;
    applyTheme(theme);
    if (state.inApp) {
      try { await state.store.saveSettings({ theme }); } catch (e) { toast(errMsg(e), 'error'); }
    }
  }
  darkMQ.addEventListener && darkMQ.addEventListener('change', () => {
    if ((state.settings.theme || 'system') === 'system') applyTheme('system');
  });

  /* ---------------------------------------------------------------
     부팅
  --------------------------------------------------------------- */
  function getConfig() {
    const c = window.MW_CONFIG || {};
    if (c.SUPABASE_URL && c.SUPABASE_ANON_KEY) return { url: c.SUPABASE_URL, key: c.SUPABASE_ANON_KEY };
    try {
      const saved = JSON.parse(localStorage.getItem('mw-config'));
      if (saved && saved.url && saved.key) return saved;
    } catch (e) {}
    return null;
  }

  async function boot() {
    try { applyTheme(localStorage.getItem('mw-theme') || 'system'); } catch (e) { applyTheme('system'); }
    refreshStaticIcons();
    bindStaticEvents();

    const params = new URLSearchParams(location.search);
    if (params.has('demo')) {
      state.store = new window.MWStore.DemoStore();
      $('#demo-badge').hidden = false;
    } else {
      const cfg = getConfig();
      if (!cfg) { show('#setup-screen'); return; }
      if (!window.supabase || !window.supabase.createClient) {
        show('#login-screen');
        showError('#login-error', '라이브러리를 불러오지 못했습니다. 네트워크(또는 회사 방화벽)를 확인하세요.');
        return;
      }
      try {
        state.store = new window.MWStore.SupabaseStore(cfg.url, cfg.key);
      } catch (e) {
        show('#setup-screen');
        showError('#setup-error', '연결 정보가 올바르지 않습니다: ' + errMsg(e));
        return;
      }
    }

    // 비밀번호 재설정 메일의 링크로 들어온 경우
    const isRecovery = /type=recovery/.test(location.hash);

    state.store.onAuthChange((event, user) => {
      if (event === 'PASSWORD_RECOVERY') { show('#reset-screen'); return; }
      if (event === 'SIGNED_OUT') { if (state.inApp) leaveApp(); return; }
      if (event === 'SIGNED_IN' && !state.inApp && !isRecovery && $('#reset-screen').hidden) {
        state.user = user;
        enterApp();
      }
    });

    const user = await state.store.getUser();
    if (isRecovery) { show('#reset-screen'); return; }
    if (user) { state.user = user; await enterApp(); } else { show('#login-screen'); }
  }

  /* ---------------------------------------------------------------
     로그인 이후
  --------------------------------------------------------------- */
  let entering = false;
  async function enterApp() {
    if (entering || state.inApp) return;
    entering = true;
    try {
      state.inApp = true;
      $('#profile-email').textContent = state.user.email || '';
      $('#settings-email').textContent = state.user.email || '';
      $('#avatar-initial').textContent = (state.user.email || '?').charAt(0).toUpperCase();
      show('#app');
      $('#boot').hidden = false;
      await reload();
      await seedIfNeeded();
      applyTheme(state.settings.theme || 'system');
      $('#sort-select').value = state.settings.sort_mode || 'custom';
      render();
      state.store.subscribe(scheduleReload);
    } catch (e) {
      toast(errMsg(e), 'error');
      if (/JWT|session|401/i.test(String(e && e.message))) { try { await state.store.signOut(); } catch (_) {} }
    } finally {
      $('#boot').hidden = true;
      entering = false;
    }
  }

  function leaveApp() {
    state.inApp = false;
    state.user = null;
    state.apps = [];
    state.categories = [];
    $('#app-grid').replaceChildren();
    closeAllModals();
    show('#login-screen');
  }

  async function reload() {
    const data = await state.store.loadAll();
    state.categories = data.categories || [];
    state.apps = data.apps || [];
    state.settings = Object.assign({ theme: 'system', sort_mode: 'custom', seeded: false }, data.settings || {});
  }

  let reloadTimer = null;
  function scheduleReload() {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(async () => {
      if (!state.inApp || state.dragging || state.busy) { scheduleReload(); return; }
      try { await reload(); render(); if (!$('#settings-modal').hidden) renderCategoryList(); } catch (e) { /* 다음 기회에 */ }
    }, 400);
  }

  async function seedIfNeeded() {
    if (state.settings.seeded) return;
    if (state.apps.length === 0) {
      // 기본 카테고리
      const byName = new Map(state.categories.map((c) => [c.name, c]));
      for (let i = 0; i < DEFAULT_CATEGORIES.length; i++) {
        const name = DEFAULT_CATEGORIES[i];
        if (!byName.has(name)) byName.set(name, await state.store.createCategory({ name, sort_order: i }));
      }
      // 테스트용 카드 3개 (URL은 비워 둠)
      await state.store.createApps(SAMPLE_APPS.map((s, i) => ({
        name: s.name, url: null, description: s.description, category_id: byName.get(s.cat).id,
        icon: s.icon, color: s.color, status: s.status, favorite: s.favorite, sort_order: i,
      })));
    }
    await state.store.saveSettings({ seeded: true, theme: state.settings.theme || 'system', sort_mode: state.settings.sort_mode || 'custom' });
    await reload();
  }

  /* ---------------------------------------------------------------
     목록 계산
  --------------------------------------------------------------- */
  function catName(id) {
    const c = state.categories.find((x) => x.id === id);
    return c ? c.name : '미분류';
  }
  function visibleApps() {
    const q = state.filter.q.trim().toLowerCase();
    let list = state.apps.filter((a) => {
      if (state.filter.fav && !a.favorite) return false;
      if (state.filter.cat === 'none') { if (a.category_id && state.categories.some((c) => c.id === a.category_id)) return false; }
      else if (state.filter.cat !== 'all' && a.category_id !== state.filter.cat) return false;
      if (q && !(a.name.toLowerCase().includes(q) || (a.description || '').toLowerCase().includes(q))) return false;
      return true;
    });
    const mode = state.settings.sort_mode || 'custom';
    const cmp = {
      custom: (a, b) => a.sort_order - b.sort_order,
      recent: (a, b) => (b.last_opened_at || '').localeCompare(a.last_opened_at || '') || a.sort_order - b.sort_order,
      name: (a, b) => a.name.localeCompare(b.name, 'ko'),
      created: (a, b) => (b.created_at || '').localeCompare(a.created_at || ''),
    }[mode] || ((a, b) => a.sort_order - b.sort_order);
    // 즐겨찾기 우선
    list.sort((a, b) => (b.favorite - a.favorite) || cmp(a, b));
    return list;
  }

  /* ---------------------------------------------------------------
     렌더링
  --------------------------------------------------------------- */
  function render() {
    renderStats();
    renderChips();
    renderGrid();
  }

  function renderStats() {
    $('#stat-total').textContent = state.apps.length;
    $('#stat-fav').textContent = state.apps.filter((a) => a.favorite).length;
    $('#stat-dev').textContent = state.apps.filter((a) => a.status === 'dev').length;
  }

  function renderChips() {
    const wrap = $('#category-chips');
    const items = [{ id: 'all', name: '전체', count: state.apps.length }]
      .concat(state.categories.map((c) => ({ id: c.id, name: c.name, count: state.apps.filter((a) => a.category_id === c.id).length })));
    const orphan = state.apps.filter((a) => !a.category_id || !state.categories.some((c) => c.id === a.category_id)).length;
    if (orphan) items.push({ id: 'none', name: '미분류', count: orphan });
    if (!items.some((i) => i.id === state.filter.cat)) state.filter.cat = 'all';
    wrap.replaceChildren(...items.map((it) => h('button', {
      class: 'chip' + (state.filter.cat === it.id ? ' active' : ''), role: 'tab',
      'aria-selected': String(state.filter.cat === it.id),
      onclick: () => { state.filter.cat = it.id; renderChips(); renderGrid(); },
    }, it.name, h('span', { class: 'count', text: String(it.count) }))));
  }

  function renderGrid() {
    const grid = $('#app-grid');
    const list = visibleApps();
    const customSort = (state.settings.sort_mode || 'custom') === 'custom';
    const cards = list.map((a) => appCard(a, customSort));
    const addCard = h('button', { class: 'card-add', 'data-add': '', onclick: () => openAppModal(null) },
      h('span', { class: 'plus' }, icon('plus')), '새로운 웹앱 등록');
    grid.replaceChildren(...cards, addCard);
    $('#empty-msg').hidden = list.length > 0 || state.apps.length === 0;
    $('#drag-hint').hidden = !customSort || list.length < 2;
    setupGridSortable(customSort);
  }

  /** 카드의 링크 목록: links 가 2개 이상이면 그대로, 아니면 기존 url 하나 */
  function cardLinks(a) {
    const links = Array.isArray(a.links) ? a.links.filter((l) => l && l.url) : [];
    if (links.length >= 2) return links;
    return a.url ? [{ label: '열기', url: a.url }] : [];
  }

  /** 워크스페이스 안 주소(같은 사이트, 같은 폴더 아래)인지 — 예: search/ */
  function isInApp(url) {
    try {
      const u = new URL(url, location.href);
      const base = new URL('./', location.href);
      return u.origin === base.origin && u.pathname.startsWith(base.pathname);
    } catch (e) { return false; }
  }

  /** 워크스페이스 안 주소는 같은 화면에서 열기(홈 화면 앱에서 사파리로 튀어나가지 않게). 실행 기록은 잠깐 기다렸다 이동 */
  function openInApp(e, a, url) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) { recordOpen(a); return; }   // 새 탭으로 열기 등은 그대로
    e.preventDefault();
    Promise.race([recordOpen(a), new Promise((r) => setTimeout(r, 800))]).then(() => location.assign(url));
  }

  function appCard(a, draggable) {
    const links = cardLinks(a);
    const linkBtn = (l, text) => isInApp(l.url)
      ? h('a', { class: 'btn btn-primary open-btn', href: l.url, title: l.url, onclick: (e) => openInApp(e, a, l.url) }, h('span', { text }), icon('arrow-right'))
      : h('a', { class: 'btn btn-primary open-btn', href: l.url, target: '_blank', rel: 'noopener noreferrer',
        title: l.url, onclick: () => recordOpen(a) }, h('span', { text }), icon('external-link'));
    let openBtn;
    if (links.length >= 2) openBtn = h('div', { class: 'link-btns' }, links.map((l) => linkBtn(l, l.label)));
    else if (links.length === 1) openBtn = linkBtn(links[0], '열기');
    else openBtn = h('button', { class: 'btn open-btn disabled', title: 'URL을 등록하세요', onclick: () => openAppModal(a) }, 'URL 미등록');

    return h('article', { class: 'card' + (a.status === 'archived' ? ' archived' : ''), 'data-id': a.id },
      h('div', { class: 'card-top' },
        h('div', { class: 'app-icon', style: 'background:' + (isHexColor(a.color) ? a.color : '#4056D6') }, icon(a.icon || 'app-window')),
        h('div', { class: 'card-actions' },
          h('button', { class: 'icon-btn star-btn' + (a.favorite ? ' on' : ''), title: a.favorite ? '즐겨찾기 해제' : '즐겨찾기',
            'aria-label': a.favorite ? '즐겨찾기 해제' : '즐겨찾기', 'aria-pressed': String(!!a.favorite),
            onclick: () => toggleFavorite(a) }, icon('star')),
          draggable ? h('button', { class: 'icon-btn drag-handle', title: '끌어서 순서 변경', 'aria-label': '순서 변경' }, icon('grip-vertical')) : null,
          h('button', { class: 'icon-btn', title: '더보기', 'aria-label': '더보기', 'aria-haspopup': 'menu',
            onclick: (e) => openCardMenu(e.currentTarget, a) }, icon('ellipsis-vertical')))),
      h('div', null,
        h('h3', { class: 'card-title', text: a.name }),
        h('p', { class: 'card-desc', text: a.description || '' })),
      h('div', { class: 'card-meta' },
        h('span', { class: 'badge' }, icon('tag'), catName(a.category_id)),
        h('span', { class: 'badge ' + a.status }, h('span', { class: 'dot' }), STATUS[a.status] || a.status)),
      h('div', { class: 'card-foot' },
        h('span', { class: 'last-open', text: timeAgo(a.last_opened_at) }),
        openBtn));
  }

  function setupGridSortable(enabled) {
    if (gridSortable) { gridSortable.destroy(); gridSortable = null; }
    if (!enabled || !window.Sortable) return;
    gridSortable = window.Sortable.create($('#app-grid'), {
      animation: 160,
      handle: '.drag-handle',
      draggable: '.card',
      filter: '.card-add',
      onStart: () => { state.dragging = true; },
      onMove: (evt) => !evt.related.classList.contains('card-add'),
      onEnd: async (evt) => {
        state.dragging = false;
        if (evt.oldIndex === evt.newIndex) return;
        const visibleIds = $$('#app-grid .card').map((el) => el.dataset.id);
        await saveNewOrder(visibleIds);
      },
    });
  }

  /** 보이는 카드들의 새 순서를, 전체 목록에서 그 카드들이 차지하던 자리에 채워 넣음 */
  async function saveNewOrder(visibleIds) {
    const full = state.apps.slice().sort((a, b) => a.sort_order - b.sort_order);
    const visibleSet = new Set(visibleIds);
    const queue = visibleIds.slice();
    const byId = new Map(state.apps.map((a) => [a.id, a]));
    const reordered = full.map((a) => (visibleSet.has(a.id) ? byId.get(queue.shift()) : a)).filter(Boolean);
    const changes = [];
    reordered.forEach((a, i) => { if (a.sort_order !== i) { changes.push({ id: a.id, sort_order: i }); a.sort_order = i; } });
    renderGrid();
    if (!changes.length) return;
    try { await withBusy(() => state.store.reorder('apps', changes)); }
    catch (e) { toast('순서 저장 실패: ' + errMsg(e), 'error'); await reload(); render(); }
  }

  /* ---------------------------------------------------------------
     카드 더보기 메뉴
  --------------------------------------------------------------- */
  let cardMenuEl = null;
  function closeCardMenu() { if (cardMenuEl) { cardMenuEl.remove(); cardMenuEl = null; } }
  function openCardMenu(btn, app) {
    const already = cardMenuEl && cardMenuEl.dataset.id === app.id;
    closeCardMenu();
    if (already) return;
    const r = btn.getBoundingClientRect();
    cardMenuEl = h('div', { class: 'dropdown', role: 'menu', dataset: { id: app.id }, style: 'position:fixed;min-width:150px' },
      h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); openAppModal(app); } }, icon('pencil'), '수정'),
      cardLinks(app).map((l, _, all) => h('button', { role: 'menuitem', onclick: () => { closeCardMenu(); copyUrl(l.url); } },
        icon('link'), all.length > 1 ? `${l.label} URL 복사` : 'URL 복사')),
      h('button', { role: 'menuitem', class: 'danger', onclick: () => { closeCardMenu(); deleteApp(app); } }, icon('trash-2'), '삭제'));
    document.body.append(cardMenuEl);
    const mw = cardMenuEl.offsetWidth, mh = cardMenuEl.offsetHeight;
    let left = Math.min(r.right - mw, window.innerWidth - mw - 8);
    let top = r.bottom + 6;
    if (top + mh > window.innerHeight - 8) top = r.top - mh - 6;
    cardMenuEl.style.left = Math.max(8, left) + 'px';
    cardMenuEl.style.top = Math.max(8, top) + 'px';
    cardMenuEl.querySelector('button').focus();
  }
  async function copyUrl(url) {
    try { await navigator.clipboard.writeText(url); toast('URL을 복사했습니다.'); } catch (e) { toast('복사할 수 없습니다.', 'error'); }
  }

  /* ---------------------------------------------------------------
     웹앱 동작
  --------------------------------------------------------------- */
  async function recordOpen(a) {
    const patch = { last_opened_at: new Date().toISOString(), open_count: (a.open_count || 0) + 1 };
    Object.assign(a, patch);
    try { await withBusy(() => state.store.updateApp(a.id, patch)); } catch (e) { /* 실행 기록 실패는 조용히 무시 */ }
    if (state.settings.sort_mode === 'recent') renderGrid();
    else { const el = $(`.card[data-id="${CSS.escape(a.id)}"] .last-open`); if (el) el.textContent = timeAgo(a.last_opened_at); }
  }

  async function toggleFavorite(a) {
    const favorite = !a.favorite;
    a.favorite = favorite;
    render();
    try { await withBusy(() => state.store.updateApp(a.id, { favorite })); }
    catch (e) { a.favorite = !favorite; render(); toast(errMsg(e), 'error'); }
  }

  async function deleteApp(a) {
    const ok = await confirmDialog('웹앱 삭제', `'${a.name}'을(를) 삭제할까요? 삭제하면 되돌릴 수 없습니다.`, '삭제');
    if (!ok) return;
    try {
      await withBusy(() => state.store.deleteApp(a.id));
      state.apps = state.apps.filter((x) => x.id !== a.id);
      render();
      toast('삭제했습니다.');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  /* ---------------------------------------------------------------
     모달 공통
  --------------------------------------------------------------- */
  let lastFocus = null;
  function openModal(sel) {
    lastFocus = document.activeElement;
    const openCount = $$('.modal').filter((m) => !m.hidden).length;
    $(sel).style.zIndex = String(50 + openCount * 2); // 겹쳐 열린 모달이 항상 위에
    $(sel).hidden = false;
    document.body.classList.add('modal-open');
  }
  function closeModal(sel) {
    const m = $(sel);
    if (m.hidden) return;
    m.hidden = true;
    if (m._onClose) { const f = m._onClose; m._onClose = null; f(); }
    if (!$$('.modal').some((x) => !x.hidden)) document.body.classList.remove('modal-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function closeAllModals() { $$('.modal').forEach((m) => closeModal('#' + m.id)); closeCardMenu(); $('#profile-menu').hidden = true; }

  function confirmDialog(title, msg, okLabel) {
    return new Promise((resolve) => {
      $('#confirm-title').textContent = title;
      $('#confirm-msg').textContent = msg;
      $('#confirm-ok').textContent = okLabel || '확인';
      const modal = $('#confirm-modal');
      let result = false;
      modal._onClose = () => resolve(result);
      $('#confirm-ok').onclick = () => { result = true; closeModal('#confirm-modal'); };
      openModal('#confirm-modal');
      $('#confirm-cancel').focus();
    });
  }

  /* ---------------------------------------------------------------
     웹앱 등록/수정 모달
  --------------------------------------------------------------- */
  let editing = null;
  const formState = { icon: 'app-window', color: COLORS[0] };

  function buildPickers() {
    $('#icon-picker').replaceChildren(...ICONS.map((name) => h('button', {
      type: 'button', class: 'icon-opt', role: 'option', title: name, 'aria-label': name, dataset: { icon: name },
      onclick: () => { formState.icon = name; syncPickers(); },
    }, icon(name))));
    const custom = $('#color-picker .custom');
    COLORS.forEach((c) => custom.before(h('button', {
      type: 'button', class: 'swatch', style: 'background:' + c, title: c, 'aria-label': '색상 ' + c, dataset: { color: c },
      onclick: () => { formState.color = c; syncPickers(); },
    })));
    $('#custom-color').addEventListener('input', (e) => { formState.color = e.target.value.toUpperCase(); syncPickers(); });
  }
  function syncPickers() {
    $$('#icon-picker .icon-opt').forEach((b) => { const on = b.dataset.icon === formState.icon; b.classList.toggle('selected', on); b.setAttribute('aria-selected', String(on)); });
    let matched = false;
    $$('#color-picker .swatch[data-color]').forEach((b) => { const on = b.dataset.color.toLowerCase() === formState.color.toLowerCase(); matched = matched || on; b.classList.toggle('selected', on); });
    const custom = $('#color-picker .custom');
    custom.classList.toggle('selected', !matched);
    custom.style.background = matched ? '' : formState.color;
    const prev = $('#form-icon-preview');
    prev.style.background = formState.color;
    prev.replaceChildren(icon(formState.icon));
  }

  function fillCategorySelect(selectedId) {
    const sel = $('#form-category');
    sel.replaceChildren(h('option', { value: '' }, '미분류'), ...state.categories.map((c) => h('option', { value: c.id }, c.name)));
    sel.value = selectedId && state.categories.some((c) => c.id === selectedId) ? selectedId : '';
  }

  function openAppModal(app) {
    editing = app;
    const f = $('#app-form');
    f.reset();
    clearFormErrors();
    $('#app-modal-title').textContent = app ? '웹앱 수정' : '웹앱 등록';
    let defaultCat = state.filter.cat !== 'all' && state.filter.cat !== 'none' ? state.filter.cat : (state.categories[0] && state.categories[0].id);
    fillCategorySelect(app ? app.category_id : defaultCat);
    f.name.value = app ? app.name : '';
    const initial = app ? cardLinks(app) : [];
    renderLinkRows(initial.length ? initial.map((l) => ({ label: initial.length > 1 ? l.label : '', url: l.url })) : [{ label: '', url: '' }]);
    f.description.value = app ? app.description || '' : '';
    f.status.value = app ? app.status : 'dev';
    f.favorite.checked = app ? !!app.favorite : false;
    formState.icon = app && ICONS.includes(app.icon) ? app.icon : (app ? app.icon || 'app-window' : 'app-window');
    formState.color = app && isHexColor(app.color) ? app.color : COLORS[0];
    $('#custom-color').value = formState.color;
    syncPickers();
    openModal('#app-modal');
    setTimeout(() => (app && !initial.length ? $('#link-list .link-url') : f.name).focus(), 30);
  }

  /* 링크 편집 행 (이름 + 주소 + 삭제) */
  const MAX_LINKS = 10;
  function linkRow(l) {
    const row = h('div', { class: 'link-row' },
      h('input', { class: 'link-label', maxlength: '20', placeholder: '이름', value: l.label || '', 'aria-label': '링크 이름' }),
      h('input', { class: 'link-url', type: 'url', inputmode: 'url', placeholder: 'https://', value: l.url || '', 'aria-label': '링크 주소' }),
      h('button', { type: 'button', class: 'icon-btn danger', title: '링크 삭제', 'aria-label': '링크 삭제',
        onclick: () => dropLinkRow(row) }, icon('trash-2')));
    row.querySelector('.link-url').addEventListener('blur', (e) => {
      if (!e.target.value.trim()) return;
      const u = normalizeUrl(e.target.value);
      if (u.ok) { e.target.value = u.url; e.target.classList.remove('invalid'); }
      else e.target.classList.add('invalid');
    });
    return row;
  }
  function dropLinkRow(row) {
    row.parentNode.removeChild(row);
    if (!$$('#link-list .link-row').length) $('#link-list').append(linkRow({}));
    syncLinkUi();
  }
  function renderLinkRows(list) { $('#link-list').replaceChildren(...list.map(linkRow)); syncLinkUi(); }
  function syncLinkUi() {
    const rows = $$('#link-list .link-row');
    const multi = rows.length > 1;
    rows.forEach((r, i) => { r.querySelector('.link-label').placeholder = multi ? `이름 (예: 링크${i + 1})` : '이름 (선택)'; });
    $('#link-add-btn').hidden = rows.length >= MAX_LINKS;
  }
  /** 편집 화면의 링크를 검사해서 { ok, links:[{label,url}] } 반환 */
  function readLinkRows() {
    $$('#link-list .invalid').forEach((el) => el.classList.remove('invalid'));
    const rows = $$('#link-list .link-row').filter((r) => r.querySelector('.link-url').value.trim() || r.querySelector('.link-label').value.trim());
    if (!rows.length) return { ok: false, msg: '링크(URL)를 1개 이상 입력하세요.', el: $('#link-list .link-url') };
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      const urlEl = rows[i].querySelector('.link-url'), labelEl = rows[i].querySelector('.link-label');
      const u = normalizeUrl(urlEl.value);
      if (!u.ok) { urlEl.classList.add('invalid'); return { ok: false, msg: u.msg, el: urlEl }; }
      urlEl.value = u.url;
      const label = labelEl.value.trim().slice(0, 20);
      if (!label && rows.length > 1) { labelEl.classList.add('invalid'); return { ok: false, msg: '링크가 2개 이상이면 각 링크의 이름을 입력하세요.', el: labelEl }; }
      out.push({ label: label || '열기', url: u.url });
    }
    return { ok: true, links: out };
  }

  function clearFormErrors() {
    $$('#app-form .invalid').forEach((el) => el.classList.remove('invalid'));
    $$('#app-form .field-error').forEach((el) => { el.hidden = true; });
    $('#app-form-error').hidden = true;
  }
  function fieldError(name, msg) {
    const f = $('#app-form');
    f[name].classList.add('invalid');
    const el = $(`#app-form [data-error-for="${name}"]`);
    if (el) { el.textContent = msg; el.hidden = false; }
    else showError('#app-form-error', msg);
  }
  function showFieldError(name, msg) {
    const el = $(`#app-form [data-error-for="${name}"]`);
    if (el) { el.textContent = msg; el.hidden = false; } else showError('#app-form-error', msg);
  }
  function showError(sel, msg) { const el = $(sel); el.textContent = msg; el.hidden = !msg; }

  async function submitAppForm(e) {
    e.preventDefault();
    clearFormErrors();
    const f = e.target;
    const name = f.name.value.trim();
    if (!name) { fieldError('name', '웹앱 이름을 입력하세요.'); f.name.focus(); return; }
    const lk = readLinkRows();
    if (!lk.ok) { showFieldError('links', lk.msg); if (lk.el) lk.el.focus(); return; }
    const firstUrl = lk.links[0].url;
    const dup = state.apps.find((a) => a.url === firstUrl && (!editing || a.id !== editing.id));
    const row = {
      name,
      url: firstUrl,
      // 링크 1개면 기존 방식(url 하나)과 똑같이 저장, 2개 이상일 때만 links 사용
      links: lk.links.length >= 2 ? lk.links : [],
      description: f.description.value.trim().slice(0, 300),
      category_id: f.category_id.value || null,
      icon: formState.icon,
      color: isHexColor(formState.color) ? formState.color : COLORS[0],
      status: f.status.value,
      favorite: f.favorite.checked,
    };
    const btn = $('#app-save-btn');
    btn.disabled = true;
    try {
      await withBusy(async () => {
        if (editing) {
          const updated = await state.store.updateApp(editing.id, row);
          Object.assign(editing, updated || row);
        } else {
          const minOrder = state.apps.reduce((m, a) => Math.max(m, a.sort_order), -1) + 1;
          const created = await state.store.createApp(Object.assign({ sort_order: minOrder }, row));
          state.apps.push(created);
        }
      });
      closeModal('#app-modal');
      render();
      toast(editing ? '수정했습니다.' : '등록했습니다.' + (dup ? ' (같은 URL이 이미 등록되어 있어요)' : ''));
    } catch (err) {
      showError('#app-form-error', '저장하지 못했습니다: ' + errMsg(err));
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------------------------------------------------------------
     환경설정 — 카테고리
  --------------------------------------------------------------- */
  function openSettings() {
    $('#profile-menu').hidden = true;
    applyTheme(state.settings.theme || 'system');
    renderCategoryList();
    openModal('#settings-modal');
  }

  function renderCategoryList() {
    const ul = $('#cat-list');
    const items = state.categories.map((c) => {
      const count = state.apps.filter((a) => a.category_id === c.id).length;
      const li = h('li', { class: 'cat-item', dataset: { id: c.id } },
        h('span', { class: 'cat-grip', title: '끌어서 순서 변경' }, icon('grip-vertical')),
        h('span', { class: 'cat-name ellipsis', text: c.name }),
        h('span', { class: 'count', text: count + '개' }),
        h('button', { class: 'icon-btn', title: '이름 변경', 'aria-label': c.name + ' 이름 변경', onclick: () => startRename(li, c) }, icon('pencil')),
        h('button', { class: 'icon-btn danger', title: '삭제', 'aria-label': c.name + ' 삭제', onclick: () => deleteCategory(c, count) }, icon('trash-2')));
      return li;
    });
    ul.replaceChildren(...items);
    if (!items.length) ul.append(h('li', { class: 'muted small', text: '카테고리가 없습니다.' }));
    if (catSortable) catSortable.destroy();
    catSortable = window.Sortable ? window.Sortable.create(ul, {
      handle: '.cat-grip', animation: 150, draggable: '.cat-item',
      onEnd: async () => {
        const ids = $$('#cat-list .cat-item').map((el) => el.dataset.id);
        const changes = [];
        ids.forEach((id, i) => { const c = state.categories.find((x) => x.id === id); if (c.sort_order !== i) { c.sort_order = i; changes.push({ id, sort_order: i }); } });
        state.categories.sort((a, b) => a.sort_order - b.sort_order);
        renderChips();
        if (changes.length) {
          try { await withBusy(() => state.store.reorder('categories', changes)); } catch (e) { toast(errMsg(e), 'error'); }
        }
      },
    }) : null;
  }

  function startRename(li, c) {
    const input = h('input', { value: c.name, maxlength: '30', 'aria-label': '새 이름' });
    const nameEl = li.querySelector('.cat-name');
    nameEl.replaceWith(input);
    input.focus(); input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      const v = input.value.trim();
      if (save && v && v !== c.name) {
        if (state.categories.some((x) => x.name === v && x.id !== c.id)) { toast('이미 같은 이름이 있습니다.', 'error'); renderCategoryList(); return; }
        try { await withBusy(() => state.store.updateCategory(c.id, { name: v })); c.name = v; toast('이름을 변경했습니다.'); render(); }
        catch (e) { toast(errMsg(e), 'error'); }
      }
      renderCategoryList();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } if (e.key === 'Escape') { e.stopPropagation(); finish(false); } });
    input.addEventListener('blur', () => finish(true));
  }

  async function deleteCategory(c, count) {
    const msg = count ? `'${c.name}' 카테고리를 삭제할까요? 포함된 웹앱 ${count}개는 '미분류'로 옮겨집니다.` : `'${c.name}' 카테고리를 삭제할까요?`;
    if (!(await confirmDialog('카테고리 삭제', msg, '삭제'))) return;
    try {
      await withBusy(() => state.store.deleteCategory(c.id));
      state.categories = state.categories.filter((x) => x.id !== c.id);
      state.apps.forEach((a) => { if (a.category_id === c.id) a.category_id = null; });
      if (state.filter.cat === c.id) state.filter.cat = 'all';
      renderCategoryList(); render();
      toast('삭제했습니다.');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  async function addCategory(e) {
    e.preventDefault();
    const input = e.target.name;
    const name = input.value.trim();
    if (!name) return;
    if (state.categories.some((c) => c.name === name)) { toast('이미 같은 이름이 있습니다.', 'error'); return; }
    try {
      const sort_order = state.categories.reduce((m, c) => Math.max(m, c.sort_order), -1) + 1;
      const created = await withBusy(() => state.store.createCategory({ name, sort_order }));
      state.categories.push(created);
      input.value = '';
      renderCategoryList(); render();
    } catch (err) { toast(errMsg(err), 'error'); }
  }

  /* ---------------------------------------------------------------
     JSON 내보내기 / 가져오기
  --------------------------------------------------------------- */
  function exportJson() {
    const data = {
      app: 'MY WORKSPACE',
      version: 1,
      exported_at: new Date().toISOString(),
      categories: state.categories.map((c) => ({ name: c.name, sort_order: c.sort_order })),
      apps: state.apps.slice().sort((a, b) => a.sort_order - b.sort_order).map((a) => ({
        name: a.name, url: a.url, links: Array.isArray(a.links) ? a.links : [], description: a.description, category: a.category_id ? catName(a.category_id) : null,
        icon: a.icon, color: a.color, status: a.status, favorite: a.favorite, sort_order: a.sort_order,
        open_count: a.open_count, last_opened_at: a.last_opened_at, created_at: a.created_at,
      })),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = h('a', { href: URL.createObjectURL(blob), download: `my-workspace-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    toast('JSON 파일로 내보냈습니다.');
  }

  /** 가져온 데이터 검증·정리 */
  function sanitizeImport(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.apps)) throw new Error('MY WORKSPACE 백업 파일 형식이 아닙니다.');
    const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const cats = (Array.isArray(raw.categories) ? raw.categories : [])
      .map((c) => str(typeof c === 'string' ? c : c && c.name, 30)).filter(Boolean);
    let skipped = 0;
    const apps = raw.apps.slice(0, 500).map((a) => {
      if (!a || typeof a !== 'object') { skipped++; return null; }
      const name = str(a.name, 60);
      if (!name) { skipped++; return null; }
      let url = null;
      if (a.url) { const u = normalizeUrl(a.url); if (u.ok) url = u.url; }
      const category = str(a.category, 30) || null;
      if (category && !cats.includes(category)) cats.push(category);
      let links = (Array.isArray(a.links) ? a.links : []).slice(0, 10).map((l) => {
        if (!l || typeof l !== 'object') return null;
        const u = normalizeUrl(l.url); const label = str(l.label, 20);
        return u.ok && label ? { label, url: u.url } : null;
      }).filter(Boolean);
      if (links.length < 2) links = [];
      if (!url && links.length) url = links[0].url;
      return {
        name, url, category, links,
        description: str(a.description, 300),
        icon: typeof a.icon === 'string' && /^[a-z0-9-]{1,40}$/.test(a.icon) ? a.icon : 'app-window',
        color: isHexColor(a.color) ? a.color : COLORS[0],
        status: STATUS[a.status] ? a.status : 'dev',
        favorite: a.favorite === true,
        open_count: Number.isInteger(a.open_count) && a.open_count >= 0 ? a.open_count : 0,
        last_opened_at: a.last_opened_at && !isNaN(Date.parse(a.last_opened_at)) ? new Date(a.last_opened_at).toISOString() : null,
      };
    }).filter(Boolean);
    return { categories: Array.from(new Set(cats)), apps, skipped };
  }

  let pendingImport = null;
  async function onImportFile(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast('파일이 너무 큽니다 (최대 2MB).', 'error'); return; }
    try {
      pendingImport = sanitizeImport(JSON.parse(await file.text()));
    } catch (err) {
      toast('가져오기 실패: ' + (err instanceof SyntaxError ? 'JSON 형식이 올바르지 않습니다.' : errMsg(err)), 'error');
      return;
    }
    $('#import-summary').textContent = `웹앱 ${pendingImport.apps.length}개, 카테고리 ${pendingImport.categories.length}개를 찾았습니다.` +
      (pendingImport.skipped ? ` (형식이 잘못된 ${pendingImport.skipped}개는 제외)` : '');
    $('#import-modal').querySelector('input[value="merge"]').checked = true;
    openModal('#import-modal');
  }

  async function runImport() {
    const data = pendingImport;
    if (!data) return;
    const mode = $('#import-modal input[name="import-mode"]:checked').value;
    if (mode === 'replace') {
      const ok = await confirmDialog('데이터 교체', '기존 웹앱과 카테고리가 모두 삭제되고 파일 내용으로 바뀝니다. 계속할까요?', '교체');
      if (!ok) return;
    }
    const btn = $('#import-ok');
    btn.disabled = true;
    try {
      await withBusy(async () => {
        if (mode === 'replace') { await state.store.deleteAllData(); state.categories = []; state.apps = []; }
        const byName = new Map(state.categories.map((c) => [c.name, c.id]));
        let order = state.categories.reduce((m, c) => Math.max(m, c.sort_order), -1) + 1;
        for (const name of data.categories) {
          if (!byName.has(name)) { const c = await state.store.createCategory({ name, sort_order: order++ }); byName.set(name, c.id); }
        }
        let appOrder = state.apps.reduce((m, a) => Math.max(m, a.sort_order), -1) + 1;
        await state.store.createApps(data.apps.map((a) => {
          const row = Object.assign({}, a, { category_id: a.category ? byName.get(a.category) || null : null, sort_order: appOrder++ });
          delete row.category;
          return row;
        }));
      });
      pendingImport = null;
      closeModal('#import-modal');
      await reload(); render(); renderCategoryList();
      toast('가져오기를 완료했습니다.');
    } catch (err) {
      toast('가져오기 실패: ' + errMsg(err), 'error');
      await reload(); render(); renderCategoryList();
    } finally { btn.disabled = false; }
  }

  /* ---------------------------------------------------------------
     이벤트 연결
  --------------------------------------------------------------- */
  function bindStaticEvents() {
    buildPickers();

    // 최초 연결 설정
    $('#setup-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const url = e.target.url.value.trim().replace(/\/+$/, '');
      const key = e.target.key.value.trim();
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.(co|in)$/i.test(url) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url)) {
        showError('#setup-error', 'Project URL 형식을 확인하세요. 예) https://abcd1234.supabase.co'); return;
      }
      if (/service_role|sb_secret_/i.test(key) || isServiceRoleJwt(key)) {
        showError('#setup-error', '⛔ service_role / secret 키입니다. Publishable(anon) 키를 입력하세요.'); return;
      }
      localStorage.setItem('mw-config', JSON.stringify({ url, key }));
      // 주소 끝에 매번 다른 꼬리표를 붙여 휴대폰·브라우저 캐시를 건너뛰고 최신 화면을 받음
      const params = new URLSearchParams(location.search);
      params.set('r', Date.now().toString(36));
      location.replace(location.pathname + '?' + params.toString() + location.hash);
    });

    // 로그인 — 아이디 저장 / 자동 로그인 체크박스 상태 복원
    try {
      const savedId = localStorage.getItem('mw-saved-id');
      if (savedId) { $('#login-form').email.value = savedId; $('#save-id').checked = true; }
      $('#keep-login').checked = localStorage.getItem('mw-keep-login') !== '0';
    } catch (e) {}
    $('#login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('#login-btn');
      showError('#login-error', '');
      btn.disabled = true; btn.textContent = '로그인 중…';
      const email = e.target.email.value.trim();
      try {
        // 로그인 전에 저장해야 세션이 올바른 곳(localStorage/sessionStorage)에 저장됨
        localStorage.setItem('mw-keep-login', $('#keep-login').checked ? '1' : '0');
        if ($('#save-id').checked) localStorage.setItem('mw-saved-id', email);
        else localStorage.removeItem('mw-saved-id');
      } catch (_) {}
      try {
        await state.store.signIn(email, e.target.password.value);
        e.target.password.value = '';
        const user = await state.store.getUser();
        if (user && !state.inApp) { state.user = user; await enterApp(); }
      } catch (err) {
        showError('#login-error', errMsg(err));
      } finally { btn.disabled = false; btn.textContent = '로그인'; }
    });
    $('#toggle-pw').addEventListener('click', (e) => {
      const input = $('#login-form').password;
      const showPw = input.type === 'password';
      input.type = showPw ? 'text' : 'password';
      e.currentTarget.replaceChildren(icon(showPw ? 'eye-off' : 'eye'));
    });
    $('#forgot-btn').addEventListener('click', async () => {
      const email = $('#login-form').email.value.trim();
      if (!email) { showError('#login-error', '이메일을 먼저 입력한 뒤 눌러 주세요.'); return; }
      try { await state.store.sendReset(email); toast('재설정 메일을 보냈습니다. 메일함을 확인하세요.'); }
      catch (err) { showError('#login-error', errMsg(err)); }
    });
    $('#reset-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await state.store.updatePassword(e.target.password.value);
        history.replaceState(null, '', location.pathname + location.search);
        toast('비밀번호를 변경했습니다.');
        const user = await state.store.getUser();
        if (user) { state.user = user; await enterApp(); } else show('#login-screen');
      } catch (err) { showError('#reset-error', errMsg(err)); }
    });

    // 상단
    $('#refresh-btn').addEventListener('click', (e) => {
      // 데이터와 화면(디자인 변경 포함)을 모두 최신으로
      e.currentTarget.classList.add('spinning');
      e.currentTarget.disabled = true;
      location.reload();
    });
    $('#theme-btn').addEventListener('click', () => {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      setTheme(dark ? 'light' : 'dark');
    });
    $('#settings-btn').addEventListener('click', openSettings);
    $('#profile-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      const m = $('#profile-menu');
      m.hidden = !m.hidden;
      e.currentTarget.setAttribute('aria-expanded', String(!m.hidden));
    });
    $('#profile-menu').addEventListener('click', (e) => {
      const act = e.target.closest('[data-action]');
      if (!act) return;
      $('#profile-menu').hidden = true;
      if (act.dataset.action === 'open-settings') openSettings();
      if (act.dataset.action === 'logout') logout();
    });

    // 툴바
    let searchTimer;
    $('#search-input').addEventListener('input', (e) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.filter.q = e.target.value; renderGrid(); }, 120);
    });
    $('#fav-filter').addEventListener('click', (e) => {
      state.filter.fav = !state.filter.fav;
      e.currentTarget.setAttribute('aria-pressed', String(state.filter.fav));
      renderGrid();
    });
    $('#sort-select').addEventListener('change', async (e) => {
      state.settings.sort_mode = e.target.value;
      renderGrid();
      try { await state.store.saveSettings({ sort_mode: e.target.value }); } catch (err) { /* 무시 */ }
    });
    $('#add-btn').addEventListener('click', () => openAppModal(null));

    // 모달
    $('#app-form').addEventListener('submit', submitAppForm);
    $('#link-list').addEventListener('input', (e) => {
      e.target.classList.remove('invalid');
      $('[data-error-for="links"]').hidden = true;
    });
    $('#link-add-btn').addEventListener('click', () => {
      if ($$('#link-list .link-row').length >= MAX_LINKS) return;
      const row = linkRow({}); $('#link-list').append(row); syncLinkUi(); row.querySelector('.link-label').focus();
    });
    $$('.modal').forEach((m) => m.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal('#' + m.id); }));
    $$('#theme-seg button').forEach((b) => b.addEventListener('click', () => setTheme(b.dataset.themeVal)));
    $('#cat-add-form').addEventListener('submit', addCategory);
    $('#export-btn').addEventListener('click', exportJson);
    $('#import-input').addEventListener('change', onImportFile);
    $('#import-ok').addEventListener('click', runImport);
    $('#logout-btn').addEventListener('click', logout);

    // 전역
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#profile-menu') && !e.target.closest('#profile-btn')) $('#profile-menu').hidden = true;
      if (cardMenuEl && !e.target.closest('.dropdown') && !e.target.closest('[aria-haspopup="menu"]')) closeCardMenu();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (cardMenuEl) { closeCardMenu(); return; }
      if (!$('#profile-menu').hidden) { $('#profile-menu').hidden = true; return; }
      const open = $$('.modal').filter((m) => !m.hidden).pop();
      if (open) closeModal('#' + open.id);
    });
    window.addEventListener('resize', closeCardMenu);
    window.addEventListener('scroll', closeCardMenu, { passive: true });
    // 다른 기기에서 바뀐 내용 반영 (탭으로 돌아올 때)
    document.addEventListener('visibilitychange', () => { if (!document.hidden && state.inApp) scheduleReload(); });
    window.addEventListener('focus', () => { if (state.inApp) scheduleReload(); });
  }

  function isServiceRoleJwt(key) {
    try {
      const parts = key.split('.');
      if (parts.length !== 3) return false;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
      return payload.role === 'service_role';
    } catch (e) { return false; }
  }

  async function logout() {
    const ok = await confirmDialog('로그아웃', '로그아웃할까요?', '로그아웃');
    if (!ok) return;
    try { await state.store.signOut(); } catch (e) { /* 세션이 이미 없으면 무시 */ }
    leaveApp();
  }

  // 테스트용 노출 (개발자 도구에서 확인용, 민감정보 없음)
  window.__MW__ = { normalizeUrl, sanitizeImport };

  document.addEventListener('DOMContentLoaded', boot);
})();
