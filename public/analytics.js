/* NIMARI — Google Analytics 4 com aviso de cookies (LGPD).
   O Analytics só é carregado depois que o visitante clica em "Aceitar". */
(function () {
  'use strict';
  var GA_ID = 'G-KKZGZ32VXR';
  var KEY = 'nimari_cookies_v1';
  var carregado = false;

  window.dataLayer = window.dataLayer || [];
  function gtag() { window.dataLayer.push(arguments); }

  function lerEscolha() { try { return localStorage.getItem(KEY); } catch (_) { return null; } }
  function guardar(v) { try { localStorage.setItem(KEY, v); } catch (_) { /* sem armazenamento */ } }

  function carregarAnalytics() {
    if (carregado) return;
    carregado = true;
    window['ga-disable-' + GA_ID] = false;
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + encodeURIComponent(GA_ID);
    document.head.appendChild(s);
    gtag('js', new Date());
    gtag('config', GA_ID, { allow_google_signals: false, allow_ad_personalization_signals: false });
  }

  function apagarCookiesGA() {
    window['ga-disable-' + GA_ID] = true;
    var host = location.hostname, partes = host.split('.');
    var dominios = ['', host, '.' + host];
    if (partes.length > 2) dominios.push('.' + partes.slice(-3).join('.'));
    document.cookie.split(';').forEach(function (c) {
      var nome = c.split('=')[0].trim();
      if (nome === '_ga' || nome.indexOf('_ga_') === 0 || nome === '_gid') {
        dominios.forEach(function (d) {
          document.cookie = nome + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + (d ? '; domain=' + d : '');
        });
      }
    });
  }

  /* ── aviso ── */
  function css() {
    if (document.getElementById('ckStyle')) return;
    var st = document.createElement('style');
    st.id = 'ckStyle';
    st.textContent =
      '#ckBanner{position:fixed;left:0;right:0;bottom:0;z-index:2000;background:#2D2D2D;color:#fff;padding:12px 18px calc(12px + env(safe-area-inset-bottom));display:flex;align-items:center;justify-content:center;gap:16px;flex-wrap:wrap;font:400 .84rem/1.45 "Jost",system-ui,sans-serif;box-shadow:0 -6px 24px rgba(0,0,0,.18);animation:ckIn .4s ease both}' +
      '#ckBanner p{margin:0;max-width:640px}#ckBanner a{color:#fff;text-decoration:underline}' +
      '#ckBanner .ck-b{display:flex;gap:8px;align-items:center}' +
      '#ckBanner button{padding:9px 20px;border-radius:999px;font:500 .72rem "Jost",system-ui,sans-serif;letter-spacing:.1em;text-transform:uppercase;cursor:pointer;border:1px solid #fff;background:transparent;color:#fff;white-space:nowrap}' +
      '#ckBanner button.ck-ok{background:#fff;color:#2D2D2D}' +
      '#ckBanner .ck-info{flex:1 1 100%;display:flex;align-items:center;justify-content:center;gap:14px;flex-wrap:wrap;padding-top:10px;border-top:1px solid rgba(255,255,255,.2);font-size:.50rem;opacity:.95}#ckBanner .ck-info[hidden]{display:none}#ckBanner .ck-info span{max-width:560px}#ckBanner button.ck-no{padding:4px 8px;font-size:.65rem;text-transform:lowercase}' +      '@keyframes ckIn{from{opacity:0;transform:translateY(100%)}to{opacity:1;transform:none}}' +
      '@media(max-width:600px){#ckBanner{justify-content:space-between;gap:10px;padding-top:10px;padding-bottom:calc(10px + env(safe-area-inset-bottom));font-size:.78rem}#ckBanner p{flex:1 1 100%}#ckBanner .ck-b{width:100%;justify-content:flex-end}#ckBanner .ck-info{justify-content:flex-start}}' +
      '@media(prefers-reduced-motion:reduce){#ckBanner{animation:none}}';
    document.head.appendChild(st);
  }

  function fecharAviso() { var b = document.getElementById('ckBanner'); if (b) b.remove(); }

  function mostrarAviso() {
    if (document.getElementById('ckBanner')) return;
    css();
    var b = document.createElement('div');
    b.id = 'ckBanner';
    b.setAttribute('role', 'dialog');
    b.setAttribute('aria-label', 'Aviso de cookies');
    b.innerHTML =
      '<p>Usamos <strong>cookies de estatística</strong> para melhorar a sua experiência de compra. ' +
      '<a href="#" class="ck-more" aria-expanded="false">Saiba mais</a></p>' +
      '<div class="ck-b"><button type="button" class="ck-ok">Entendi</button></div>' +
      '<div class="ck-info" hidden><span>Usamos o Google Analytics para saber quais páginas e produtos são mais vistos, sem identificar você. ' +
      'Se preferir, você pode recusar. <a href="/privacidade">Política de privacidade</a></span>' +
      '<button type="button" class="ck-no">Recusar cookies</button></div>';
    b.querySelector('.ck-more').onclick = function (e) {
      e.preventDefault();
      var info = b.querySelector('.ck-info'), abrir = info.hasAttribute('hidden');
      if (abrir) info.removeAttribute('hidden'); else info.setAttribute('hidden', '');
      this.setAttribute('aria-expanded', abrir ? 'true' : 'false');
    };
    b.querySelector('.ck-ok').onclick = function () { guardar('granted'); fecharAviso(); carregarAnalytics(); };
    b.querySelector('.ck-no').onclick = function () { guardar('denied'); fecharAviso(); apagarCookiesGA(); };
    document.body.appendChild(b);
  }

  /* ── API para o site ── */
  window.nimariCookies = mostrarAviso; // link "Preferências de cookies" do rodapé
  window.nimariTrack = function (nome, params) {
    if (carregado && lerEscolha() === 'granted') gtag('event', nome, params || {});
  };

  function iniciar() {
    var e = lerEscolha();
    if (e === 'granted') carregarAnalytics();
    else if (e !== 'denied') mostrarAviso();
  }
  if (document.body) iniciar(); else document.addEventListener('DOMContentLoaded', iniciar);
})();
