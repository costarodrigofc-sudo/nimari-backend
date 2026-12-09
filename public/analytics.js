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
      '#ckBanner{position:fixed;left:16px;bottom:16px;z-index:2000;max-width:400px;background:#fff;color:#2D2D2D;border:1px solid rgba(212,184,176,.7);border-radius:14px;box-shadow:0 14px 40px rgba(45,45,45,.16);padding:16px 18px;font-family:"Jost",system-ui,sans-serif;font-size:.84rem;line-height:1.5;animation:ckIn .4s ease}' +
      '#ckBanner p{margin:0 0 12px}#ckBanner a{color:#2D2D2D;text-decoration:underline}' +
      '#ckBanner .ck-b{display:flex;gap:8px}' +
      '#ckBanner button{flex:1;padding:10px 14px;border-radius:999px;font:500 .72rem "Jost",system-ui,sans-serif;letter-spacing:.1em;text-transform:uppercase;cursor:pointer;border:1px solid #2D2D2D;background:#fff;color:#2D2D2D}' +
      '#ckBanner button.ck-ok{background:#2D2D2D;color:#fff}' +
      '@keyframes ckIn{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}' +
      '@media(max-width:520px){#ckBanner{left:10px;right:10px;bottom:10px;max-width:none}}' +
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
      '<p>Usamos cookies de estatística (Google Analytics) para entender como o site é usado e melhorá-lo. Você escolhe se aceita. ' +
      '<a href="/privacidade">Política de privacidade</a></p>' +
      '<div class="ck-b"><button type="button" class="ck-no">Recusar</button><button type="button" class="ck-ok">Aceitar</button></div>';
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
