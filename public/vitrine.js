/* NIMARI — vitrine.js: atalhos de categoria, filtros no celular e destaques do topo */
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const brl = (n) => (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const slugify = (t) =>
    String(t || 'produto').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'produto';
  const GRUPOS = [['cosmeticos', 'Cosméticos', 'Cosméticos'], ['confeccao', 'Moda Íntima', 'Moda Íntima & Confecção'], ['kit', 'Kits', 'Kits']];

  /* ── atalho das categorias da página ── */
  window.irParaCategoria = function (cat, label) {
    if (window.setFilter) window.setFilter(cat, 'all', label);
    const alvo = $('colecao');
    if (alvo) alvo.scrollIntoView({ behavior: 'smooth' });
  };

  /* ── filtros em "chips" (celular) ── */
  function subItens() {
    return [...document.querySelectorAll('.sidebar-sub-item')].map((el) => {
      const m = String(el.getAttribute('onclick') || '').match(/setFilter\('([^']*)','([^']*)','([^']*)'\)/);
      return m ? { cat: m[1], sub: m[2], label: m[3], nome: el.childNodes[0].textContent.trim() } : null;
    }).filter(Boolean);
  }
  function renderChips() {
    const box = $('catChips');
    if (!box || !window.state) return;
    const st = window.state;
    const subs = subItens();
    const row1 = [`<button type="button" class="chip ${st.filterCat === 'all' ? 'on' : ''}" data-c="all">Todos</button>`]
      .concat(GRUPOS.map(([c, nome]) => `<button type="button" class="chip ${st.filterCat === c ? 'on' : ''}" data-c="${c}">${nome}</button>`)).join('');
    let row2 = '';
    if (st.filterCat !== 'all') {
      const dela = subs.filter((x) => x.cat === st.filterCat);
      if (dela.length > 1) {
        row2 = `<div class="chip-row sub"><button type="button" class="chip s ${st.filterSub === 'all' ? 'on' : ''}" data-c="${st.filterCat}" data-s="all">Todas</button>` +
          dela.map((x) => `<button type="button" class="chip s ${st.filterSub === x.sub ? 'on' : ''}" data-c="${x.cat}" data-s="${x.sub}">${esc(x.nome)}</button>`).join('') + '</div>';
      }
    }
    box.innerHTML = `<div class="chip-row">${row1}</div>${row2}`;
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('#catChips .chip');
    if (!b || !window.setFilter) return;
    const c = b.dataset.c, s = b.dataset.s || 'all';
    if (c === 'all') return window.setFilter('all', 'all', 'Todos os Produtos');
    const g = GRUPOS.find((x) => x[0] === c);
    if (s === 'all') return window.setFilter(c, 'all', g ? g[2] : c);
    const it = subItens().find((x) => x.cat === c && x.sub === s);
    window.setFilter(c, s, it ? it.label : g[2]);
  });
  // mantém os chips em dia sempre que um filtro muda (pela barra lateral, tile ou chip)
  if (typeof window.setFilter === 'function') {
    const original = window.setFilter;
    window.setFilter = function () { const r = original.apply(this, arguments); renderChips(); return r; };
  }

  /* ── dados dos produtos: contagem das categorias e cartões do topo ── */
  function aplicarProdutos(lista) {
    const ativos = lista.filter((p) => p && p.ativo !== false);
    document.querySelectorAll('[data-count]').forEach((el) => {
      const n = ativos.filter((p) => (p.categoria || p.cat) === el.dataset.count).length;
      el.textContent = n ? `${n} ${n === 1 ? 'produto' : 'produtos'}` : '';
    });

    montarCarrossel(ativos);
  }

  /* ── carrossel dos destaques (topo): 3 itens deslizando para os lados ── */
  function montarCarrossel(ativos) {
    const stage = $('heroStage'), vis = $('heroVisual'), ctrl = $('heroCtrl');
    if (!stage || !vis || vis.dataset.pronto) return;
    const comFoto = ativos.filter((p) => !(p.esgotado || p.badge === 'esgotado') && (p.imagem || p.img));
    const prioridade = (p) => (['novo', 'vendido', 'oferta'].includes(p.badge) ? 0 : 1);
    const itens = comFoto.map((p, i) => [p, i]).sort((x, y) => prioridade(x[0]) - prioridade(y[0]) || x[1] - y[1]).map((x) => x[0]).slice(0, 3);
    if (!itens.length) return;
    vis.dataset.pronto = '1';

    stage.innerHTML = itens.map((p) => {
      const nome = p.nome || p.name;
      return `<a class="hv-slide" href="/produto/${slugify(nome)}-${p.id}" aria-label="${esc(nome)}">
        <span class="hv-photo"><img src="${esc(p.imagem || p.img)}" alt="${esc(nome)}" decoding="async" onerror="this.closest('.hv-slide').classList.add('sem-foto')"></span>
        <span class="hv-name">${esc(nome)}</span>
        <span class="hv-row"><span class="hv-price">${brl(p.preco ?? p.price)}</span><span class="hv-go">Ver produto →</span></span>
      </a>`;
    }).join('');
    vis.classList.add('has-cards');

    const slides = [...stage.children];
    const n = slides.length;
    let ativo = 0, timer = null, travado = false;
    const h = Math.floor(n / 2);
    const posDe = (i) => ((i - ativo + h + n) % n) - h; // -1, 0, +1 (com 3 itens)

    function pintar(inicial) {
      slides.forEach((el, i) => {
        const novo = posDe(i);
        const antigo = el._pos;
        // quando o item "dá a volta" de um lado ao outro, troca sem animar para não atravessar o centro
        const salto = antigo !== undefined && Math.abs(novo - antigo) > 1;
        if (salto || inicial) el.classList.add('sem-anim');
        el.dataset.pos = novo === 0 ? '0' : novo < 0 ? 'm' : 'p';
        el.classList.toggle('longe', Math.abs(novo) > 1);
        el.tabIndex = novo === 0 ? 0 : -1;
        el.setAttribute('aria-hidden', novo === 0 ? 'false' : 'true');
        el._pos = novo;
        if (salto || inicial) { void el.offsetWidth; el.classList.remove('sem-anim'); }
      });
      document.querySelectorAll('#heroDots button').forEach((d, i) => d.classList.toggle('on', i === ativo));
    }
    function ir(i) { ativo = (i + n) % n; pintar(false); }
    const proximo = () => ir(ativo + 1);
    const anterior = () => ir(ativo - 1);

    if (n > 1) {
      ctrl.hidden = false;
      $('heroDots').innerHTML = slides.map((_, i) => `<button type="button" aria-label="Item ${i + 1}"></button>`).join('');
      $('heroDots').addEventListener('click', (e) => { const bt = e.target.closest('button'); if (bt) { ir([...$('heroDots').children].indexOf(bt)); reiniciar(); } });
      $('heroPrev').addEventListener('click', () => { anterior(); reiniciar(); });
      $('heroNext').addEventListener('click', () => { proximo(); reiniciar(); });
      // item vizinho: um toque o traz para o centro (em vez de abrir a página)
      stage.addEventListener('click', (e) => {
        const el = e.target.closest('.hv-slide');
        if (!el || el.dataset.pos === '0') return;
        e.preventDefault(); ir(slides.indexOf(el)); reiniciar();
      });
      // arrastar com o dedo/mouse
      let x0 = null, moveu = false;
      stage.addEventListener('pointerdown', (e) => { x0 = e.clientX; moveu = false; parar(); });
      stage.addEventListener('pointerup', (e) => {
        if (x0 === null) return; const dx = e.clientX - x0; x0 = null;
        if (Math.abs(dx) > 40) { moveu = true; dx < 0 ? proximo() : anterior(); }
        reiniciar();
      });
      stage.addEventListener('click', (e) => { if (moveu) { e.preventDefault(); moveu = false; } }, true);
      stage.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') { proximo(); reiniciar(); } if (e.key === 'ArrowLeft') { anterior(); reiniciar(); } });
      vis.addEventListener('mouseenter', parar);
      vis.addEventListener('mouseleave', reiniciar);
      vis.addEventListener('focusin', parar);
      vis.addEventListener('focusout', reiniciar);
      document.addEventListener('visibilitychange', () => (document.hidden ? parar() : reiniciar()));
    }
    const reduz = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    function parar() { clearInterval(timer); timer = null; }
    function reiniciar() { parar(); if (n > 1 && !reduz) timer = setInterval(proximo, 4200); }
    pintar(true);
    reiniciar();
  }


  /* ── Faixa de avisos deslizante (direita → esquerda) ── */
  function montarTopbar() {
    const track = document.getElementById('tbTrack'), grupo = document.getElementById('tbGroup');
    if (!track || !grupo) return;
    if (!grupo.dataset.base) grupo.dataset.base = grupo.innerHTML;
    const reduz = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    track.querySelectorAll('.tb-group[aria-hidden]').forEach((g) => g.remove());
    grupo.innerHTML = grupo.dataset.base;
    if (reduz) return;
    // repete os avisos até o grupo ser mais largo que a tela (sem vãos no laço)
    let guarda = 0;
    while (grupo.getBoundingClientRect().width < window.innerWidth && guarda++ < 8) grupo.insertAdjacentHTML('beforeend', grupo.dataset.base);
    const copia = grupo.cloneNode(true);
    copia.removeAttribute('id');
    copia.setAttribute('aria-hidden', 'true');
    track.appendChild(copia);
    const px = grupo.getBoundingClientRect().width;
    track.style.setProperty('--tb-dur', `${Math.max(px / 55, 14).toFixed(1)}s`); // ~55 px por segundo
  }
  let tbT;
  window.addEventListener('resize', () => { clearTimeout(tbT); tbT = setTimeout(montarTopbar, 250); });

  function esperarProdutos(tentativas) {
    const lista = (window.state && window.state.produtos) || [];
    if (lista.length) return aplicarProdutos(lista);
    if (tentativas > 0) setTimeout(() => esperarProdutos(tentativas - 1), 400);
  }

  window.addEventListener('DOMContentLoaded', () => { renderChips(); esperarProdutos(40); montarTopbar(); });
  window.addEventListener('load', montarTopbar);
})();
