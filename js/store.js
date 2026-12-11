/* =====================================================================
   MY WORKSPACE — 데이터 저장소
   - SupabaseStore : 실제 운영 (로그인 + DB + 실시간 동기화)
   - DemoStore     : ?demo=1 로 열었을 때, 브라우저 localStorage 에만 저장 (체험용)
   두 저장소는 같은 메서드를 제공합니다.
   ===================================================================== */
(function () {
  'use strict';

  const APP_COLUMNS = 'id,name,url,description,category_id,icon,color,status,favorite,sort_order,open_count,last_opened_at,created_at,updated_at,links';

  function check(res) {
    if (res.error) throw res.error;
    return res.data;
  }

  /**
   * 로그인 정보 보관 장소
   * - 자동 로그인 켬: localStorage (브라우저·앱을 닫아도 유지)
   * - 자동 로그인 끔: sessionStorage (브라우저·앱을 닫으면 로그아웃)
   */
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

  /* ------------------------------------------------------------------ */
  class SupabaseStore {
    constructor(url, key) {
      this.client = window.supabase.createClient(url, key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: 'mw-auth', storage: authStorage },
      });
      this.isDemo = false;
      this.channel = null;
    }

    async getUser() {
      const { data } = await this.client.auth.getSession();
      return data.session ? data.session.user : null;
    }
    onAuthChange(cb) {
      this.client.auth.onAuthStateChange((event, session) => cb(event, session ? session.user : null));
    }
    async signIn(email, password) {
      check(await this.client.auth.signInWithPassword({ email, password }));
    }
    async signOut() {
      this.unsubscribe();
      await this.client.auth.signOut();
    }
    async sendReset(email) {
      const redirectTo = location.origin + location.pathname;
      check(await this.client.auth.resetPasswordForEmail(email, { redirectTo }));
    }
    async updatePassword(password) {
      check(await this.client.auth.updateUser({ password }));
    }

    async loadAll() {
      const [cats, apps, settings] = await Promise.all([
        this.client.from('categories').select('id,name,sort_order,created_at').order('sort_order').order('created_at'),
        this.client.from('apps').select(APP_COLUMNS).order('sort_order').order('created_at'),
        this.client.from('user_settings').select('theme,sort_mode,seeded').maybeSingle(),
      ]);
      return { categories: check(cats), apps: check(apps), settings: check(settings) };
    }

    async saveSettings(patch) {
      const user = await this.getUser();
      check(await this.client.from('user_settings').upsert({ user_id: user.id, ...patch }, { onConflict: 'user_id' }));
    }

    async createCategory(row) {
      return check(await this.client.from('categories').insert(row).select('id,name,sort_order,created_at').single());
    }
    async updateCategory(id, patch) {
      check(await this.client.from('categories').update(patch).eq('id', id));
    }
    async deleteCategory(id) {
      check(await this.client.from('categories').delete().eq('id', id));
    }

    async createApp(row) {
      return check(await this.client.from('apps').insert(row).select(APP_COLUMNS).single());
    }
    async createApps(rows) {
      if (!rows.length) return [];
      return check(await this.client.from('apps').insert(rows).select(APP_COLUMNS));
    }
    async updateApp(id, patch) {
      return check(await this.client.from('apps').update(patch).eq('id', id).select(APP_COLUMNS).single());
    }
    async deleteApp(id) {
      check(await this.client.from('apps').delete().eq('id', id));
    }
    async deleteAllData() {
      // RLS 때문에 본인 행만 삭제됨. 필터가 반드시 필요하므로 항상 참인 조건 사용.
      check(await this.client.from('apps').delete().not('id', 'is', null));
      check(await this.client.from('categories').delete().not('id', 'is', null));
    }
    async reorder(table, items) {
      const results = await Promise.all(
        items.map((it) => this.client.from(table).update({ sort_order: it.sort_order }).eq('id', it.id))
      );
      results.forEach(check);
    }

    subscribe(onChange) {
      this.unsubscribe();
      this.channel = this.client
        .channel('mw-sync')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'apps' }, onChange)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'categories' }, onChange)
        .subscribe();
    }
    unsubscribe() {
      if (this.channel) { this.client.removeChannel(this.channel); this.channel = null; }
    }
  }

  /* ------------------------------------------------------------------ */
  class DemoStore {
    constructor() {
      this.isDemo = true;
      this.key = 'mw-demo-data';
      this.authCb = null;
    }
    _read() {
      try { return JSON.parse(localStorage.getItem(this.key)) || this._empty(); } catch (e) { return this._empty(); }
    }
    _empty() { return { loggedIn: false, categories: [], apps: [], settings: null }; }
    _write(d) { localStorage.setItem(this.key, JSON.stringify(d)); }
    _uuid() { return (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)); }

    async getUser() { return this._read().loggedIn ? { id: 'demo', email: 'demo@example.com' } : null; }
    onAuthChange(cb) { this.authCb = cb; }
    async signIn(email, password) {
      if (!email || !password) throw new Error('이메일과 비밀번호를 입력하세요.');
      const d = this._read(); d.loggedIn = true; this._write(d);
      if (this.authCb) this.authCb('SIGNED_IN', { id: 'demo', email: 'demo@example.com' });
    }
    async signOut() {
      const d = this._read(); d.loggedIn = false; this._write(d);
      if (this.authCb) this.authCb('SIGNED_OUT', null);
    }
    async sendReset() { throw new Error('데모 모드에서는 지원하지 않습니다.'); }
    async updatePassword() { throw new Error('데모 모드에서는 지원하지 않습니다.'); }

    async loadAll() {
      const d = this._read();
      const sortFn = (a, b) => a.sort_order - b.sort_order || String(a.created_at).localeCompare(String(b.created_at));
      return { categories: d.categories.slice().sort(sortFn), apps: d.apps.slice().sort(sortFn), settings: d.settings };
    }
    async saveSettings(patch) {
      const d = this._read(); d.settings = Object.assign({ theme: 'system', sort_mode: 'custom', seeded: false }, d.settings, patch); this._write(d);
    }
    async createCategory(row) {
      const d = this._read();
      if (d.categories.some((c) => c.name === row.name)) throw new Error('이미 같은 이름의 카테고리가 있습니다.');
      const r = Object.assign({ id: this._uuid(), created_at: new Date().toISOString(), sort_order: 0 }, row);
      d.categories.push(r); this._write(d); return r;
    }
    async updateCategory(id, patch) {
      const d = this._read();
      if (patch.name && d.categories.some((c) => c.name === patch.name && c.id !== id)) throw new Error('이미 같은 이름의 카테고리가 있습니다.');
      d.categories = d.categories.map((c) => (c.id === id ? Object.assign({}, c, patch) : c)); this._write(d);
    }
    async deleteCategory(id) {
      const d = this._read();
      d.categories = d.categories.filter((c) => c.id !== id);
      d.apps.forEach((a) => { if (a.category_id === id) a.category_id = null; });
      this._write(d);
    }
    _newApp(row) {
      const now = new Date().toISOString();
      return Object.assign({ id: this._uuid(), description: '', icon: 'app-window', color: '#4056D6', status: 'dev', favorite: false,
        sort_order: 0, open_count: 0, last_opened_at: null, created_at: now, updated_at: now, url: null, category_id: null, links: [] }, row);
    }
    async createApp(row) { const d = this._read(); const r = this._newApp(row); d.apps.push(r); this._write(d); return r; }
    async createApps(rows) { const d = this._read(); const rs = rows.map((r) => this._newApp(r)); d.apps.push(...rs); this._write(d); return rs; }
    async updateApp(id, patch) {
      const d = this._read(); let out = null;
      d.apps = d.apps.map((a) => (a.id === id ? (out = Object.assign({}, a, patch, { updated_at: new Date().toISOString() })) : a));
      this._write(d); return out;
    }
    async deleteApp(id) { const d = this._read(); d.apps = d.apps.filter((a) => a.id !== id); this._write(d); }
    async deleteAllData() { const d = this._read(); d.apps = []; d.categories = []; this._write(d); }
    async reorder(table, items) {
      const d = this._read(); const map = new Map(items.map((i) => [i.id, i.sort_order]));
      d[table].forEach((r) => { if (map.has(r.id)) r.sort_order = map.get(r.id); });
      this._write(d);
    }
    subscribe(onChange) {
      this._storageHandler = (e) => { if (e.key === this.key) onChange(); };
      window.addEventListener('storage', this._storageHandler);
    }
    unsubscribe() { if (this._storageHandler) window.removeEventListener('storage', this._storageHandler); }
  }

  window.MWStore = { SupabaseStore, DemoStore };
})();
