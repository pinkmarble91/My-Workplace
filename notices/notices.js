/* =====================================================================
   팀 공지 (개인용)
   - 사내 메신저 대화방 글을 통째로 복사해 붙여넣으면 메시지로 나눠 저장하고,
     ① 챙길 일: 글 속 날짜(12/23, 내일, 다음주 월요일, ~24일까지 …)를 찾아 다가오는 순서로
     ② 공지·검색: 공지만 모아 보기 + 띄어쓰기 무시 검색 + 주제(기획점검 등) 걸러 보기
   - 워크스페이스와 같은 Supabase 프로젝트·같은 로그인(storageKey 'mw-auth')
   - 저장: 표 store_sheets 의 kind 'notice'(메시지) · 'notice_done'(완료 표시). RLS로 내 계정만
   - 회사 대화 내용은 저장소에 없음. 화면에서 붙여넣어 Supabase 에만 저장
   - 날짜·분류는 규칙으로 찾은 추정(AI 아님) — 판단은 직접
   ===================================================================== */
(function () {
  'use strict';

  const TABS = [
    { k: 'todo', label: '챙길 일' },
    { k: 'search', label: '공지·검색' },
    { k: 'input', label: '자료 넣기' },
  ];
  const HEAD = ['id', 'room', 'date', 'time', 'author', 'replyTo', 'quote', 'text', 'files', 'photos', 'react', 'kind'];
  const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
  /* 주제(검색 칩). 앞에 있을수록 먼저 보임 */
  const TOPICS = [
    { k: '기획점검', re: /기획\s*(점검|조사)|x-?mas|크리스마스|성탄/i },
    { k: '체크리스트·기준', re: /체크\s*리스트|평가\s*기준|매뉴얼|기준|체크\s*방법|반영 시|소비기한/ },
    { k: '대관점검', re: /대관\s*점검|수거\s*(검사|품목)/ },
    { k: '근태·비용', re: /근태|출퇴근|반차|연차|휴무|비용|식대|예산|출장비|통신비/ },
    { k: '전표·결재', re: /전표|결재|결제|상신/ },
    { k: '회의·일정', re: /회의|일정|개인\s*일정|화상/ },
    { k: '교육', re: /교육|강의/ },
    { k: '안전', re: /안전|중대\s*(시민)?재해|운전/ },
  ];
  const LS_TAB = 'nt-tab';

  const $ = (s, root) => (root || document).querySelector(s);
  const state = { sb: null, msgs: [], done: new Set(), meta: null, tab: 'todo', q: '', topic: '', onlyNotice: true, showPast: false, open: new Set() };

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
  const toDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const md = (d) => `${d.getMonth() + 1}/${d.getDate()}`;
  const mdw = (d) => `${md(d)}(${WEEK[d.getDay()]})`;
  const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const dayDiff = (a, b) => Math.round((a - b) / 86400000);
  const norm = (s) => String(s || '').replace(/[\s\u00a0\u3000\u3164]+/g, '').toLowerCase();
  function weekStart(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function hash(s) {                    // 같은 글 판별용 짧은 열쇠(FNV-1a 2벌)
    let a = 0x811c9dc5, b = 0x01000193;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 16777619) >>> 0; b = Math.imul(b ^ c, 2246822519) >>> 0; }
    return a.toString(36) + b.toString(36);
  }
  function fmtStamp(iso) {
    const p = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
      .formatToParts(new Date(iso)).reduce((o, x) => (o[x.type] = x.value, o), {});
    return `${p.month}/${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
  }

  /* =====================================================================
     1) 대화방 글 → 메시지
     복사된 모양(사내 메신저):
       2026년 11월 13일 금요일           ← 날짜 줄
       이름 ㅤ  /  이름 팀장               ← 작성자 줄(끝에 보이지 않는 빈 글자 U+3164, 또는 직함)
       이름 ㅤ (한 번 더) + 한 줄로 합친 글 ← 답장(인용한 원글)
       본문 여러 줄
       17:20                             ← 시각 줄 = 메시지 끝
       👍5  /  ✔️ ⏎ 13                    ← 반응
       xlsx ⏎ 파일명 ⏎ 19KB ⏎ 다운로드 파일열기 미리보기   ← 첨부
       다운로드 파일열기 미리보기 / 모두 다운로드 모두열기     ← 사진
       제목 ⏎ 설명 ⏎ example.com (시각 줄 뒤)              ← 링크 미리보기 카드
     작성자 줄이 없는 글 = 내가 쓴 글('나')
     ===================================================================== */
  const RE_DATE = /^(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*[월화수목금토일]요일$/;
  const RE_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
  const RE_TITLE = /^[가-힣]{2,5}\s+(팀장|실장|부장|차장|과장|대리|주임|사원|책임|선임|수석|파트장|센터장|본부장|상무|전무|이사|대표)$/;
  const RE_EXT = /^(xlsx|xls|xlsm|csv|pptx|ppt|docx|doc|hwp|hwpx|pdf|zip|txt|jpg|jpeg|png)$/i;
  const RE_SIZE = /^\d+(\.\d+)?\s*(B|KB|MB|GB)$/i;
  const RE_DOMAIN = /^(?!https?:)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/\S*)?$/i;
  const isPhoto = (s) => /^(모두\s*)?다운로드\s*(파일열기\s*미리보기|모두열기)$/.test(s);
  const isReact = (s) => s !== '' && !/[0-9A-Za-z가-힣]/.test(s.replace(/\d+/g, '')) && /\p{Extended_Pictographic}/u.test(s);
  const isNum = (s) => /^\d{1,3}$/.test(s);
  const authorOf = (raw) => {
    const t = raw.replace(/[\s\u00a0]+$/g, '');
    if (/\u3164$/.test(t)) { const n = t.replace(/\u3164/g, '').trim(); return /^[가-힣A-Za-z0-9][가-힣A-Za-z0-9 ]{0,14}$/.test(n) ? n : null; }
    const s = t.trim();
    return RE_TITLE.test(s) ? s : null;
  };
  const reactCount = (s) => { const m = s.match(/\d+/g); return m ? m.reduce((n, x) => n + Number(x), 0) : 1; };

  /** 붙여넣은 대화 → { room, msgs[], skipped } */
  function parseChat(text, roomName) {
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    let room = roomName || '';
    let date = '';
    let cur = null;          // 쓰는 중인 메시지
    let last = null;         // 방금 끝난 메시지(반응·링크 카드 붙이기)
    let afterTime = false;   // 시각 줄 바로 뒤(반응·링크 카드 자리)
    let pendingReact = false;
    const out = [];
    const startMsg = () => ({ date, time: '', author: '', replyTo: '', quote: '', body: [], files: [], photos: 0, react: 0 });

    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const s = raw.replace(/[\u3164\u00a0]/g, ' ').trim();
      const dm = s.match(RE_DATE);
      if (dm) { date = `${dm[1]}-${pad(dm[2])}-${pad(dm[3])}`; cur = null; afterTime = false; continue; }
      if (!date) { if (s && !room) room = s; continue; }       // 첫 날짜 줄 앞 = 방 이름
      if (s === '') { if (cur && cur.body.length && cur.body[cur.body.length - 1] !== '') cur.body.push(''); continue; }

      // 시각 줄 뒤: 반응(👍5 / ✔️ ⏎ 13), 링크 미리보기 카드
      if (afterTime && last) {
        if (isReact(s)) { last.react += /\d/.test(s) ? reactCount(s) : 0; pendingReact = !/\d/.test(s); continue; }
        if (pendingReact && isNum(s)) { last.react += Number(s); pendingReact = false; continue; }
        if (!authorOf(raw) && !RE_TIME.test(s)) {
          const look = lines.slice(i, i + 3).map((x) => x.trim());
          const k = look.findIndex((x) => RE_DOMAIN.test(x));
          if (k >= 0 && !look.slice(0, k).some((x) => RE_TIME.test(x) || authorOf(x))) { i += k; continue; }
        }
      }
      pendingReact = false;

      const tm = s.match(RE_TIME);
      if (tm) {
        if (!cur) cur = startMsg();
        cur.time = `${pad(tm[1])}:${tm[2]}`;
        out.push(cur); last = cur; cur = null; afterTime = true;
        continue;
      }
      afterTime = false;

      const au = authorOf(raw);
      if (au) {
        if (!cur) { cur = startMsg(); cur.author = au; continue; }
        if (cur.author && !cur.body.length && !cur.replyTo) {   // 작성자 줄 두 번 = 답장
          cur.replyTo = au;
          const q = (lines[i + 1] || '').trim();
          if (q && !RE_TIME.test(q) && !authorOf(lines[i + 1])) { cur.quote = q; i++; }
          continue;
        }
        cur.body.push(s);              // 본문 중간(예: '주최자○○')
        continue;
      }
      if (!cur) cur = startMsg();
      if (isPhoto(s)) { cur.photos++; continue; }
      if (RE_EXT.test(s) && lines[i + 1] && RE_SIZE.test((lines[i + 2] || '').trim())) {
        cur.files.push(lines[i + 1].trim()); i += 2; continue;
      }
      cur.body.push(raw.replace(/\u3164/g, '').replace(/\s+$/, ''));
    }
    // 시각 줄 없이 끝난 마지막 글(복사가 잘림)
    if (cur && (cur.body.length || cur.files.length)) out.push(cur);

    const msgs = out.map((m) => {
      const text2 = m.body.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '');
      const author = m.author || '나';
      let kind = '';
      if (/^삭제된 메시지입니다\.?$/.test(text2)) kind = 'deleted';
      else if (/화상회의 참석을 요청합니다|회의가 종료되었습니다/.test(text2)) kind = 'system';
      else if (!text2 && (m.photos || m.files.length)) kind = 'media';
      else if (!text2) kind = 'empty';
      const id = hash([room, m.date, m.time, author, text2, m.files.join('|')].join('\u0001'));
      return { id, room, date: m.date, time: m.time, author, replyTo: m.replyTo, quote: m.quote, text: text2, files: m.files, photos: m.photos, react: m.react, kind };
    });
    return { room, msgs };
  }

  /* =====================================================================
     2) 글의 종류·주제
     ===================================================================== */
  function classify(m) {
    if (m.kind) return m.kind;                        // deleted · system · media · empty
    const t = m.text;
    if (/대관\s*점검\s*보고/.test(t)) return 'report';
    if (/^\s*[*•]?\s*\[[^\]]{1,30}\]/.test(t) || /팀장$/.test(m.author) || /공지/.test(t.split('\n')[0])) return 'notice';
    const flat = norm(t);
    if (flat.length >= 100) return 'notice';          // 긴 글은 인사말로 시작해도 업무 안내(공백 빼고 100자~)
    if (flat.length <= 25 && /(수고|고생|주말|감사|식사|점심|감기|알겠습니다|완료|수정하였습니다|수정완료|확인했습니다|ㅎㅎ|ㅋㅋ|\^\^)/.test(t)) return 'chat';
    if (flat.length <= 50 && /(주말\s*잘|수고\s*많|고생\s*많|맛나게|감기\s*안)/.test(t)) return 'chat';
    return 'talk';
  }
  const topicsOf = (m) => TOPICS.filter((t) => t.re.test(`${m.text}\n${m.quote}\n${m.files.join(' ')}`)).map((t) => t.k);
  const titleOf = (m) => {
    const first = (m.text.split('\n').find((x) => x.trim()) || '').trim();
    return first.length > 60 ? first.slice(0, 58) + '…' : first;
  };

  /* =====================================================================
     3) 글 속 날짜 → 챙길 일
     - '12/23', '12/2(수) ~ 12/11(금)', '12/23~24', '23~24일', '12월 3일', '24일', '2026.12.08'
     - '내일·명일', '모레', '금일·오늘·지금 바로·즉시', '다음주(차주)·이번주 ○요일', '매주 ○요일', '12월 내·중·말'
     - 시각: '9:30', '오전 10시', '17시', '퇴근 전'
     - '까지·내로·마감' = 마감, '이후' = 이후, 나머지 = 일정 / 글쓴 날보다 앞선 날짜는 지난 언급이라 뺌
     - 한 줄에 '변경'과 날짜 2개 이상이면 마지막 날짜만(○일 → △일로 변경)
     ===================================================================== */
  function resolveMD(mo, d, base) {
    let y = base.getFullYear();
    let x = new Date(y, mo - 1, d);
    if (x.getMonth() !== mo - 1) return null;
    if (dayDiff(x, base) < -60) x = new Date(y + 1, mo - 1, d);
    return x;
  }
  function resolveD(d, base) {          // 'N일' → 글쓴 날 이후 가장 가까운 N일
    if (d < 1 || d > 31) return null;
    for (let k = 0; k < 2; k++) {
      const x = new Date(base.getFullYear(), base.getMonth() + k, d);
      if (x.getDate() === d && dayDiff(x, base) >= 0) return x;
    }
    return null;
  }
  function nextWeekday(base, wd, mode) { // mode: 'this' | 'next' | 'every'
    const ws = weekStart(base);
    const off = (wd + 6) % 7;              // 월=0
    if (mode === 'next') return addDays(ws, 7 + off);
    const x = addDays(ws, off);
    return dayDiff(x, base) >= 0 ? x : addDays(x, 7);
  }
  const WDI = { 일: 0, 월: 1, 화: 2, 수: 3, 목: 4, 금: 5, 토: 6 };

  function timeIn(line) {
    let m = line.match(/(?<![\d/])([01]?\d|2[0-3]):([0-5]\d)(?!\d)/);
    if (m) return `${pad(m[1])}:${m[2]}`;
    m = line.match(/(오전|오후)?\s*(\d{1,2})시(?:\s*(\d{1,2})분|\s*반)?(?!간)/);
    if (m) {
      let h = Number(m[2]); if (m[1] === '오후' && h < 12) h += 12;
      if (h > 23) return '';
      return `${pad(h)}:${m[3] ? pad(m[3]) : (/반/.test(m[0]) ? '30' : '00')}`;
    }
    if (/퇴근\s*전/.test(line)) return '18:00';
    if (/오전\s*(중|까지)/.test(line)) return '12:00';
    return '';
  }

  /** 한 줄 → [{d, end?, every?, raw}] */
  function datesIn(line, base) {
    const found = [];
    const used = [];                       // 이미 쓴 글자 범위
    const take = (re, fn) => {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line))) {
        const a = m.index, b = a + m[0].length;
        if (used.some(([x, y]) => a < y && b > x)) continue;
        const r = fn(m);
        if (r && r.d) { used.push([a, b]); found.push({ ...r, at: a, raw: m[0] }); }
      }
    };
    const W = '(?:\\s*\\(\\s*[월화수목금토일]\\s*\\))?';
    // 2026.12.08 / 26.12.08
    take(/(?<![\d.])(20\d{2}|\d{2})[.\-](\d{1,2})[.\-](\d{1,2})(?![\d.])/g, (m) => {
      const y = m[1].length === 2 ? 2000 + Number(m[1]) : Number(m[1]);
      const d = new Date(y, m[2] - 1, m[3]); return d.getMonth() === m[2] - 1 ? { d } : null;
    });
    // 12/2(수) ~ 12/11(금) · 12/23~24
    take(new RegExp(`(?<![\\d/.])(\\d{1,2})\\/(\\d{1,2})일?${W}\\s*~\\s*(?:(\\d{1,2})\\/)?(\\d{1,2})일?${W}`, 'g'), (m) => {
      const d = resolveMD(+m[1], +m[2], base); if (!d) return null;
      const end = m[3] ? resolveMD(+m[3], +m[4], base) : new Date(d.getFullYear(), d.getMonth(), +m[4]);
      return end && end >= d ? { d, end } : { d };
    });
    // 12월 3일
    take(/(\d{1,2})월\s*(\d{1,2})일/g, (m) => ({ d: resolveMD(+m[1], +m[2], base) }));
    // 12/23
    take(new RegExp(`(?<![\\d/.:])(\\d{1,2})\\/(\\d{1,2})(?![\\d/])일?${W}`, 'g'), (m) => (+m[1] >= 1 && +m[1] <= 12 ? { d: resolveMD(+m[1], +m[2], base) } : null));
    // 23~24일
    take(/(?<![\d/~.])(\d{1,2})\s*~\s*(\d{1,2})일(?!간)/g, (m) => {
      const d = resolveD(+m[1], base); if (!d) return null;
      const end = new Date(d.getFullYear(), d.getMonth(), +m[2]); return { d, end: end >= d ? end : undefined };
    });
    // 24일
    take(/(?<![\d/~.월])(\d{1,2})일(?!간|차|\s*이내|\s*동안|\s*정도|\s*전부터)/g, (m) => ({ d: resolveD(+m[1], base) }));
    // 다음주·차주·이번주·금주·매주 ○요일
    take(/(다음\s*주|차주|이번\s*주|금주|매주)\s*([월화수목금토일])요일/g, (m) => {
      const mode = /매주/.test(m[1]) ? 'every' : /다음|차주/.test(m[1]) ? 'next' : 'this';
      const r = { d: nextWeekday(base, WDI[m[2]], mode) };
      if (mode === 'every') r.every = WDI[m[2]];
      return r;
    });
    // 12월 내·중·말
    take(/(\d{1,2})월\s*(내|말|안)(?![가-힣])/g, (m) => {
      const s = resolveMD(+m[1], 1, base); if (!s) return null;
      return { d: new Date(s.getFullYear(), s.getMonth() + 1, 0) };
    });
    // 내일·명일·모레·금일·오늘·지금 바로·즉시
    take(/(?<![가-힣])(내일|명일|모레|금일|오늘|당일|지금\s*바로|즉시)/g, (m) => ({ d: addDays(base, /내일|명일/.test(m[1]) ? 1 : /모레/.test(m[1]) ? 2 : 0) }));

    found.sort((a, b) => a.at - b.at);
    if (/변경|연기|조정/.test(line) && found.length >= 2) return found.slice(-1);
    // '내일(12/9)부터 12/18까지' = 기간 하나
    const ds = [...new Map(found.map((f) => [ymd(f.d), f])).values()];
    if (/부터/.test(line) && /까지/.test(line) && ds.length === 2 && !ds[0].end && !ds[1].end && ds[1].d > ds[0].d) return [{ ...ds[0], end: ds[1].d }];
    return found;
  }
  const kindOfLine = (line) => (/이후|부터\s*(가능|처리)/.test(line) ? 'from' : /까지|내로|전까지|마감|기한|회신|제출|입력\s*바|작성\s*바|상신|신청|바로|즉시|바랍니다|부탁|요청/.test(line) ? 'due' : 'event');
  const cleanLine = (s) => s.replace(/^\s*([-*•■□●○▶▷※+]|\d+[.)]|[①-⑳]|\)\s)\s*/, '').replace(/\s+/g, ' ').trim();

  /** 메시지들 → 챙길 일 목록 */
  function buildTodos(msgs) {
    const byId = new Map(msgs.map((m) => [m.id, m]));
    // 답장으로 '변경·취소·연기'가 온 원글
    const changed = new Map();
    for (const m of msgs) {
      if (!m.quote || !/변경|취소|연기|미뤄|바뀌/.test(m.text)) continue;
      const q = norm(m.quote).slice(0, 40);
      const src = msgs.find((x) => x !== m && x.date <= m.date && norm(x.text).startsWith(q));
      if (src) changed.set(src.id, m.id);
    }
    const items = [];
    for (const m of msgs) {
      const cls = classify(m);
      if (['deleted', 'system', 'media', 'empty', 'report', 'chat'].includes(cls)) continue;
      const base = toDate(m.date);
      const title = m.quote ? `↪ ${m.quote.length > 40 ? m.quote.slice(0, 38) + '…' : m.quote}` : titleOf(m);
      const seen = new Set();
      const spans = new Set();             // 한 글에서 같은 날짜(기간)는 처음 나온 줄만
      let whole = false;                   // 짧은 글을 통째로 썼으면 그 글은 한 건만
      const lines = m.text.split('\n');
      lines.forEach((ln, li) => {
        if (whole) return;
        const ds = datesIn(ln, base);
        if (!ds.length) return;
        const time = timeIn(ln);
        let label = cleanLine(ln);
        // 앞 줄이 문장 중간에서 끊겼으면(단, 23~24일 주차비 발생 건 ⏎ 24일 17시 이후에 …) 이어 붙임
        const prev = li > 0 ? lines[li - 1].trim() : '';
        if (prev && !/[.!?다요:)\]]$/.test(prev) && !/^\s*\[/.test(prev) && !/^\d+[.)]?$/.test(prev)) label = `${cleanLine(prev)} ${label}`;
        // 이 줄이 문장 중간에서 끊겼으면 다음 줄을 이어 붙임(12/22 or 28일 양일간 ⏎ 이뤄질 수 있도록 …)
        const next = (lines[li + 1] || '').trim();
        if (next && !/[.!?다요:)\]]$/.test(ln.trim()) && !/^([-*•■□●○※+]|\d+[.)]|[①-⑳])/.test(next) && !datesIn(next, base).length) label = `${label} ${cleanLine(next)}`;
        // 날짜만 있는 짧은 줄(■ 회신기한: 11/27(금) 오전 10시까지)은 앞 줄을 붙여 뜻이 통하게
        const bare = label.replace(/[\d/~().:\s월화수목금토일오전후시분까지일]|회신기한|기한|일시|일자|기간/g, '');
        const short = bare.length < 4;
        const filled = lines.filter((x) => x.trim());
        if (short && filled.length <= 3) { label = cleanLine(filled.join(' ')); whole = true; }
        else if (short && cleanLine(ln) === title) label = `${label} ${cleanLine(next)}`.trim();
        else if (short) label = `${title} · ${label}`;
        for (const r of ds) {
          if (!r.every && dayDiff(r.end || r.d, base) < 0) continue;   // 지난 날짜 언급
          const key = `${ymd(r.d)}|${label}`;
          const span = `${ymd(r.d)}~${r.end ? ymd(r.end) : ''}`;
          if (seen.has(key) || (r.end && spans.has(span))) continue; seen.add(key); spans.add(span);
          items.push({
            id: `${m.id}:${hash(key)}`, msg: m.id, date: ymd(r.d), end: r.end ? ymd(r.end) : '', every: r.every ?? null,
            time, kind: kindOfLine(label), label, title: short || title === label ? '' : title, raw: r.raw,
            changedBy: changed.get(m.id) || '', notice: cls === 'notice',
          });
        }
      });
    }
    return { items, changed, byId };
  }

  /** 오늘 기준으로 보여 줄 날짜(매주 반복은 다음 차례로) */
  function effectiveDate(it, now) {
    if (it.every == null) return toDate(it.date);
    const x = nextWeekday(now, it.every, 'every');
    return x;
  }

  /* ---------------- 저장(Supabase store_sheets) ---------------- */
  const toRow = (m) => HEAD.map((h) => (h === 'files' ? m.files.join('\n') : h === 'photos' || h === 'react' ? String(m[h] || 0) : String(m[h] ?? '')));
  const fromRow = (r) => {
    const o = {}; HEAD.forEach((h, i) => { o[h] = r[i] ?? ''; });
    o.files = o.files ? o.files.split('\n') : []; o.photos = Number(o.photos) || 0; o.react = Number(o.react) || 0;
    return o;
  };
  const sortMsgs = (a) => a.sort((x, y) => (x.date + x.time).localeCompare(y.date + y.time));
  function mergeMsgs(oldMsgs, newMsgs) {
    const map = new Map(oldMsgs.map((m) => [m.id, m]));
    let added = 0;
    for (const m of newMsgs) {
      const o = map.get(m.id);
      if (!o) { map.set(m.id, m); added++; }
      else if (m.react > o.react) map.set(m.id, { ...o, react: m.react });   // 반응 수만 늘어남
    }
    return { msgs: sortMsgs([...map.values()]), added };
  }
  async function saveSheet(kind, headers, rows) {
    return state.sb.from('store_sheets').upsert({ kind, base_date: ymd(new Date()), headers, rows, row_count: rows.length }, { onConflict: 'user_id,kind' })
      .select('kind,updated_at').single();
  }

  /* =====================================================================
     화면
     ===================================================================== */
  function show(which) {
    for (const id of ['boot', 'login', 'denied']) $(`#nt-${id}`).hidden = which !== id;
    $('#nt-view').hidden = which !== 'app';
    $('#nt-tabs').hidden = which !== 'app';
  }
  function fatal(msg) {
    show('denied');
    $('#nt-denied .s-state-title').textContent = msg;
    $('#nt-denied .muted').textContent = '잠시 뒤 다시 열어 주세요.';
  }
  const isAuthError = (res) => res && (res.status === 401 || (res.error && /JWT|jwt|PGRST30[1-3]/.test(`${res.error.code} ${res.error.message}`)));

  function renderTabs() {
    $('#nt-tabs').replaceChildren(...TABS.map((t) => el('button', {
      type: 'button', class: 's-tab', role: 'tab', 'aria-selected': String(state.tab === t.k), onclick: () => setTab(t.k),
    }, t.label)));
  }
  function setTab(k) {
    state.tab = k;
    try { sessionStorage.setItem(LS_TAB, k); } catch (e) {}
    history.replaceState(null, '', `#${k}`);
    render();
    window.scrollTo(0, 0);
  }
  function render() {
    renderTabs();
    $('#nt-updated').textContent = state.meta ? `${fmtStamp(state.meta)} 넣음` : '';
    const view = $('#nt-view');
    if (state.tab === 'input') return view.replaceChildren(inputView());
    if (!state.msgs.length) return view.replaceChildren(emptyView());
    view.replaceChildren(state.tab === 'todo' ? todoView() : searchView());
  }
  function emptyView() {
    return el('div', { class: 's-state' },
      el('p', { class: 's-state-title' }, '아직 넣은 공지가 없어요'),
      el('p', { class: 'muted' }, '회사 PC 메신저 대화방에서 글을 모두 선택(Ctrl+A) → 복사 → [자료 넣기]에 붙여넣어 주세요.'),
      el('button', { type: 'button', class: 'btn btn-primary s-state-btn', onclick: () => setTab('input') }, '자료 넣기'));
  }
  function section(title, sub, ...kids) {
    return el('section', { class: 'st-sec' }, el('div', { class: 'st-sec-head' }, el('h2', null, title), sub ? el('span', { class: 'st-sec-sub' }, sub) : null), ...kids);
  }

  /* ---------- ① 챙길 일 ---------- */
  function dLabel(d, now) {
    const n = dayDiff(d, now);
    return n === 0 ? '오늘' : n === 1 ? '내일' : n > 0 ? `D-${n}` : `${-n}일 지남`;
  }
  function todoView() {
    const now = today0();
    const { items, byId } = buildTodos(state.msgs);
    const ws = weekStart(now);
    const live = items.filter((it) => !it.changedBy);
    const rows = live.map((it) => {
      const d = effectiveDate(it, now);
      const endD = it.end ? toDate(it.end) : d;
      return { it, d, endD, done: state.done.has(it.id) };
    }).filter((r) => dayDiff(r.endD, now) >= (state.showPast ? -30 : -7));
    // 같은 날짜·같은 글귀(반복 공지)는 하나로
    const uniq = new Map();
    for (const r of rows) {
      const k = `${ymd(r.d)}|${norm(r.it.label)}`;
      const o = uniq.get(k);
      if (!o || o.it.msg < r.it.msg) uniq.set(k, r);
    }
    const list = [...uniq.values()].sort((a, b) => (a.d - b.d) || a.it.time.localeCompare(b.it.time));
    const open = list.filter((r) => !r.done);
    const groups = [
      { k: 'late', label: '지났는데 확인 안 함', f: (r) => dayDiff(r.endD, now) < 0 },
      { k: 'today', label: '오늘', f: (r) => dayDiff(r.d, now) <= 0 && dayDiff(r.endD, now) >= 0 },
      { k: 'week', label: '이번 주', f: (r) => dayDiff(r.d, now) > 0 && r.d < addDays(ws, 7) },
      { k: 'next', label: '다음 주', f: (r) => r.d >= addDays(ws, 7) && r.d < addDays(ws, 14) },
      { k: 'later', label: '그 뒤', f: (r) => r.d >= addDays(ws, 14) },
    ];
    const kpi = (label, n, cls) => el('div', { class: `st-kpi ${cls || ''}` }, el('span', { class: 'st-kpi-l' }, label), el('strong', null, String(n)));
    const cnt = (k) => open.filter(groups.find((g) => g.k === k).f).length;
    const doneList = list.filter((r) => r.done);
    const changedN = items.filter((it) => it.changedBy).length;

    return el('div', null,
      el('div', { class: 'st-kpis' },
        kpi('오늘', cnt('today'), cnt('today') ? 'warn' : ''), kpi('이번 주', cnt('week'), 'hl'), kpi('다음 주', cnt('next')), kpi('지남·미확인', cnt('late'), cnt('late') ? 'warn' : '')),
      ...groups.map((g) => {
        const rs = open.filter(g.f);
        if (!rs.length) return null;
        return section(g.label, `${rs.length}건`, el('ul', { class: 'nt-todos' }, ...rs.map((r) => todoItem(r, now, byId))));
      }),
      !open.length ? section('챙길 일', '', el('p', { class: 'st-none' }, '다가오는 마감·일정이 없어요')) : null,
      doneList.length ? el('details', { class: 'st-issue nt-done-box' },
        el('summary', null, el('span', null, '확인함'), el('span', { class: 'st-sec-sub' }, `${doneList.length}건`)),
        el('ul', { class: 'nt-todos' }, ...doneList.map((r) => todoItem(r, now, byId)))) : null,
      el('p', { class: 'st-note' },
        '글 속 날짜(12/23 · 내일 · 다음주 월요일 · ~24일까지 …)를 찾아 모은 추정이에요. 원문을 꼭 확인하세요.',
        changedN ? ` 답장으로 바뀐 일정 ${changedN}건은 뺐어요(공지·검색에서 '변경됨').` : '',
        el('button', { type: 'button', class: 'nt-link', onclick: () => { state.showPast = !state.showPast; render(); } }, state.showPast ? ' 최근 1주만 보기' : ' 지난 30일까지 보기')));
  }
  function todoItem(r, now, byId) {
    const { it } = r;
    const m = byId.get(it.msg);
    const dl = dayDiff(r.endD, now) < 0 ? dLabel(r.endD, now) : dayDiff(r.d, now) < 0 ? '진행 중' : dLabel(r.d, now);
    const urgent = !r.done && dayDiff(r.d, now) <= 1;
    const when = `${mdw(r.d)}${it.end && it.end !== ymd(r.d) ? ` ~ ${mdw(toDate(it.end))}` : ''}${it.time ? ` ${it.time}` : ''}`;
    const isOpen = state.open.has(it.id);
    const check = el('button', {
      type: 'button', class: 'nt-check' + (r.done ? ' on' : ''), 'aria-pressed': String(r.done), 'aria-label': r.done ? '확인 취소' : '확인함으로 표시',
      onclick: (e) => { e.stopPropagation(); toggleDone(it.id); },
    }, el('span', { 'aria-hidden': 'true' }, r.done ? '✓' : ''));
    return el('li', { class: 'nt-todo' + (r.done ? ' done' : '') + (urgent ? ' urgent' : '') },
      check,
      el('div', { class: 'nt-todo-main', role: 'button', tabindex: '0', 'aria-expanded': String(isOpen),
        onclick: () => { isOpen ? state.open.delete(it.id) : state.open.add(it.id); render(); },
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.currentTarget.click(); } } },
        el('p', { class: 'nt-todo-when' },
          el('span', { class: 'nt-dday' + (urgent ? ' hot' : '') }, it.every != null ? `매주 · ${dl}` : dl),
          el('span', null, when),
          el('span', { class: `st-badge nt-k-${it.kind}` }, it.kind === 'due' ? '마감' : it.kind === 'from' ? '이후' : '일정')),
        el('p', { class: 'nt-todo-label' }, it.label),
        el('p', { class: 'st-item-meta' }, [it.title, m ? `${m.author} · ${md(toDate(m.date))} ${m.room}` : ''].filter(Boolean).join(' — ')),
        isOpen && m ? msgBody(m, []) : null));
  }
  async function toggleDone(id) {
    state.done.has(id) ? state.done.delete(id) : state.done.add(id);
    render();
    const res = await saveSheet('notice_done', ['id'], [...state.done].map((x) => [x]));
    if (res.error) toast(isAuthError(res) ? '로그인이 끊겼어요. 워크스페이스에서 다시 로그인해 주세요.' : '확인 표시를 저장하지 못했어요');
  }

  /* ---------- ② 공지·검색 ---------- */
  function searchView() {
    const words = state.q.trim().split(/\s+/).filter(Boolean).map(norm);
    const { changed } = buildTodos(state.msgs);
    const all = state.msgs.filter((m) => !['deleted', 'system', 'empty'].includes(m.kind));
    const withCls = all.map((m) => ({ m, cls: classify(m), topics: topicsOf(m) }));
    const hit = withCls.filter(({ m, cls, topics }) => {
      if (state.topic && !topics.includes(state.topic)) return false;
      if (words.length) {
        const hay = norm(`${m.text} ${m.quote} ${m.author} ${m.files.join(' ')}`);
        return words.every((w) => hay.includes(w));
      }
      if (state.topic) return cls !== 'media' && cls !== 'chat';
      return state.onlyNotice ? cls === 'notice' : cls !== 'media';
    }).reverse();

    const input = el('input', { type: 'search', value: state.q, placeholder: '검색: 기획점검, 체크리스트, 전표 …', 'aria-label': '공지 검색', enterkeyhint: 'search' });
    let timer = null;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { state.q = input.value; const pos = input.selectionStart; render(); const n = $('#nt-view input[type=search]'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }, 250);
    });
    const tcount = (k) => withCls.filter((x) => x.topics.includes(k) && x.cls !== 'media' && x.cls !== 'chat').length;
    const chips = el('div', { class: 'nt-chips' },
      ...TOPICS.map((t) => {
        const n = tcount(t.k);
        return n ? el('button', { type: 'button', class: 'nt-chip' + (state.topic === t.k ? ' on' : ''), 'aria-pressed': String(state.topic === t.k),
          onclick: () => { state.topic = state.topic === t.k ? '' : t.k; render(); } }, t.k, el('span', null, String(n))) : null;
      }));
    const mode = !words.length && !state.topic ? el('div', { class: 'st-seg nt-seg' },
      el('button', { type: 'button', class: state.onlyNotice ? 'on' : '', onclick: () => { state.onlyNotice = true; render(); } }, '공지만'),
      el('button', { type: 'button', class: state.onlyNotice ? '' : 'on', onclick: () => { state.onlyNotice = false; render(); } }, '모든 글')) : null;

    const LIMIT = 80;
    return el('div', null,
      el('div', { class: 'st-filter' }, input, mode),
      chips,
      el('p', { class: 'nt-count' }, words.length || state.topic
        ? `${hit.length}건 찾음${state.topic ? ` · ${state.topic}` : ''}`
        : `${state.onlyNotice ? '공지' : '글'} ${hit.length}건 · 최신순`),
      hit.length ? el('div', { class: 'nt-cards' }, ...hit.slice(0, LIMIT).map(({ m, cls, topics }) => msgCard(m, cls, topics, words, changed))) :
        el('p', { class: 'st-none' }, '찾는 글이 없어요. 띄어쓰기는 상관없어요 — 낱말을 줄여 보세요.'),
      hit.length > LIMIT ? el('p', { class: 'st-note' }, `앞 ${LIMIT}건만 보여요. 검색어를 더 넣어 좁혀 주세요.`) : null);
  }
  function msgCard(m, cls, topics, words, changed) {
    const d = toDate(m.date);
    const byId = new Map(state.msgs.map((x) => [x.id, x]));
    const ch = changed.get(m.id) ? byId.get(changed.get(m.id)) : null;
    return el('article', { class: 'nt-card' + (cls === 'notice' ? ' is-notice' : '') },
      el('p', { class: 'nt-card-head' },
        el('strong', null, m.author),
        el('span', null, `${mdw(d)} ${m.time}`),
        el('span', { class: 'nt-room' }, m.room),
        cls === 'notice' ? el('span', { class: 'st-badge t-1' }, '공지') : cls === 'report' ? el('span', { class: 'st-badge t-3' }, '보고') : null,
        ch ? el('span', { class: 'st-badge warn' }, `변경됨 → ${md(toDate(ch.date))} 답장`) : null,
        ...topics.slice(0, 3).map((t) => el('span', { class: 'st-badge' }, t))),
      msgBody(m, words));
  }
  function highlight(text, words) {
    if (!words.length) return [text];
    // 띄어쓰기 무시 강조: 글자 사이 공백 허용 정규식
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(words.map((w) => [...w].map(esc).join('\\s*')).join('|'), 'gi');
    const out = []; let last = 0; let mm;
    while ((mm = re.exec(text))) { if (!mm[0]) { re.lastIndex++; continue; } out.push(text.slice(last, mm.index), el('mark', null, mm[0])); last = mm.index + mm[0].length; }
    out.push(text.slice(last));
    return out;
  }
  function msgBody(m, words) {
    const link = (t) => {           // 주소는 눌러서 열 수 있게
      const parts = String(t).split(/(https?:\/\/[^\s)]+)/g);
      return parts.map((p, i) => (i % 2 ? el('a', { href: p, target: '_blank', rel: 'noopener noreferrer' }, p.length > 50 ? p.slice(0, 48) + '…' : p) : highlight(p, words))).flat();
    };
    return el('div', { class: 'nt-body' },
      m.quote ? el('blockquote', { class: 'nt-quote' }, el('span', null, `↪ ${m.replyTo} 글에 답장`), el('br'), ...highlight(m.quote.length > 140 ? m.quote.slice(0, 138) + '…' : m.quote, words)) : null,
      m.text ? el('p', { class: 'nt-text' }, ...link(m.text)) : null,
      m.files.length ? el('ul', { class: 'nt-files' }, ...m.files.map((f) => el('li', null, '📎 ', ...highlight(f, words)))) : null,
      (m.photos || m.react) ? el('p', { class: 'nt-foot' }, m.photos ? `사진·파일 ${m.photos}개(메신저에서 확인)` : '', m.photos && m.react ? ' · ' : '', m.react ? `확인 ${m.react}` : '') : null);
  }

  /* ---------- ③ 자료 넣기 ---------- */
  function inputView() {
    const rooms = [...new Set(state.msgs.map((m) => m.room).filter(Boolean))];
    const roomIn = el('input', { type: 'text', list: 'nt-rooms', placeholder: '예: 팀 전체방', 'aria-label': '대화방 이름', value: state.inputRoom || '' });
    const dl = el('datalist', { id: 'nt-rooms' }, ...[...new Set([...rooms, '팀 전체방', '위생팀 팀원방'])].map((r) => el('option', { value: r })));
    const ta = el('textarea', { rows: '9', placeholder: '메신저 대화방에서 Ctrl+A → Ctrl+C → 여기에 Ctrl+V', spellcheck: 'false' });
    const info = el('div', { class: 'st-preview' });
    const save = el('button', { type: 'button', class: 'btn btn-primary', disabled: true }, '저장');
    let parsed = null;

    function preview() {
      parsed = ta.value.trim() ? parseChat(ta.value, roomIn.value.trim()) : null;
      if (parsed && !roomIn.value.trim() && parsed.room) roomIn.value = parsed.room;
      const ok = parsed && parsed.msgs.length;
      save.disabled = !ok || !roomIn.value.trim();
      if (!parsed) return info.replaceChildren();
      if (!ok) return info.replaceChildren(el('p', { class: 'st-err' }, '메시지를 찾지 못했어요. 날짜 줄(2026년 12월 1일 화요일)부터 복사됐는지 확인해 주세요.'));
      const msgs = parsed.msgs.map((m) => ({ ...m, room: roomIn.value.trim() || m.room, id: hash([roomIn.value.trim(), m.date, m.time, m.author, m.text, m.files.join('|')].join('\u0001')) }));
      parsed.msgs = msgs;
      const { added } = mergeMsgs(state.msgs, msgs);
      const todos = buildTodos(msgs).items.length;
      const cls = msgs.map(classify);
      info.replaceChildren(
        el('p', null, el('strong', null, `메시지 ${msgs.length}개`), ` · ${md(toDate(msgs[0].date))} ~ ${md(toDate(msgs[msgs.length - 1].date))}`,
          ` · 새 글 ${added}개`, added < msgs.length ? ` (이미 넣은 ${msgs.length - added}개는 건너뜀)` : ''),
        el('p', { class: 'st-note' }, `공지 ${cls.filter((c) => c === 'notice').length} · 보고 ${cls.filter((c) => c === 'report').length} · 날짜 찾은 줄 ${todos} · 사진·삭제·회의 알림 ${cls.filter((c) => ['media', 'deleted', 'system', 'empty'].includes(c)).length}`),
        el('ul', { class: 'nt-prev' }, ...msgs.filter((m, i) => cls[i] === 'notice').slice(-3).map((m) => el('li', null, `${md(toDate(m.date))} ${m.author} — ${titleOf(m)}`))));
    }
    ta.addEventListener('input', preview);
    roomIn.addEventListener('input', () => { state.inputRoom = roomIn.value; preview(); });

    save.addEventListener('click', async () => {
      if (!parsed || !parsed.msgs.length) return;
      save.disabled = true; save.textContent = '저장 중…';
      const merged = mergeMsgs(state.msgs, parsed.msgs);
      const res = await saveSheet('notice', HEAD, merged.msgs.map(toRow));
      if (res.error) {
        save.disabled = false; save.textContent = '저장';
        info.prepend(el('p', { class: 'st-err' }, isAuthError(res) ? '로그인이 끊겼어요. 워크스페이스에서 다시 로그인해 주세요.' : '저장하지 못했어요. 다시 시도해 주세요.'));
        return;
      }
      state.msgs = merged.msgs; state.meta = res.data.updated_at;
      ta.value = ''; parsed = null;
      toast(`새 글 ${merged.added}개를 넣었어요`);
      setTab('todo');
    });

    const rooms2 = rooms.map((r) => {
      const ms = state.msgs.filter((m) => m.room === r);
      return el('li', null, el('span', null, r), el('span', { class: 'st-sec-sub' }, `${ms.length}개 · ${md(toDate(ms[0].date))} ~ ${md(toDate(ms[ms.length - 1].date))}`),
        el('button', { type: 'button', class: 's-mini', onclick: () => removeRoom(r) }, '지우기'));
    });
    return el('div', { class: 'st-input' },
      section('대화방 글 넣기', '붙여넣기',
        el('ol', { class: 'st-steps' },
          el('li', null, '회사 PC 메신저에서 대화방을 열고 글 영역 클릭 → ', el('strong', null, 'Ctrl+A'), ' → ', el('strong', null, 'Ctrl+C')),
          el('li', null, '대화방 이름을 고르고 아래 칸에 붙여넣기 → 미리보기 확인'),
          el('li', null, '[저장] — 이미 넣은 글은 알아서 건너뛰니 매번 통째로 붙여도 돼요')),
        el('label', { class: 'st-field' }, el('span', null, '대화방'), roomIn, dl),
        ta, info, el('div', { class: 'st-actions' }, save)),
      rooms2.length ? section('넣은 대화방', '', el('ul', { class: 'nt-rooms' }, ...rooms2)) : null,
      el('p', { class: 'st-note' }, '내용은 내 계정의 Supabase 에만 저장되고, 공개 저장소(코드)에는 들어가지 않아요.'));
  }
  async function removeRoom(r) {
    if (!confirm(`'${r}' 글을 모두 지울까요?`)) return;
    const keep = state.msgs.filter((m) => m.room !== r);
    const res = await saveSheet('notice', HEAD, keep.map(toRow));
    if (res.error) return toast('지우지 못했어요');
    state.msgs = keep; state.meta = res.data.updated_at; render();
  }
  function toast(msg) {
    let t = $('.nt-toast');
    if (!t) { t = el('div', { class: 'nt-toast', role: 'status' }); document.body.append(t); }
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove('show'), 2400);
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

    const res = await state.sb.from('store_sheets').select('kind,rows,updated_at').in('kind', ['notice', 'notice_done']);
    if (isAuthError(res)) return show('login');
    if (res.error) return fatal('불러오지 못했어요');
    for (const s of res.data) {
      if (s.kind === 'notice') { state.msgs = sortMsgs((s.rows || []).map(fromRow)); state.meta = s.updated_at; }
      if (s.kind === 'notice_done') state.done = new Set((s.rows || []).map((r) => r[0]));
    }
    let tab = '';
    try { tab = sessionStorage.getItem(LS_TAB) || ''; } catch (e) {}
    if (location.hash.length > 1) tab = location.hash.slice(1);
    state.tab = TABS.some((t) => t.k === tab) ? tab : (state.msgs.length ? 'todo' : 'input');
    show('app');
    render();
  }

  // 테스트용 (브라우저 밖에서 해석 함수 확인)
  if (typeof window !== 'undefined') window.__notices = { parseChat, classify, datesIn, timeIn, buildTodos, mergeMsgs, topicsOf };
  if (typeof document !== 'undefined') document.addEventListener('DOMContentLoaded', boot);
})();
