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
      if (el.dataset.label) return { cat: el.dataset.filter, sub: el.dataset.sub, label: el.dataset.label, nome: el.childNodes[0].textContent.trim() };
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


  /* ── barra de categorias fixa (desktop) ── */
  const CHEV = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="m6 9 6 6 6-6"/></svg>';
  function contagem(sub) { const el = $('cnt-' + sub); const m = el && /\d+/.exec(el.textContent); return m ? Number(m[0]) : 0; }
  function carregado() { return !!(window.state && window.state.produtos && window.state.produtos.length); }
  function renderBar() {
    const box = $('catbarIn');
    if (!box || !window.state) return;
    const st = window.state, subs = subItens(), ok = carregado();
    const modo = ($('sortSelect') || {}).value || 'relevancia';
    const visiveis = (lista) => lista.filter((x) => !ok || contagem(x.sub) > 0);
    const dropdown = (cat, titulo, lista, labelGeral) => {
      const v = visiveis(lista);
      if (!v.length) return '';
      const ativoGrupo = st.filterCat === cat && modo !== 'novo' && modo !== 'oferta';
      return `<div class="cb-item"><button type="button" class="cb-btn ${ativoGrupo ? 'on' : ''}" aria-haspopup="true">${titulo} ${CHEV}</button>
        <div class="cb-drop"><button type="button" class="ver" data-a="g" data-c="${cat}" data-l="${esc(labelGeral)}">Ver tudo</button>` +
        v.map((x) => `<button type="button" class="${st.filterSub === x.sub && ativoGrupo ? 'on' : ''}" data-a="s" data-c="${x.cat}" data-s="${x.sub}" data-l="${esc(x.label)}"><span>${esc(x.nome)}</span>${ok ? `<span class="n">${contagem(x.sub)}</span>` : ''}</button>`).join('') +
        '</div></div>';
    };
    const cosm = subs.filter((x) => x.cat === 'cosmeticos');
    const intima = subs.filter((x) => x.cat === 'confeccao' && x.sub !== 'moda-fem');
    const modaFem = subs.find((x) => x.sub === 'moda-fem');
    const kits = subs.filter((x) => x.cat === 'kit');
    const simples = (txt, attrs, on) => `<div class="cb-item"><button type="button" class="cb-btn ${on ? 'on' : ''}" ${attrs}>${txt}</button></div>`;
    const todosOn = st.filterCat === 'all' && modo !== 'novo' && modo !== 'oferta';
    let html = simples('Todos', 'data-a="all"', todosOn);
    html += dropdown('cosmeticos', 'Cosméticos', cosm, 'Cosméticos');
    html += dropdown('confeccao', 'Moda íntima', intima, 'Moda Íntima & Confecção');
    if (modaFem && visiveis([modaFem]).length) html += simples('Moda feminina', `data-a="s" data-c="confeccao" data-s="moda-fem" data-l="${esc(modaFem.label)}"`, st.filterSub === 'moda-fem' && modo !== 'novo' && modo !== 'oferta');
    if (visiveis(kits).length) html += simples('Kits', 'data-a="g" data-c="kit" data-l="Kits"', st.filterCat === 'kit');
    html += simples('Ofertas', 'data-a="m" data-m="oferta"', modo === 'oferta');
    html += simples('Novidades', 'data-a="m" data-m="novo"', modo === 'novo');
    box.innerHTML = html;
  }
  function irCatalogo() { const a = $('colecao'); if (a) a.scrollIntoView({ behavior: 'smooth' }); }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('#catbar button');
    if (!b) { document.querySelectorAll('#catbar .cb-item.open').forEach((i) => i.classList.remove('open')); return; }
    if (b.hasAttribute('aria-haspopup')) { // toque: abre/fecha
      const it = b.parentElement, abre = !it.classList.contains('open');
      document.querySelectorAll('#catbar .cb-item.open').forEach((i) => i.classList.remove('open'));
      it.classList.toggle('open', abre); return;
    }
    const a = b.dataset.a, sel = $('sortSelect');
    document.querySelectorAll('#catbar .cb-item.open').forEach((i) => i.classList.remove('open'));
    if (document.activeElement) document.activeElement.blur();
    if (!window.setFilter) return;
    if (a === 'm') { if (sel) sel.value = b.dataset.m; window.setFilter('all', 'all', b.dataset.m === 'oferta' ? 'Ofertas' : 'Novidades'); }
    else {
      if (sel && (sel.value === 'novo' || sel.value === 'oferta')) sel.value = 'relevancia';
      if (a === 'all') window.setFilter('all', 'all', 'Todos os Produtos');
      else if (a === 'g') window.setFilter(b.dataset.c, 'all', b.dataset.l);
      else window.setFilter(b.dataset.c, b.dataset.s, b.dataset.l);
    }
    irCatalogo();
  });
  // esconde ao rolar para baixo, volta ao rolar para cima
  (function () {
    let ult = window.scrollY;
    window.addEventListener('scroll', () => {
      const bar = $('catbar'); if (!bar) return;
      const y = window.scrollY;
      if (Math.abs(y - ult) < 8) return;
      bar.classList.toggle('oculta', y > ult && y > 220);
      ult = y;
    }, { passive: true });
  })();
  if (typeof window.setFilter === 'function') {
    const o2 = window.setFilter;
    window.setFilter = function () { const r = o2.apply(this, arguments); renderBar(); return r; };
  }
  if (typeof window.applySortAndFilter === 'function') {
    const o3 = window.applySortAndFilter;
    window.applySortAndFilter = function () { const r = o3.apply(this, arguments); renderBar(); return r; };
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


  function esperarProdutos(tentativas) {
    const lista = (window.state && window.state.produtos) || [];
    if (lista.length) return aplicarProdutos(lista);
    if (tentativas > 0) setTimeout(() => esperarProdutos(tentativas - 1), 400);
  }

  document.addEventListener('nimari:subcats', () => { renderChips(); renderBar(); });
  window.addEventListener('DOMContentLoaded', () => { renderChips(); renderBar(); esperarProdutos(40); });
})();
