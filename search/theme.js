/* 화면 깜빡임 방지: 워크스페이스에서 고른 테마(라이트/다크/시스템)를 가장 먼저 적용 */
(function () {
  var mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  function apply() {
    var t = 'system';
    try { t = localStorage.getItem('mw-theme') || 'system'; } catch (e) {}
    var dark = t === 'dark' || (t === 'system' && mq && mq.matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#0F1117' : '#F5F6F9');
  }
  apply();
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  window.addEventListener('pageshow', apply);
  document.addEventListener('DOMContentLoaded', apply);
})();
