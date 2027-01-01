/* Promoção por tempo limitado: faixa com cronômetro (vitrine e página do produto).
   Os preços com desconto vêm prontos do servidor; aqui só aparece a faixa e a contagem. */
(function () {
  var off = 0, fim = 0, info = null, timer = null, el = null;
  var pad = function (n) { return String(n).padStart(2, '0'); };

  function css() {
    if (document.getElementById('promo-css')) return;
    var st = document.createElement('style');
    st.id = 'promo-css';
    st.textContent =
      '.tb-promo{display:none;width:100%;align-items:center;justify-content:center;gap:.55rem;padding:0 .8rem;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
      '.topbar.promo{background:linear-gradient(90deg,#8f2b4f,#c2456f);color:#fff;justify-content:center}' +
      '.topbar.promo .tb-track,.topbar.promo .tb-static{display:none!important}' +
      '.topbar.promo .tb-promo{display:flex}' +
      '.tb-promo b{font-weight:600;letter-spacing:.14em}' +
      '.tb-promo .pm-t{font-variant-numeric:tabular-nums;background:rgba(255,255,255,.18);border-radius:4px;padding:2px 7px;letter-spacing:.08em}' +
      '.promo-solo{display:flex;align-items:center;justify-content:center;gap:.6rem;padding:9px 12px;background:linear-gradient(90deg,#8f2b4f,#c2456f);color:#fff;font:500 .72rem/1.2 Jost,system-ui,sans-serif;letter-spacing:.12em;text-transform:uppercase;text-align:center;flex-wrap:wrap}' +
      '.promo-solo .pm-t{font-variant-numeric:tabular-nums;background:rgba(255,255,255,.18);border-radius:4px;padding:2px 7px}' +
      '@media(max-width:560px){.tb-promo{font-size:.6rem;gap:.35rem;letter-spacing:.06em}.promo-solo{font-size:.62rem;letter-spacing:.06em}}';
    document.head.appendChild(st);
  }

  function quando() {
    var d = new Date(fim), h = new Date(fim - 0);
    var hoje = new Date(Date.now() + off);
    var mesmo = d.toDateString() === hoje.toDateString();
    var hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
    return mesmo ? 'hoje às ' + hm : pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + ' às ' + hm;
  }
  function cont(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var d = Math.floor(s / 86400); s -= d * 86400;
    var h = Math.floor(s / 3600); s -= h * 3600;
    var m = Math.floor(s / 60); s -= m * 60;
    return (d ? d + 'd ' : '') + pad(h) + ':' + pad(m) + ':' + pad(s);
  }
  function montar() {
    var pct = String(info.percentual).replace('.', ',');
    var rot = info.rotulo ? ' ' + info.rotulo : ' de desconto';
    return '<b>' + pct + '% OFF</b><span>' + rot.replace(/</g, '&lt;') + ' · termina ' + quando() + '</span><span class="pm-t" data-pm-t></span>';
  }
  function garantirElemento() {
    css();
    var top = document.getElementById('topbar');
    if (top) {
      var box = top.querySelector('.tb-promo');
      if (!box) { box = document.createElement('div'); box.className = 'tb-promo'; box.setAttribute('role', 'timer'); top.appendChild(box); }
      top.classList.add('promo');
      el = box;
    } else {
      var solo = document.getElementById('promoSolo');
      if (!solo) { solo = document.createElement('div'); solo.id = 'promoSolo'; solo.className = 'promo-solo'; solo.setAttribute('role', 'timer'); document.body.insertBefore(solo, document.body.firstChild); }
      el = solo;
    }
    el.innerHTML = montar();
  }
  function desligar(disparar) {
    if (timer) { clearInterval(timer); timer = null; }
    var top = document.getElementById('topbar');
    if (top) top.classList.remove('promo');
    var solo = document.getElementById('promoSolo');
    if (solo) solo.remove();
    el = null;
    if (disparar) document.dispatchEvent(new Event('nimari:promo-fim'));
  }
  function tick() {
    var resta = fim - (Date.now() + off);
    if (resta <= 0) { desligar(true); return; }
    var t = el && el.querySelector('[data-pm-t]');
    if (t) t.textContent = cont(resta);
  }
  function ligar() {
    garantirElemento();
    tick();
    if (timer) clearInterval(timer);
    timer = setInterval(tick, 1000);
  }
  function carregar() {
    fetch('/api/promocao', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : { ativa: false }; })
      .then(function (d) {
        if (!d || !d.ativa) { desligar(false); return; }
        off = Number(d.agora) - Date.now();
        fim = Number(d.fim);
        info = d;
        ligar();
      })
      .catch(function () { /* sem faixa se a API falhar */ });
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) carregar(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', carregar); else carregar();
})();
