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

    const box = $('heroCards');
    const vis = $('heroVisual');
    if (!box || !vis) return;
    const destaque = ativos
      .filter((p) => !(p.esgotado || p.badge === 'esgotado') && (p.imagem || p.img))
      .slice(0, 3);
    if (!destaque.length) return;
    box.innerHTML = destaque.map((p, i) => `
      <a class="hv-card c${i + 1}" href="/produto/${slugify(p.nome || p.name)}-${p.id}" title="${esc(p.nome || p.name)}">
        <img src="${esc(p.imagem || p.img)}" alt="${esc(p.nome || p.name)}" loading="eager" onerror="this.closest('.hv-card').remove()">
        <span class="hv-name">${esc(p.nome || p.name)}</span>
        <span class="hv-price">${brl(p.preco ?? p.price)}</span>
      </a>`).join('');
    vis.classList.add('has-cards');
  }

  function esperarProdutos(tentativas) {
    const lista = (window.state && window.state.produtos) || [];
    if (lista.length) return aplicarProdutos(lista);
    if (tentativas > 0) setTimeout(() => esperarProdutos(tentativas - 1), 400);
  }

  window.addEventListener('DOMContentLoaded', () => { renderChips(); esperarProdutos(40); });
})();
