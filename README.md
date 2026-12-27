# MY WORKSPACE

여러 개의 개인 웹앱·대시보드를 한 페이지에서 관리하고 실행하는 **개인 통합 포털**입니다.
회사 PC, 개인 PC, 스마트폰 어디서든 같은 URL로 접속하면 같은 목록이 보입니다.

- 정적 사이트(HTML · CSS · JavaScript) — 빌드 과정 없음
- 배포: **GitHub Pages** (무료)
- 데이터 · 로그인 · 기기 간 동기화: **Supabase** (무료 플랜)
- UI: Pretendard 폰트, Lucide 아이콘, 라이트/다크 모드, 반응형(4/3/2/1열)

---

## 1. 주요 기능

| 구분 | 기능 |
|---|---|
| 현황 | 전체 웹앱 수 · 즐겨찾기 수 · 개발 중 웹앱 수 자동 집계 |
| 검색/필터 | 이름·설명 검색, 카테고리 필터, 즐겨찾기만 보기 |
| 정렬 | 사용자 지정 순(드래그 앤 드롭) · 최근 실행 순 · 이름 순 · 최근 등록 순 — 즐겨찾기는 항상 위 |
| 카드 | 아이콘·색상, 이름, 설명, 카테고리, 상태(개발 중/운영 중/보관), 별표, ⋮ 메뉴(수정/URL 복사/삭제), 열기(새 탭) |
| 등록/수정 | 팝업에서 이름·URL·설명·카테고리·아이콘·색상·상태·즐겨찾기 입력, URL 유효성 검사(http/https만 허용) |
| 카테고리 | 환경설정에서 추가 · 이름 변경 · 삭제 · 순서 변경(삭제 시 소속 웹앱은 '미분류'로 이동) |
| 백업 | JSON 내보내기 / 가져오기(추가 또는 전체 교체) |
| 계정 | 이메일+비밀번호 로그인(공개 회원가입 없음), 로그인 유지, 로그아웃, 비밀번호 재설정 메일 |
| 동기화 | Supabase 실시간(Realtime) 구독 + 탭으로 돌아올 때 자동 새로고침 |
| 기타 | 삭제 전 확인 팝업, 다크모드 설정 동기화, 스마트폰 홈 화면에 추가 가능(manifest) |

처음 로그인하면 테스트용 카드 3개(URL 없음)와 기본 카테고리(회사 업무/개인/기타)가 자동으로 만들어집니다.
테스트 카드는 ⋮ > 수정에서 실제 정보로 바꾸거나 삭제하세요.

---

## 2. 폴더 구조

```
my-workspace/
├── index.html              # 화면 전체 (로그인 · 대시보드 · 팝업)
├── css/styles.css          # 디자인 (라이트/다크 변수, 반응형)
├── js/config.js            # Supabase 공개 연결 정보 (URL + publishable/anon 키)
├── js/store.js             # 데이터 계층 (SupabaseStore / DemoStore)
├── js/app.js               # 화면 동작 (렌더링, 등록/수정/삭제, 드래그, 백업 …)
├── supabase/schema.sql     # DB 테이블 · RLS 정책 · 트리거 (SQL Editor 에서 1회 실행)
├── supabase/hygiene.sql    # 지적 이력 검색용 표 · RLS (기록용)
├── search/                 # 위생점검 지적 이력 검색 (아래 '9. 지적 이력 검색')
├── stores/                 # 점포 정보 (아래 '10. 점포 정보')
├── supabase/stores.sql     # 점포 정보 표 · RLS (기록용)
├── notices/                # 팀 공지 (아래 '11. 팀 공지')
├── favicon.svg, manifest.webmanifest
├── .nojekyll               # GitHub Pages 가 파일을 그대로 서비스하도록
└── README.md
```

---

## 3. 처음 설정하기 (사용자가 직접 할 일)

### 3-1. Supabase 프로젝트 만들기
1. https://supabase.com 에 로그인 → **New project**
2. 이름(예: `my-workspace`), DB 비밀번호(안전한 곳에 보관), 지역 **Northeast Asia (Seoul)** 선택 → Free 플랜으로 생성
3. 생성이 끝날 때까지 1~2분 기다립니다.

### 3-2. 데이터베이스 만들기
1. 왼쪽 메뉴 **SQL Editor** → **New query**
2. 이 저장소의 `supabase/schema.sql` 내용을 전부 붙여 넣고 **Run**
3. **Table Editor** 에 `apps`, `categories`, `user_settings` 3개 테이블이 생겼는지 확인
4. **Authentication > Policies** 에서 세 테이블 모두 *RLS enabled* 와 정책 1개씩 있는지 확인

### 3-3. 공개 회원가입 막고, 내 계정 만들기
1. **Authentication > Sign In / Providers** (또는 *Providers > Email*)
   - **Allow new users to sign up** → **끄기** (공개 회원가입 차단)
   - Email 로그인은 켜 둡니다.
2. **Authentication > Users > Add user > Create new user**
   - 내 이메일, 비밀번호(8자 이상 권장) 입력
   - **Auto Confirm User** 체크 → Create

> 이렇게 하면 내가 직접 만든 계정 외에는 아무도 가입·로그인할 수 없습니다.

### 3-4. 연결 정보 넣기
1. **Project Settings > API Keys**(또는 *Data API*)에서 복사
   - **Project URL** : `https://xxxx.supabase.co`
   - **Publishable key** (`sb_publishable_…`) — 없으면 *Legacy API keys* 의 **anon public** 키
2. `js/config.js` 에 붙여 넣기
   ```js
   window.MW_CONFIG = {
     SUPABASE_URL: 'https://xxxx.supabase.co',
     SUPABASE_ANON_KEY: 'sb_publishable_xxxxxxxx',
   };
   ```
   > ⛔ **secret / service_role 키는 절대 넣지 마세요.** 화면에서 입력할 때도 자동으로 거부됩니다.
   >
   > publishable(anon) 키는 원래 브라우저에 공개되도록 만든 키입니다. 데이터는 RLS 정책으로 보호되므로,
   > 로그인하지 않은 사람은 이 키를 알아도 아무 데이터도 볼 수 없습니다.
   >
   > config.js 를 비워 두고 싶다면, 첫 접속 때 화면에 입력해도 됩니다(그 브라우저에만 저장, 기기마다 1회 입력).

### 3-5. 비밀번호 재설정 메일용 주소 등록 (선택)
**Authentication > URL Configuration**
- **Site URL** : `https://pinkmarble91.github.io/My-Workplace/`
- **Redirect URLs** 에도 같은 주소 추가 (로컬 테스트용 `http://localhost:8000/` 도 추가 가능)

---

## 4. 로컬에서 실행하기

빌드 과정이 없으므로 아무 정적 서버로 열면 됩니다. (`index.html` 을 더블클릭하면 일부 기능이 막힐 수 있으니 서버 사용)

```bash
cd my-workspace
python3 -m http.server 8000
```
브라우저에서 http://localhost:8000 접속.

- **체험(데모) 모드**: http://localhost:8000/?demo=1
  Supabase 없이 아무 이메일/비밀번호로 들어가 화면을 써 볼 수 있습니다. 데이터는 그 브라우저(localStorage)에만 저장됩니다.

---

## 5. GitHub Pages 배포

> GitHub 무료 계정에서 Pages 는 **공개(Public) 저장소**에서만 동작합니다.
> 이 저장소에는 비밀정보가 없고(웹앱 목록·URL은 모두 Supabase에 저장), 로그인 전에는 데이터가 전혀 보이지 않으므로 공개해도 안전합니다.
> 저장소를 비공개로 유지하려면 GitHub Pro 가 필요합니다.

1. GitHub 저장소 → **Settings > General > Danger Zone > Change visibility → Public**
2. **Settings > Pages**
   - Source: **Deploy from a branch**
   - Branch: **main** / **/(root)** → Save
3. 1~2분 뒤 상단에 주소가 표시됩니다: `https://pinkmarble91.github.io/My-Workplace/`
4. 이 주소를 회사 PC · 개인 PC 즐겨찾기, 스마트폰 홈 화면(공유 > 홈 화면에 추가)에 등록

이후에는 `main` 브랜치에 push 할 때마다 자동으로 다시 배포됩니다.

---

## 6. 데이터베이스 구조

### `categories` — 카테고리
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid → auth.users | 소유자 (기본값 `auth.uid()`) |
| name | text (1~30자) | 사용자별로 중복 불가 |
| sort_order | int | 표시 순서 |
| created_at | timestamptz | |

### `apps` — 웹앱
| 컬럼 | 타입 | 설명 |
|---|---|---|
| id | uuid PK | |
| user_id | uuid → auth.users | 소유자 |
| name | text (1~60자) | 웹앱 이름 |
| url | text, null 허용 | `http(s)://` 만 허용 (DB 제약조건) |
| description | text (≤300자) | 설명 |
| category_id | uuid → categories | 카테고리 삭제 시 `null`(미분류) |
| icon | text | Lucide 아이콘 이름 (예: `chart-line`) |
| color | text | `#RRGGBB` |
| status | text | `dev`(개발 중) / `live`(운영 중) / `archived`(보관) |
| favorite | boolean | 즐겨찾기 |
| sort_order | int | 사용자 지정 순서 |
| open_count | int | 실행 횟수 |
| last_opened_at | timestamptz | 마지막 실행 시각 (최근 실행 순 정렬) |
| links | jsonb | 여러 링크 `[{label, url}]` (최대 10개). 2개 이상일 때만 사용, 카드에 이름별 버튼으로 표시. 1개면 `[]` 이고 `url` 사용 |
| created_at / updated_at | timestamptz | updated_at 은 트리거로 자동 갱신 |

### `user_settings` — 사용자 설정
| 컬럼 | 타입 | 설명 |
|---|---|---|
| user_id | uuid PK | |
| theme | text | `light` / `dark` / `system` |
| sort_mode | text | `custom` / `recent` / `name` / `created` |
| seeded | boolean | 테스트 카드 생성 여부 |

### 보안 (RLS)
- 세 테이블 모두 **Row Level Security 활성화**
- 정책: `authenticated` 역할이며 `auth.uid() = user_id` 인 행만 **조회·등록·수정·삭제** 가능
- `anon`(로그인 전) 역할은 테이블 권한 자체를 회수 → 로그인 전에는 어떤 데이터도 조회 불가
- 다른 사용자의 카테고리를 내 웹앱에 연결하지 못하도록 트리거로 검사
- Realtime 도 RLS 가 적용되어 본인 데이터 변경만 전달됨

### JSON 백업 형식
```json
{
  "app": "MY WORKSPACE",
  "version": 1,
  "exported_at": "2026-12-02T00:00:00.000Z",
  "categories": [{ "name": "회사 업무", "sort_order": 0 }],
  "apps": [{
    "name": "…", "url": "https://…", "description": "…", "category": "회사 업무",
    "icon": "chart-line", "color": "#4056D6", "status": "live", "favorite": true,
    "sort_order": 0, "open_count": 3, "last_opened_at": null, "created_at": "…"
  }]
}
```
가져오기 시 이름이 없거나 URL 형식이 잘못된 항목은 정리(제외 또는 URL 비움)됩니다.
⚠️ 백업 파일에는 실제 URL이 들어 있으므로 **저장소에 올리지 마세요** (`.gitignore` 에 `my-workspace-*.json` 등록됨).

---

## 7. 보안 체크리스트

- [x] 프론트엔드에는 publishable(anon) 키만 사용 — secret/service_role 키 입력 시 자동 차단
- [x] 모든 테이블 RLS 적용, 본인 데이터만 접근
- [x] 로그인 전에는 웹앱 목록·URL 을 불러오지 않음 (화면에도 없음)
- [x] 공개 회원가입 비활성화 (3-3 단계)
- [x] 실제 회사 URL 은 소스코드가 아닌 Supabase DB 에만 저장
- [x] 사용자 입력은 모두 텍스트로 출력(XSS 방지), URL 은 `http/https` 만 허용(`javascript:` 차단)
- [x] 새 탭 열기에 `rel="noopener noreferrer"`, 페이지에 `noindex`(검색엔진 노출 방지)
- [ ] (권장) Supabase **Authentication > Attack Protection** 에서 비밀번호 최소 길이·유출 비밀번호 차단 설정
- [ ] (권장) Supabase **Advisors > Security Advisor** 를 열어 경고가 없는지 확인

---

## 8. 유지보수

### 웹앱 추가·수정
코드를 고칠 필요 없이 화면에서 **+ 웹앱 추가** / 카드 ⋮ > **수정** 으로 관리합니다.

### 아이콘 종류 늘리기
`js/app.js` 맨 위 `ICONS` 배열에 [Lucide](https://lucide.dev/icons) 아이콘 이름(케밥 표기, 예: `notebook-pen`)을 추가합니다.
색상 기본 목록은 `COLORS` 배열입니다.

### 디자인 바꾸기
`css/styles.css` 맨 위 `:root`(라이트)와 `[data-theme="dark"]`(다크) 변수만 바꾸면 전체에 반영됩니다.
카드 열 수 기준: 1280px 이상 4열 / 960px 이상 3열 / 600px 이상 2열 / 그 미만 1열.

### 수정 후 배포할 때 (캐시)
`index.html` 하단·상단의 `css/styles.css?v=4`, `js/*.js?v=4` 숫자를 하나 올려서 push 하면
사용자가 ↻ 새로고침 버튼(또는 F5)만 눌러도 바로 새 버전이 적용됩니다.

### 라이브러리 버전
`index.html` 하단에서 버전을 고정해 사용합니다 (`@supabase/supabase-js@2.120.0`, `lucide@1.86.0`, `sortablejs@1.15.7`, Pretendard `v1.3.9`).
올릴 때는 버전 숫자만 바꾸고 데모 모드(`?demo=1`)와 실제 로그인으로 확인하세요.

### DB 구조 변경
`supabase/schema.sql` 을 수정하고 SQL Editor 에서 변경 부분을 실행합니다. 새 테이블에는 반드시 RLS 와 `user_id` 정책을 함께 추가하세요.

### 정기 백업
환경설정 > **JSON 내보내기** 를 가끔 눌러 PC에 보관하세요.
Supabase 무료 플랜은 **7일간 활동이 없으면 프로젝트가 일시 중지**됩니다. 중지되면 Supabase 대시보드에서 *Restore* 버튼으로 다시 켤 수 있고, 데이터는 유지됩니다.

### 문제 해결
| 증상 | 확인할 것 |
|---|---|
| "라이브러리를 불러오지 못했습니다" | 회사 방화벽이 `cdn.jsdelivr.net` 을 막는지 확인 |
| 로그인 시 "이메일 또는 비밀번호가 올바르지 않습니다" | Supabase Users 에 계정이 있고 Confirmed 인지 |
| 로그인은 되는데 목록 저장 실패 | `schema.sql` 을 실행했는지, RLS 정책이 있는지 |
| 다른 기기에 바로 반영 안 됨 | 탭을 다시 열면 새로고침됨. Database > Publications 에서 `supabase_realtime` 에 apps/categories 포함 여부 |
| 연결 정보를 잘못 입력함 | 브라우저 개발자도구 > Application > Local Storage 에서 `mw-config` 삭제 후 새로고침 |

---

## 9. 지적 이력 검색 (`search/`)

주소: `https://pinkmarble91.github.io/My-Workplace/search/` — 점검 때 같은 문제를 팀원들이 **어느 항목에 어떤 말로** 적었는지 찾아 복사하는 개인용 화면.

- 워크스페이스 카드 '지적 이력 검색'(회사 업무)으로 들어감. **워크스페이스 안 주소(같은 사이트·같은 폴더 아래) 카드는 같은 화면에서 열림**
  (홈 화면 앱에서 사파리로 튀어나가지 않게, 버튼 아이콘 →). 바깥 주소 카드는 지금처럼 새 탭(↗). 검색 화면 왼쪽 위 [워크스페이스]로 돌아옴.

- 워크스페이스와 **같은 로그인**(같은 Supabase · `mw-auth`)을 씀. 로그인 안 했으면 "워크스페이스에서 로그인" 안내.
- 자료: Supabase 표 `hyg_findings`(지적) · `hyg_checklist_items`(점검표 번호표 69개) · `hyg_sync`(최종 업데이트) · 보기 `hyg_inspectors`.
  **RLS로 내 계정만 읽기**, 로그아웃·다른 계정은 0건, 화면에서는 쓰기 없음. 구조는 `supabase/hygiene.sql`.
- 검색: 띄어쓰기 무시 · 부분 일치 · 여러 단어는 모두 포함(AND), 300ms 뒤 자동 검색. 필터 두 줄: 기간(기본 2년) · 브랜드 · 점검자 / 복수 · 항목 (브랜드·점검자는 고르면 값만 표시).
  브랜드 = 엑셀 '브랜드' 칸(`hyg_findings.brand`, 목록은 보기 `hyg_brands`).
  점검자 칩은 혼자 점검한 사람만, **복수** 칩은 합동 점검 조합(이름에 쉼표)만 — 둘은 같은 칸을 걸러서 하나만 고름.
  항목 창 맨 위 **등급**(MA·MI·CR): MA/MI는 위생관리 항목만, CR은 법규만 남김. 카드에 MA(빨강)/MI 표시.
- 결과: 지적 내용(검색어 노란색) / 항목 · 점검자 · 날짜 · 점포 · 귀책(법규 CR만, 빨간 글자, '#' 뺌 — 12/20), [복사] · [자세히](같은 점검의 다른 지적 포함), 50건씩 더 보기.
- 테마는 워크스페이스 설정(라이트/다크/시스템)을 따름.
- 자료 수집: 회사 PC 엣지 확장 프로그램이 업무시간에 1시간마다 '점검 결과 조회' 최근 7일 엑셀(점검결과상세)을 받고,
  collect 자동 등록 탭(`/agent/`)이 읽어 Supabase 함수 `hyg_import`로 보냄(publishable 키 + 열쇠, 열쇠는 지문만 `hyg_import_keys`에).
  점검 단위로 맞춤(추가·고침·지움), 보낼 때마다 `hyg_sync`에 기록. 사람 이름은 점검자만.
- 경고: 마지막 기록이 실패이거나, 주말 빼고 24시간 넘게 성공이 없으면 맨 위에 빨간 띠 + '최종 업데이트' 빨간 글자.
- **내 점검 확인** 탭(주소 끝 `#me`로 바로 열림): 처음 한 번 본인(점검자)을 고르면 이 휴대폰에 기억.
  최근 2주(또는 1달) 내 지적을 함수 `hyg_my_check`(읽기만. SECURITY DEFINER지만 첫 줄에서 등록 계정만 통과 — RLS를 거치면 색인을 못 타 27초로 시간 초과)로 다른 점검자 기록과 비교해
  ① **항목 확인**: 비슷한 지적(문장 유사도 상위 30건)의 절반 이상이 다른 한 항목이고 내 항목은 20% 이하일 때
  ② **오타 의심**: 전체 지적에서 2번 이하 나온 낱말이, 30배 이상 자주 쓰는 같은 길이 낱말과 글자 1개(자모 1개)만 다를 때.
     + (12/17) 낱말 속 **두 글자**: 2번 이하 나온 두 글자가, 그 두 글자로 시작하는 낱말이 100개 이상(50배 이상)인 두 글자와 자모 1개만 다를 때
     (예: '개별표장된' → '개별포장된' — 붙여 쓴 낱말은 통째로 비교할 짝이 없어서). 최근 2달 내 지적 102건 중 2건(1건은 피자조리처럼 오타 아님). 1달 약 4.4초.
  [비슷한 지적 보기] · [이 항목 지적 보기](검색 탭으로) · 오타 [아니에요](이 휴대폰에 기억해 다시 안 보임). 결과는 10분 동안 다시 씀.
  2주·1달 모두 약 2~3초. AI 아님 — 추정이니 판단은 직접.
- **점검 엑셀·자료·로그는 저장소에 올리지 않음**(`.gitignore`).

---

## 10. 점포 정보 (`stores/`)

주소: `https://pinkmarble91.github.io/My-Workplace/stores/` — 회사에서 공유받는 점포 관련 엑셀(환경개선 · 점포개발 · 휴점관리 …)을 한 곳에서 보는 개인용 화면.

- 워크스페이스 카드 '점포 정보'(회사 업무)로 들어감. 지적 이력 검색과 **같은 로그인**, 테마도 워크스페이스 설정을 따름.
- 자료 넣기: [자료 넣기] 탭 → 종류·기준일 고르기 → 엑셀에서 **머리글 줄부터** 복사해 붙여넣기 → 미리보기 → [저장].
  같은 종류는 새 자료로 통째로 바뀜. 엑셀 칸 안 줄바꿈(따옴표로 감싸져 복사됨)도 읽음.
  회사 엑셀은 DRM이 걸려 있어 파일 업로드 대신 붙여넣기로 받음.
- 자료: Supabase 표 `store_sheets` (종류마다 머리글 + 줄 1벌, JSON). **RLS로 내 계정만 읽기·쓰기**. 구조는 `supabase/stores.sql`.
- **환경개선** 탭: 사업부 · 검색(점포명·팀·SV·코드) / 요약(전체 · 이번 주 · 다음 주 · 빈칸·오류) / 이번 주·다음 주 시행 /
  일정 몰림(오늘 이후 같은 SV가 같은 주 2건 이상, 하루 4건 이상인 날) / 월별×유형, 월별×사업부 건수 / 확인이 필요한 자료 / 전체 목록.
  - 열은 머리글 이름으로 찾음(띄어쓰기 무시): 구분 · 사업부 · 팀 · 담당SV · 기존코드(5자리) · 점포코드 · 대표코드 · 점포명 · 환경개선구분 · 환경개선중복 · 시행月 · 시행日 · 날짜 · 기안日 · 카페전환 · 기존평수 · 평수.
    머리글 없이 붙여넣어도 열이 15~17개면 이 순서로 읽음.
  - 날짜는 '날짜' 칸(YY-MM-DD) → 없으면 구분 앞 두 자리(연도) + 시행月·日. 주는 월요일 시작.
  - 확인 필요: 빈칸·오류(기존평수 빈칸, 이전·확장인데 평수 빈칸, 날짜 못 읽음)는 숫자에 셈.
    '참고'(구분이 '실적'인데 시행 전, 기존코드가 5자리 아님)는 숫자에 안 셈 — 연도 표시·점주교체 새 코드일 수 있어 사용자 확인 전.
- **점포개발 · 휴점관리** 탭: 아직 전용 화면 없음. 자료를 넣으면 검색되는 표로 보이고, 구조를 본 뒤 요약·경고 화면을 만듦.
  여러 파일은 **대표코드**로 묶을 예정(환경개선의 기존코드는 점주교체 건에 7자리가 섞여 있음).
- **회사 엑셀·붙여넣은 자료는 저장소에 올리지 않음**(코드에는 머리글 이름만).

---

## 11. 팀 공지 (`notices/`)

주소: `https://pinkmarble91.github.io/My-Workplace/notices/` — 사내 메신저 대화방 글을 붙여넣어 **내가 챙길 날짜**와 **공지(기획점검 등) 검색**을 한 곳에서 보는 개인용 화면.

- 워크스페이스 카드 '팀 공지'(회사 업무)로 들어감. 지적 이력 검색·점포 정보와 **같은 로그인**, 테마도 워크스페이스 설정을 따름.
- 자료 넣기: [자료 넣기] 탭 → 대화방 이름 → 메신저에서 Ctrl+A·Ctrl+C 한 글을 붙여넣기 → 미리보기(새 글 수) → [저장].
  이미 넣은 글(방·날짜·시각·작성자·본문이 같은 글)은 건너뛰므로 매번 통째로 붙여도 됨. 반응 수가 늘면 그것만 바꿈. 방별 [지우기].
- 읽는 모양: 날짜 줄(`2026년 12월 1일 화요일`) · 작성자 줄(끝에 보이지 않는 U+3164, 또는 `이름 팀장`) · 본문 · 시각 줄(`17:20`) = 메시지 끝.
  작성자 줄 두 번 + 한 줄 글 = 답장(인용), 반응(`👍5` 또는 `✔️`⏎`13`), 첨부(`xlsx`⏎파일명⏎`19KB`), 사진(`다운로드 파일열기 미리보기`),
  시각 줄 뒤 링크 미리보기 카드(제목·설명·도메인)는 뺌. 작성자 줄 없는 글 = '나'. 삭제 글·화상회의 알림·사진만 있는 글은 따로 표시.
- **챙길 일** 탭: 글 속 날짜를 찾아 지남·미확인 / 오늘 / 이번 주 / 다음 주 / 그 뒤, D-day · 마감(까지·바랍니다 …)·일정·이후 배지, ☐ 확인(다른 기기에도 저장).
  - 찾는 날짜: `12/23`, `12/2(수) ~ 12/11(금)`, `12/23~24`, `23~24일`, `12월 3일`, `24일`, `2026.12.08`, 내일·명일·모레·금일·오늘·지금 바로,
    다음주(차주)·이번주 ○요일, 매주 ○요일(다음 차례), 12월 내·중·말, 시각 `9:30`·`오전 10시`·`퇴근 전`. 글쓴 날보다 앞선 날짜는 지난 언급이라 뺌.
  - `○일부터 △일까지` = 기간 하나, 한 줄에 '변경' + 날짜 2개면 마지막 날짜만. 답장에 '변경·취소·연기·미뤄'가 있으면 원글의 날짜는 뺌(검색에서 '변경됨').
  - 대관점검 보고·인사·대답 글의 날짜는 안 셈. 규칙으로 찾은 **추정(AI 아님)** — 원문 확인.
- **공지·검색** 탭: 기본은 공지(`[공지]`처럼 대괄호로 시작, 팀장 글, 첫 줄에 '공지', 공백 빼고 100자 이상인 긴 글)만 최신순 / 모든 글. 띄어쓰기 무시·여러 단어 AND 검색(노란 강조),
  주제 칩(기획점검 · 체크리스트·기준 · 대관점검 · 근태·비용 · 전표·결재 · 회의·일정 · 교육 · 안전 — 낱말 규칙, `TOPICS`).
- 자료: 표 `store_sheets`(점포 정보와 같은 표, 구조 변경 없음)의 kind `notice`(메시지 한 줄 = id·방·날짜·시각·작성자·답장·인용·본문·첨부·사진·반응·종류)와
  `notice_done`(확인한 일). **RLS로 내 계정만 읽기·쓰기**.
- **대화 내용·이름은 저장소에 올리지 않음**(코드에는 규칙만, 시험은 가상 대화로).

