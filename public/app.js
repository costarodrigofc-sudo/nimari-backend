(function () {
  const DEFAULT_WPP = '5598985631126';
  const FALLBACK_IMG = 'favicon_io/android-chrome-512x512.png';
  const API_URL =
    typeof window.NIMARI_API_URL === 'string' && window.NIMARI_API_URL
      ? window.NIMARI_API_URL.replace(/\/$/, '')
      : '/api';

  const STORAGE_KEYS = {
    products: 'nimari_produtos_v1',
    config: 'nimari_config_v1',
    cart: 'nimari_cart_v1',
  };

  const SUBCAT_LABELS = {
    'pele': 'Cosméticos › Cuidados com a Pele',
    'cabelo': 'Cosméticos › Cuidados com o Cabelo',
    'perf-fem': 'Cosméticos › Perfumaria Feminina',
    'perf-masc': 'Cosméticos › Perfumaria Masculina',
    'infantil-cosm': 'Cosméticos › Infantil',
    'outros-cosm': 'Cosméticos › Outros',
    'intima-fem': 'Confecção › Moda Íntima Feminina',
    'moda-fem': 'Confecção › Moda Feminina',
    'intima-inf': 'Confecção › Moda Íntima Infantil',
    'sutia': 'Confecção › Sutiã',
    'calcinha': 'Confecção › Calcinha',
    'outros-conf': 'Confecção › Outros',
    'kit-presente': 'Kit › Kit Presente',
  };

  const BADGES = {
    novo: 'Novo',
    oferta: 'Oferta',
    vendido: 'Mais Vendido',
    esgotado: 'Esgotado',
  };

  const LOW_STOCK = 3; // mostra "Últimas unidades" até esse valor

  window.state = window.state || {
    produtos: [],
    filtered: [],
    cart: [],
    filterCat: 'all',
    filterSub: 'all',
    filterLabel: 'Todos os Produtos',
    searchQuery: '',
    sortBy: 'relevancia',
    visibleCount: 12,
    activeProduct: null,
    activeImage: '',
    config: { wppNumber: DEFAULT_WPP, aboutImage: '', hiddenCategories: [], brands: [] },
  };
  const state = window.state;

  /* ── HELPERS ── */
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  const escapeAttr = escapeHtml;
  const sanitizeDigits = (v) => String(v ?? '').replace(/\D+/g, '');

  function parsePriceNum(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
    if (!val) return 0;
    const raw = String(val).trim();
    if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(raw)) {
      const n = Number(raw.replace(/\./g, '').replace(',', '.'));
      return Number.isFinite(n) ? n : 0;
    }
    const n = Number(raw.replace(/,/g, '.').replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
  }

  function formatBRL(num) {
    return (Number.isFinite(num) ? num : 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function normalizeCategory(cat) {
    const c = String(cat || 'cosmeticos').trim().toLowerCase();
    if (c.includes('confec') || c.includes('intima') || c.includes('moda')) return 'confeccao';
    if (c.includes('kit')) return 'kit';
    return 'cosmeticos';
  }

  function normalizeProduct(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const preco = parsePriceNum(raw.preco ?? raw.price ?? 0);

    const imgList = Array.isArray(raw.imagens)
      ? raw.imagens.filter(Boolean).map(String)
      : typeof raw.imagens === 'string' && raw.imagens.trim()
        ? raw.imagens.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
    const mainImg = String(raw.imagem || imgList[0] || '').trim();
    const allImgs = mainImg ? [mainImg, ...imgList.filter((u) => u !== mainImg)] : imgList;

    const nome = String(raw.nome ?? raw.name ?? 'Produto').trim() || 'Produto';
    const badge = raw.badge ?? raw.tag ?? 'none';
    const estoque = raw.estoque === null || raw.estoque === undefined || raw.estoque === '' ? null : Number(raw.estoque);

    return {
      ...raw,
      id: raw.id ?? raw.uid ?? `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      nome,
      descricao: String(raw.descricao ?? raw.desc ?? '').trim(),
      categoria: normalizeCategory(raw.categoria ?? raw.cat),
      subcategoria: String(raw.subcategoria ?? raw.sub ?? '').trim(),
      preco,
      priceOld: raw.priceOld ?? raw.preco_antigo ?? '',
      badge,
      wpp: sanitizeDigits(raw.wpp || ''),
      mpLink: String(raw.mpLink ?? raw.mp_link ?? '').trim(),
      imagem: mainImg,
      imagens: allImgs,
      estoque: Number.isFinite(estoque) ? estoque : null,
      variacoes: Array.isArray(raw.variacoes) ? raw.variacoes : [],
      esgotado: badge === 'esgotado' || (Number.isFinite(estoque) && estoque <= 0),
      created_at: raw.created_at || new Date().toISOString(),
    };
  }

  function saveAllToStorage() {
    try {
      localStorage.setItem(STORAGE_KEYS.products, JSON.stringify(state.produtos));
      localStorage.setItem(STORAGE_KEYS.config, JSON.stringify(state.config));
      localStorage.setItem(STORAGE_KEYS.cart, JSON.stringify(state.cart));
    } catch (_) {}
  }

  let toastTimer;
  function showToast(msg) {
    const el = document.getElementById('adminToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
  }

  const findProduct = (id) =>
    state.produtos.map(normalizeProduct).find((p) => p && String(p.id) === String(id));

  /* ── FILTROS, ORDENAÇÃO E VITRINE ── */
  window.toggleGroup = function (groupId) {
    const btn = document.getElementById(`grp-${groupId}`);
    const sub = document.getElementById(`sub-${groupId}`);
    if (!btn || !sub) return;
    const isOpen = btn.classList.toggle('open');
    sub.classList.toggle('open', isOpen);
    const chev = btn.querySelector('.chevron');
    if (chev) chev.textContent = isOpen ? '▲' : '▼';
  };

  window.setFilter = function (cat, sub, label) {
    state.filterCat = cat || 'all';
    state.filterSub = sub || 'all';
    state.filterLabel = label || 'Todos os Produtos';
    state.visibleCount = 12;

    const btnAll = document.getElementById('btnAll');
    const subItems = document.querySelectorAll('.sidebar-sub-item');
    if (state.filterCat === 'all' && state.filterSub === 'all') {
      btnAll?.classList.add('active');
      subItems.forEach((el) => el.classList.remove('active'));
    } else {
      btnAll?.classList.remove('active');
      subItems.forEach((el) => {
        const match = el.dataset.filter === state.filterCat && (state.filterSub === 'all' || el.dataset.sub === state.filterSub);
        el.classList.toggle('active', Boolean(match));
      });
    }
    const bcCat = document.getElementById('breadcrumb-cat');
    if (bcCat) bcCat.textContent = state.filterLabel;
    applySortAndFilter();
  };

  window.filterProducts = function () {
    const inp = document.getElementById('catalogSearch');
    state.searchQuery = inp ? String(inp.value || '').trim().toLowerCase() : '';
    state.visibleCount = 12;
    applySortAndFilter();
  };

  window.loadMore = function () {
    state.visibleCount += 12;
    renderProductsGrid();
  };

  window.applySortAndFilter = function () {
    const sortEl = document.getElementById('sortSelect');
    if (sortEl) state.sortBy = sortEl.value || 'relevancia';

    const hiddenCats = Array.isArray(state.config.hiddenCategories)
      ? state.config.hiddenCategories.map(normalizeCategory)
      : [];

    let list = (Array.isArray(state.produtos) ? state.produtos : [])
      .map(normalizeProduct)
      .filter(Boolean)
      .filter((p) => !hiddenCats.includes(p.categoria));

    updateSubcategoryCounts(list);

    if (state.filterCat !== 'all') list = list.filter((p) => p.categoria === normalizeCategory(state.filterCat));
    if (state.filterSub !== 'all') list = list.filter((p) => p.subcategoria === state.filterSub);

    if (state.sortBy === 'novo') list = list.filter((p) => p.badge === 'novo');
    else if (state.sortBy === 'oferta') list = list.filter((p) => p.badge === 'oferta' || parsePriceNum(p.priceOld) > p.preco);
    else if (state.sortBy === 'vendido') list = list.filter((p) => p.badge === 'vendido');
    else if (state.sortBy === 'esgotado') list = list.filter((p) => p.esgotado);

    if (state.searchQuery) {
      const q = state.searchQuery;
      list = list.filter((p) => p.nome.toLowerCase().includes(q) || p.descricao.toLowerCase().includes(q) || p.categoria.includes(q));
    }

    const disc = (item) => {
      const oldP = parsePriceNum(item.priceOld);
      return oldP > item.preco ? (oldP - item.preco) / oldP : 0;
    };
    const sorters = {
      preco_menor: (a, b) => a.preco - b.preco,
      preco_maior: (a, b) => b.preco - a.preco,
      desconto: (a, b) => disc(b) - disc(a),
      mais_recentes: (a, b) => Number(b.id) - Number(a.id) || String(b.created_at).localeCompare(String(a.created_at)),
      nome_asc: (a, b) => a.nome.localeCompare(b.nome, 'pt-BR'),
      nome_desc: (a, b) => b.nome.localeCompare(a.nome, 'pt-BR'),
    };
    if (sorters[state.sortBy]) list.sort(sorters[state.sortBy]);
    else list.sort((a, b) => Number(a.esgotado) - Number(b.esgotado)); // relevância: esgotados por último

    state.filtered = list;
    renderProductsGrid();
  };

  function updateSubcategoryCounts(list) {
    Object.keys(SUBCAT_LABELS).forEach((key) => {
      const el = document.getElementById(`cnt-${key}`);
      if (!el) return;
      const count = list.filter((p) => p.subcategoria === key).length;
      el.textContent = count > 0 ? `(${count})` : '';
    });
  }

  // Link da página própria do produto (igual ao gerado no servidor)
  const slugify = (t) =>
    String(t || 'produto').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'produto';
  const produtoHref = (p) => `/produto/${slugify(p.nome)}-${p.id}`;

  function badgeKey(p) {
    if (p.esgotado) return 'esgotado';
    return BADGES[p.badge] ? p.badge : '';
  }

  /* ── bolinhas de cor nos cards (discretas) ── */
  const COR_HEX = {
    preto: '#1d1d1f', preta: '#1d1d1f', branco: '#fbfbfa', branca: '#fbfbfa', 'off white': '#f3efe6', 'branco gelo': '#eef3f5',
    nude: '#e0b99e', vermelho: '#c62828', vermelha: '#c62828', vinho: '#6d1a36', bordo: '#6b1e2e', rubi: '#9b1130',
    'azul marinho': '#1f2f5a', 'azul frozen': '#9fd3e6', azul: '#3b6fb6', 'azul bb': '#bfd9f0', 'azul bebe': '#bcd7ef', 'azul petroleo': '#1f5b66',
    rosa: '#f2a0b8', pink: '#ff2d87', 'rosa pink': '#ff4f98', 'rosa danone': '#f77fa8', 'rosa bebe': '#f7d9e0', 'rosa bb': '#f7d9e0', 'rosa romance': '#e9a3bd',
    rose: '#d99a94', marrom: '#6f4a36', chocolate: '#4a2c20', castanho: '#7a5034', telha: '#b8593a', lilas: '#a98bc4', malva: '#b08aa0', lavanda: '#c9b8e6',
    verde: '#3f8a55', 'verde teos': '#3aa38a', 'verde militar': '#556b3b', 'verde pistache': '#b7d3a0',
    amarelo: '#f2c744', amarela: '#f2c744', 'amarelo manteiga': '#f5e39a', 'amarelo bb': '#fbeaa0', 'amarelo bebe': '#fbeaa0',
    cinza: '#a3a3a8', fucsia: '#d81b82', creme: '#f3e7cf', salmao: '#f29e84', amendoa: '#d9c1a3', perola: '#f1ece6', caqui: '#b3a27a', sandia: '#f0506e',
    'cinza-rosa': 'linear-gradient(135deg,#a3a3a8 50%,#f2a0b8 50%)', 'nude-azul': 'linear-gradient(135deg,#e0b99e 50%,#3b6fb6 50%)',
    'rosa-listras': 'repeating-linear-gradient(45deg,#f2a0b8 0 2px,#fff 2px 4px)',
  };
  const COR_ESTAMPA = 'conic-gradient(#f2a0b8,#c9b8e6,#9fd3e6,#f5e39a,#f2a0b8)';
  function corFundo(nome) {
    const k = String(nome || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    if (COR_HEX[k]) return COR_HEX[k];
    if (/^(estampa|listra)/.test(k)) return COR_ESTAMPA;
    return '';
  }
  function coresHtml(p) {
    const vs = Array.isArray(p.variacoes) ? p.variacoes : [];
    if (!vs.length) return '';
    const disp = vs.filter((v) => v.estoque === null || v.estoque === undefined || v.estoque === '' || Number(v.estoque) > 0);
    const base = disp.length ? disp : vs;
    const vistos = new Set(); const dots = [];
    base.forEach((v) => {
      const cor = String(v.cor || '').trim();
      const k = cor.toLowerCase();
      if (!cor || vistos.has(k)) return;
      vistos.add(k);
      const bg = corFundo(cor);
      if (bg) dots.push(`<i class="cdot" style="background:${bg}" title="${escapeAttr(cor)}"></i>`);
    });
    if (!dots.length) return '';
    const MAX = 6;
    const extra = dots.length > MAX ? `<span class="cdot-more">+${dots.length - MAX}</span>` : '';
    return `<div class="product-colors" aria-label="Cores disponíveis">${dots.slice(0, MAX).join('')}${extra}</div>`;
  }

  function renderProductsGrid() {
    const grid = document.getElementById('productsGrid');
    const countEl = document.getElementById('resultCount');
    const loadMoreBtn = document.getElementById('loadMoreBtn');
    const noResults = document.getElementById('noResults');
    if (!grid) return;

    const total = state.filtered.length;
    if (countEl) countEl.textContent = `${total} ${total === 1 ? 'produto' : 'produtos'}`;

    if (total === 0) {
      grid.innerHTML = '';
      if (loadMoreBtn) loadMoreBtn.style.display = 'none';
      if (noResults) noResults.style.display = 'block';
      return;
    }
    if (noResults) noResults.style.display = 'none';

    grid.innerHTML = state.filtered
      .slice(0, state.visibleCount)
      .map((p) => {
        const oldNum = parsePriceNum(p.priceOld);
        const hasOld = oldNum > p.preco;
        const subLabel = SUBCAT_LABELS[p.subcategoria] || (p.categoria === 'confeccao' ? 'Confecção' : p.categoria === 'kit' ? 'Kit' : 'Cosméticos');
        const id = escapeAttr(String(p.id));
        const bk = badgeKey(p);
        const low = !p.esgotado && p.estoque !== null && p.estoque <= LOW_STOCK;

        return `
          <article class="product-card ${p.esgotado ? 'is-soldout' : ''}" onclick="if(!event.target.closest('a,button'))location.href='${escapeAttr(produtoHref(p))}'">
            <div class="product-img-wrap">
              ${bk ? `<span class="product-badge badge-${bk}">${BADGES[bk]}</span>` : ''}
              <img class="product-img" src="${escapeAttr(p.imagem || FALLBACK_IMG)}" alt="${escapeAttr(p.nome)}" loading="lazy" decoding="async" onerror="this.onerror=null;this.src='${FALLBACK_IMG}'">
              ${(p.imagens || []).find((u) => u && u !== p.imagem) ? `<img class="product-img alt" src="${escapeAttr((p.imagens || []).find((u) => u && u !== p.imagem))}" alt="" loading="lazy" decoding="async" aria-hidden="true" onerror="this.remove()">` : ''}
            </div>
            <div class="product-body">
              <span class="product-cat">${escapeHtml(subLabel)}</span>
              <h3 class="product-name"><a href="${escapeAttr(produtoHref(p))}" style="color:inherit;text-decoration:none">${escapeHtml(p.nome)}</a></h3>
              ${coresHtml(p)}
              ${p.descricao ? `<p class="product-desc">${escapeHtml(p.descricao)}</p>` : ''}
              <div class="product-price-row">
                <span class="product-price">${formatBRL(p.preco)}</span>
                ${hasOld ? `<span class="product-price-old">${formatBRL(oldNum)}</span>` : ''}
              </div>
              ${low ? `<p class="product-stock-low">${p.estoque === 1 ? 'Última unidade' : `Últimas ${p.estoque} unidades`}</p>` : ''}
              <div class="product-actions" onclick="event.stopPropagation()">
                <button type="button" class="btn-add-cart" ${p.esgotado ? 'disabled' : ''} onclick="${p.variacoes.length ? `location.href='${escapeAttr(produtoHref(p))}'` : `addToCartById('${id}')`}">${p.esgotado ? 'Esgotado' : p.variacoes.length ? 'Escolher' : 'Adicionar'}</button>
                <button type="button" class="btn-details" onclick="location.href='${escapeAttr(produtoHref(p))}'">Detalhes</button>
              </div>
            </div>
          </article>`;
      })
      .join('');

    if (loadMoreBtn) loadMoreBtn.style.display = total > state.visibleCount ? 'inline-block' : 'none';
  }

  /* ── CARREGAMENTO (API + CACHE LOCAL) ── */
  async function loadSubcats() {
    try {
      const res = await fetch(`${API_URL}/subcategorias`, { cache: 'no-store' });
      if (!res.ok) return;
      const lista = await res.json();
      if (!Array.isArray(lista) || !lista.length) return;
      const NOMES = { cosmeticos: 'Cosméticos', confeccao: 'Confecção', kit: 'Kit' };
      Object.keys(SUBCAT_LABELS).forEach((k) => delete SUBCAT_LABELS[k]);
      lista.forEach((x) => { SUBCAT_LABELS[x.codigo] = `${NOMES[x.categoria] || x.categoria} › ${x.nome}`; });
      Object.keys(NOMES).forEach((cat) => {
        const box = document.getElementById(`sub-${cat}`);
        if (!box) return;
        box.innerHTML = '';
        lista.filter((x) => x.categoria === cat).forEach((x) => {
          const el = document.createElement('div');
          el.className = 'sidebar-sub-item';
          el.dataset.filter = cat; el.dataset.sub = x.codigo; el.dataset.label = SUBCAT_LABELS[x.codigo];
          el.appendChild(document.createTextNode(`${x.nome} `));
          const cnt = document.createElement('span');
          cnt.className = 'sub-count'; cnt.id = `cnt-${x.codigo}`;
          el.appendChild(cnt);
          el.addEventListener('click', () => window.setFilter(cat, x.codigo, SUBCAT_LABELS[x.codigo]));
          box.appendChild(el);
        });
      });
      document.dispatchEvent(new CustomEvent('nimari:subcats'));
    } catch (_) { /* mantém a lista padrão do HTML */ }
  }

  async function loadProducts() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.products) || '[]');
      if (Array.isArray(saved) && saved.length) {
        state.produtos = saved.map(normalizeProduct).filter(Boolean);
        applySortAndFilter();
      }
    } catch (_) {}

    try {
      const res = await fetch(`${API_URL}/produtos`);
      if (res.ok) {
        const remote = await res.json();
        if (Array.isArray(remote)) {
          state.produtos = remote.map(normalizeProduct).filter(Boolean);
          saveAllToStorage();
          applySortAndFilter();
          return;
        }
      }
    } catch (err) {
      console.warn('Falha ao buscar produtos na API, mantendo cache local:', err);
    }
    if (!Array.isArray(state.produtos)) state.produtos = [];
    applySortAndFilter();
  }

  /* ── MODAL DE PRODUTO ── */
  window.openProductModal = function (id) {
    const prod = findProduct(id);
    if (!prod) return;
    state.activeProduct = prod;

    const imgs = prod.imagens.length ? prod.imagens : [FALLBACK_IMG];
    state.activeImage = imgs[0];

    const $ = (x) => document.getElementById(x);
    const imgEl = $('modalImg');
    if (imgEl) {
      imgEl.style.display = '';
      imgEl.src = state.activeImage;
      imgEl.alt = prod.nome;
      imgEl.onerror = () => { imgEl.onerror = null; imgEl.src = FALLBACK_IMG; };
    }
    const thumbs = $('modalThumbs');
    if (thumbs) {
      thumbs.innerHTML = imgs
        .map((u, i) => `<img src="${escapeAttr(u)}" class="modal-thumb ${i === 0 ? 'active' : ''}" onclick="selectModalThumb(this.src, this)" onerror="this.style.display='none'">`)
        .join('');
    }

    const bk = badgeKey(prod);
    const badgeEl = $('modalBadge');
    if (badgeEl) {
      badgeEl.style.display = bk ? '' : 'none';
      badgeEl.textContent = bk ? BADGES[bk] : '';
      badgeEl.className = `modal-badge ${bk ? `badge-${bk}` : ''}`;
    }

    $('modalCategory').textContent = SUBCAT_LABELS[prod.subcategoria] || prod.categoria;
    $('modalName').textContent = prod.nome;
    $('modalDesc').textContent = prod.descricao || 'Produto selecionado pela NIMARI.';
    $('modalPrice').textContent = formatBRL(prod.preco);

    const oldNum = parsePriceNum(prod.priceOld);
    const oldEl = $('modalPriceOld');
    if (oldEl) {
      oldEl.textContent = oldNum > prod.preco ? formatBRL(oldNum) : '';
      oldEl.style.display = oldNum > prod.preco ? '' : 'none';
    }

    state.selTam = '';
    state.selCor = '';
    if (prod.variacoes.length) {
      const { tams, cores } = variantOptions(prod);
      if (tams.length === 1) state.selTam = tams[0];
      if (cores.length === 1) state.selCor = cores[0];
    }
    renderVariantPicker();
    atualizarBotaoModal();

    const phone = prod.wpp || state.config.wppNumber || DEFAULT_WPP;
    const msg = encodeURIComponent(
      prod.esgotado
        ? `Olá! Gostaria de saber quando o produto "${prod.nome}" estará disponível.`
        : `Olá! Tenho interesse no produto: ${prod.nome} (${formatBRL(prod.preco)}).`
    );
    const wppEl = $('modalWpp');
    if (wppEl) wppEl.href = `https://wa.me/${phone}?text=${msg}`;

    const mpEl = $('modalMp');
    if (mpEl) {
      if (prod.mpLink && !prod.esgotado) {
        mpEl.href = prod.mpLink;
        mpEl.style.display = 'flex';
      } else {
        mpEl.style.display = 'none';
      }
    }

    const overlay = $('modalOverlay');
    if (overlay) {
      overlay.classList.add('open');
      overlay.style.display = 'flex';
    }
  };

  /* ── VARIAÇÕES (tamanho e cor) ── */
  const TAMANHO_ORDEM = ['PP', 'P', 'M', 'G', 'GG', 'Único'];
  const varDisponivel = (v) => v.estoque === null || v.estoque === undefined || Number(v.estoque) > 0;
  const varLabel = (tam, cor) => [tam, cor].filter(Boolean).join(', ');
  const sameCor = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
  const cartKey = (id, tam, cor) => `${id}|${tam || ''}|${String(cor || '').toLowerCase()}`;

  function variantOptions(prod) {
    const vs = prod.variacoes || [];
    return {
      tams: [...new Set(vs.map((v) => v.tamanho).filter(Boolean))].sort((a, b) => TAMANHO_ORDEM.indexOf(a) - TAMANHO_ORDEM.indexOf(b)),
      cores: [...new Set(vs.map((v) => v.cor).filter(Boolean))],
    };
  }

  function selectedVariation() {
    const prod = state.activeProduct;
    if (!prod || !prod.variacoes.length) return null;
    const { tams, cores } = variantOptions(prod);
    if ((tams.length && !state.selTam) || (cores.length && !state.selCor)) return null;
    return (
      prod.variacoes.find(
        (v) => (v.tamanho || '') === (tams.length ? state.selTam : '') && sameCor(v.cor, cores.length ? state.selCor : '')
      ) || null
    );
  }

  function chipHtml(kind, val, ok, sel) {
    return `<button type="button" class="var-chip ${sel ? 'sel' : ''}" data-kind="${kind}" data-val="${escapeAttr(val)}" ${ok ? '' : 'disabled'} onclick="pickVariant(this)">${escapeHtml(val)}</button>`;
  }

  function renderVariantPicker() {
    const prod = state.activeProduct;
    let box = document.getElementById('modalVariants');
    if (!box) {
      box = document.createElement('div');
      box.id = 'modalVariants';
      document.querySelector('.modal-price-row')?.after(box);
    }
    if (!prod || !prod.variacoes.length) { box.innerHTML = ''; return; }
    const { tams, cores } = variantOptions(prod);
    const vs = prod.variacoes;
    const okTam = (t) => vs.some((v) => v.tamanho === t && (!state.selCor || sameCor(v.cor, state.selCor)) && varDisponivel(v));
    const okCor = (c) => vs.some((v) => sameCor(v.cor, c) && (!state.selTam || v.tamanho === state.selTam) && varDisponivel(v));
    box.innerHTML =
      (tams.length
        ? `<div class="var-group"><span class="var-label">Tamanho</span><div class="var-chips">${tams.map((t) => chipHtml('tam', t, okTam(t), state.selTam === t)).join('')}</div></div>`
        : '') +
      (cores.length
        ? `<div class="var-group"><span class="var-label">Cor</span><div class="var-chips">${cores.map((c) => chipHtml('cor', c, okCor(c), !!state.selCor && sameCor(state.selCor, c))).join('')}</div></div>`
        : '') +
      '<p class="var-hint" id="varHint"></p>';
    atualizarBotaoModal();
  }

  window.pickVariant = function (el) {
    const { kind, val } = el.dataset;
    if (kind === 'tam') state.selTam = state.selTam === val ? '' : val;
    else state.selCor = state.selCor && sameCor(state.selCor, val) ? '' : val;
    renderVariantPicker();
  };

  function atualizarBotaoModal() {
    const prod = state.activeProduct;
    const btn = document.getElementById('modalCartBtn');
    if (!prod || !btn) return;
    let bloquear = prod.esgotado;
    let dica = '';
    let aviso = false;

    if (prod.variacoes.length && !prod.esgotado) {
      const { tams, cores } = variantOptions(prod);
      const v = selectedVariation();
      const faltam = [];
      if (tams.length && !state.selTam) faltam.push('o tamanho');
      if (cores.length && !state.selCor) faltam.push('a cor');
      if (!v) {
        bloquear = true;
        dica = faltam.length ? `Escolha ${faltam.join(' e ')} para continuar.` : 'Combinação indisponível.';
      } else if (!varDisponivel(v)) {
        bloquear = true;
        dica = 'Essa opção está esgotada.';
        aviso = true;
      } else if (v.estoque !== null && v.estoque !== undefined && Number(v.estoque) <= LOW_STOCK) {
        dica = Number(v.estoque) === 1 ? 'Última unidade desta opção.' : `Restam ${v.estoque} unidades desta opção.`;
        aviso = true;
      }
    }

    btn.disabled = bloquear;
    btn.style.opacity = bloquear ? '.5' : '';
    btn.style.cursor = bloquear ? 'not-allowed' : '';
    const hint = document.getElementById('varHint');
    if (hint) {
      hint.textContent = dica;
      hint.classList.toggle('warn', aviso);
    }
  }

  window.selectModalThumb = function (url, el) {
    state.activeImage = url;
    const imgEl = document.getElementById('modalImg');
    if (imgEl) imgEl.src = url;
    document.querySelectorAll('.modal-thumb').forEach((t) => t.classList.remove('active'));
    el?.classList.add('active');
  };

  window.closeModal = function () {
    const overlay = document.getElementById('modalOverlay');
    if (overlay) {
      overlay.classList.remove('open');
      overlay.style.display = 'none';
    }
  };

  window.closeModalOutside = function (ev) {
    if (ev.target && ev.target.id === 'modalOverlay') window.closeModal();
  };

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') window.closeModal();
  });

  /* ── CARRINHO ── */
  window.toggleCart = function () {
    const drawer = document.getElementById('cartDrawer');
    const overlay = document.getElementById('cartOverlay');
    const isOpen = drawer?.classList.toggle('open');
    overlay?.classList.toggle('open', Boolean(isOpen));
  };

  window.addToCartById = function (id) {
    const prod = findProduct(id);
    if (!prod) return;
    if (prod.variacoes.length) { location.href = produtoHref(prod); return; }
    addItemToCart(prod);
  };

  window.addToCartFromModal = function () {
    const prod = state.activeProduct;
    if (!prod) return;
    if (prod.variacoes.length) {
      const v = selectedVariation();
      if (!v) { showToast('Escolha o tamanho e a cor.'); return; }
      addItemToCart(prod, v);
    } else {
      addItemToCart(prod);
    }
  };

  function addItemToCart(prod, variacao) {
    if (prod.esgotado) {
      showToast('Produto esgotado.');
      return;
    }
    const tam = variacao ? variacao.tamanho || '' : '';
    const cor = variacao ? variacao.cor || '' : '';
    if (variacao && !varDisponivel(variacao)) {
      showToast('Essa opção está esgotada.');
      return;
    }
    const limite = variacao
      ? (variacao.estoque === undefined ? null : variacao.estoque)
      : prod.estoque;
    const key = cartKey(prod.id, tam, cor);
    const existing = state.cart.find((item) => item.key === key);
    const atual = existing ? existing.qty : 0;
    if (limite !== null && limite !== undefined && atual + 1 > limite) {
      showToast(`Só temos ${limite} unidade(s) em estoque.`);
      return;
    }
    if (existing) {
      existing.qty += 1;
      existing.estoque = limite ?? null;
    } else {
      state.cart.push({
        key,
        id: prod.id,
        nome: prod.nome,
        tamanho: tam,
        cor,
        preco: prod.preco,
        imagem: prod.imagem || FALLBACK_IMG,
        estoque: limite ?? null,
        qty: 1,
      });
    }
    saveAllToStorage();
    renderCart();
    const lab = varLabel(tam, cor);
    showToast(`${prod.nome}${lab ? ` (${lab})` : ''} adicionado ao carrinho!`);
    if (window.nimariTrack) {
      const pr = parsePriceNum(prod.preco);
      nimariTrack('add_to_cart', { currency: 'BRL', value: pr, items: [{ item_id: String(prod.id), item_name: prod.nome, price: pr, quantity: 1, item_variant: lab || undefined }] });
    }
  }

  window.changeCartQty = function (idx, delta) {
    const item = state.cart[idx];
    if (!item) return;
    const novo = item.qty + delta;
    if (delta > 0 && item.estoque !== null && item.estoque !== undefined && novo > item.estoque) {
      showToast(`Só temos ${item.estoque} unidade(s) em estoque.`);
      return;
    }
    item.qty = novo;
    if (item.qty <= 0) state.cart.splice(idx, 1);
    saveAllToStorage();
    renderCart();
  };

  window.clearCart = function () {
    state.cart = [];
    saveAllToStorage();
    renderCart();
  };

  function renderCart() {
    const $ = (x) => document.getElementById(x);
    const totalQty = state.cart.reduce((acc, i) => acc + (i.qty || 1), 0);
    const totalPrice = state.cart.reduce((acc, i) => acc + parsePriceNum(i.preco) * (i.qty || 1), 0);

    const badge = $('cartBadge');
    if (badge) {
      badge.textContent = String(totalQty);
      badge.style.display = totalQty > 0 ? 'flex' : 'none';
    }
    const sub = $('cartSubtitle');
    if (sub) sub.textContent = `${totalQty} ${totalQty === 1 ? 'item selecionado' : 'itens selecionados'}`;

    if (totalQty === 0) {
      if ($('cartEmpty')) $('cartEmpty').style.display = 'flex';
      if ($('cartList')) $('cartList').innerHTML = '';
      if ($('cartFooter')) $('cartFooter').style.display = 'none';
      return;
    }
    if ($('cartEmpty')) $('cartEmpty').style.display = 'none';
    if ($('cartFooter')) $('cartFooter').style.display = 'block';

    if ($('cartList')) {
      $('cartList').innerHTML = state.cart
        .map((item, idx) => {
          const lab = varLabel(item.tamanho, item.cor);
          return `
          <li class="cart-item">
            <img src="${escapeAttr(item.imagem)}" alt="${escapeAttr(item.nome)}" class="cart-item-img" onerror="this.onerror=null;this.src='${FALLBACK_IMG}'">
            <div class="cart-item-info">
              <p class="cart-item-name">${escapeHtml(item.nome)}</p>
              ${lab ? `<p class="cart-item-var">${escapeHtml(lab)}</p>` : ''}
              <p class="cart-item-price">${formatBRL(parsePriceNum(item.preco) * item.qty)}</p>
              <div class="cart-item-qty">
                <button type="button" onclick="changeCartQty(${idx}, -1)">-</button>
                <span>${item.qty}</span>
                <button type="button" onclick="changeCartQty(${idx}, 1)">+</button>
              </div>
            </div>
          </li>`;
        })
        .join('');
    }
    if ($('cartSubtotal')) $('cartSubtotal').textContent = formatBRL(totalPrice);
    if ($('cartTotal')) $('cartTotal').textContent = formatBRL(totalPrice);
  }

  const CLIENTE_KEY = 'nimari_cliente_v1';

  // Campo de WhatsApp no carrinho (inserido por aqui, sem precisar mexer no index.html)
  function ensureWhatsappField() {
    if (document.getElementById('cartCustomerWpp')) return;
    const addrWrap = document.getElementById('cartCustomerAddress')?.closest('.cart-name-wrap');
    if (!addrWrap) return;
    const wrap = document.createElement('div');
    wrap.className = 'cart-name-wrap';
    wrap.innerHTML =
      '<label class="cart-name-label" for="cartCustomerWpp">Seu WhatsApp *</label>' +
      '<input class="cart-name-input" id="cartCustomerWpp" type="tel" inputmode="numeric" placeholder="(98) 90000-0000" maxlength="20" autocomplete="tel">';
    addrWrap.before(wrap);
    const nota = document.createElement('p');
    nota.className = 'cart-lgpd';
    nota.textContent = 'Usamos seus dados apenas para entregar e acompanhar o seu pedido.';
    addrWrap.after(nota);
  }

  function prefillCliente() {
    try {
      const c = JSON.parse(localStorage.getItem(CLIENTE_KEY) || 'null');
      if (!c) return;
      const set = (id, v) => { const el = document.getElementById(id); if (el && !el.value && v) el.value = v; };
      set('cartCustomerName', c.nome);
      set('cartCustomerWpp', c.whatsapp);
      set('cartCustomerAddress', c.endereco);
    } catch (_) {}
  }

  function saveCliente(nome, whatsapp, endereco) {
    try { localStorage.setItem(CLIENTE_KEY, JSON.stringify({ nome, whatsapp, endereco })); } catch (_) {}
  }

  let enviandoPedido = false;

  window.finalizeOrder = function () {
    enviarPedido();
    return false;
  };

  // Remove do carrinho o que acabou e reduz o que passou do estoque
  function ajustarCarrinho(problemas) {
    problemas.forEach((p) => {
      const idx = state.cart.findIndex(
        (i) => String(i.id) === String(p.id) && (i.tamanho || '') === (p.tamanho || '') && sameCor(i.cor, p.cor)
      );
      if (idx === -1) return;
      if (!p.disponivel || p.disponivel <= 0) {
        state.cart.splice(idx, 1);
      } else {
        state.cart[idx].qty = p.disponivel;
        state.cart[idx].estoque = p.disponivel;
      }
    });
    saveAllToStorage();
    renderCart();
  }

  function abrirWhatsApp(win, url) {
    if (win && !win.closed) {
      try { win.opener = null; } catch (_) {}
      win.location.href = url;
    } else {
      window.location.href = url;
    }
  }

  async function enviarPedido() {
    if (enviandoPedido) return;
    const nameInp = document.getElementById('cartCustomerName');
    const addrInp = document.getElementById('cartCustomerAddress');
    const nome = nameInp ? nameInp.value.trim() : '';
    const end = addrInp ? addrInp.value.trim() : '';
    const wppInp = document.getElementById('cartCustomerWpp');
    const wppDigits = sanitizeDigits(wppInp ? wppInp.value : '');

    if (!state.cart.length) { showToast('Seu carrinho está vazio.'); return; }
    if (!nome) { showToast('Informe seu nome antes de enviar.'); nameInp?.focus(); return; }
    if (wppDigits.length < 10 || wppDigits.length > 13) { showToast('Informe seu WhatsApp com DDD.'); wppInp?.focus(); return; }
    if (!end) { showToast('Informe seu endereço para entrega.'); addrInp?.focus(); return; }

    const phone = state.config.wppNumber || DEFAULT_WPP;
    const btn = document.getElementById('cartFinalizeBtn');
    const textoBtn = btn ? btn.textContent : '';
    if (window.nimariTrack) {
      const itensGA = state.cart.map((i) => ({ item_id: String(i.id), item_name: i.nome, price: parsePriceNum(i.preco), quantity: i.qty, item_variant: varLabel(i.tamanho, i.cor) || undefined }));
      nimariTrack('begin_checkout', { currency: 'BRL', value: itensGA.reduce((a, i) => a + i.price * i.quantity, 0), items: itensGA });
    }
    enviandoPedido = true;
    if (btn) { btn.textContent = 'Registrando pedido...'; btn.style.opacity = '.7'; btn.style.pointerEvents = 'none'; }

    // abre a janela já no clique, para o celular não bloquear o pop-up depois da espera
    const win = window.open('about:blank', '_blank');

    const montarTexto = (numero, itens, total) =>
      [
        numero ? `Olá! Fiz o *pedido #${numero}* na *NIMARI*:` : 'Olá! Gostaria de fazer um pedido na *NIMARI*:',
        '',
        ...itens.map((i) => `• ${i.qty}x ${i.nome}${i.variacao ? ` (${i.variacao})` : ''} — ${formatBRL(i.subtotal)}`),
        '',
        `*Total:* ${formatBRL(total)}`,
        `*Cliente:* ${nome}`,
        `*Endereço:* ${end}`,
      ].join('\n');

    const fechaCarrinho = () => {
      document.getElementById('cartDrawer')?.classList.remove('open');
      document.getElementById('cartOverlay')?.classList.remove('open');
    };

    try {
      let res;
      let data = {};
      try {
        res = await fetch(`${API_URL}/pedidos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nome, whatsapp: wppDigits, endereco: end, itens: state.cart.map((i) => ({ id: i.id, qty: i.qty, tamanho: i.tamanho || '', cor: i.cor || '' })) }),
        });
        data = await res.json().catch(() => ({}));
      } catch (_) {
        res = null; // sem conexão com o servidor
      }

      if (res && res.status === 409 && Array.isArray(data.problemas)) {
        win?.close();
        ajustarCarrinho(data.problemas);
        showToast(`Ajustamos seu carrinho: ${data.detail || 'alguns itens mudaram'}`);
        loadProducts();
        return;
      }
      if (res && res.status >= 400 && res.status < 500) {
        win?.close();
        showToast(data.error || 'Confira os dados do pedido.');
        return;
      }

      if (res && res.ok && data.numero) {
        const url = `https://wa.me/${phone}?text=${encodeURIComponent(montarTexto(data.numero, data.itens, data.total))}`;
        if (window.nimariTrack) {
          nimariTrack('purchase', { transaction_id: String(data.numero), currency: 'BRL', value: Number(data.total) || 0,
            items: (data.itens || []).map((i) => ({ item_name: i.nome, quantity: i.qty, price: i.qty ? Math.round((i.subtotal / i.qty) * 100) / 100 : 0, item_variant: i.variacao || undefined })) });
        }
        saveCliente(nome, wppInp ? wppInp.value.trim() : '', end);
        state.cart = [];
        saveAllToStorage();
        renderCart();
        fechaCarrinho();
        abrirWhatsApp(win, url);
        showToast(`Pedido #${data.numero} registrado!`);
        loadProducts();
        return;
      }

      // Servidor fora do ar: não perde a venda, envia pelo WhatsApp sem registro
      const itensLocais = state.cart.map((i) => ({ qty: i.qty, nome: i.nome, variacao: varLabel(i.tamanho, i.cor), subtotal: parsePriceNum(i.preco) * i.qty }));
      const totalLocal = itensLocais.reduce((acc, i) => acc + i.subtotal, 0);
      abrirWhatsApp(win, `https://wa.me/${phone}?text=${encodeURIComponent(montarTexto('', itensLocais, totalLocal))}`);
      showToast('Pedido enviado pelo WhatsApp (sem registro no sistema).');
    } finally {
      enviandoPedido = false;
      if (btn) { btn.textContent = textoBtn; btn.style.opacity = ''; btn.style.pointerEvents = ''; }
    }
  }

  /* ── CONFIG, MARCAS, WHATSAPP, SOBRE, FAQ, MENU ── */
  function applyWppLinks() {
    const phone = state.config.wppNumber || DEFAULT_WPP;
    document.querySelectorAll('a[data-wpp-plain="1"]').forEach((a) => {
      a.href = `https://wa.me/${phone}?text=${encodeURIComponent('Olá! Vim pelo site da NIMARI!')}`;
    });
    document.querySelectorAll('a[data-wpp-msg]').forEach((a) => {
      a.href = `https://wa.me/${phone}?text=${encodeURIComponent(a.getAttribute('data-wpp-msg') || 'Olá! Vim pelo site da NIMARI!')}`;
    });
  }

  function applyAboutImage() {
    const img = document.getElementById('aboutSectionImg');
    if (img && state.config.aboutImage) {
      img.style.display = '';
      img.src = state.config.aboutImage;
    }
  }

  function renderBrandsCarousel() {
    const track = document.getElementById('brandsTrack');
    if (!track || !Array.isArray(state.config.brands) || state.config.brands.length === 0) return;
    track.innerHTML = [...state.config.brands, ...state.config.brands]
      .map((b) => {
        const nome = escapeHtml(b.nome || 'Marca');
        const logo = b.logo ? `<img class="brand-logo" src="${escapeAttr(b.logo)}" alt="${nome}" onerror="this.style.display='none'">` : '';
        return `<div class="brand-item">${logo}<span class="brand-name">${nome}</span></div>`;
      })
      .join('');
  }

  window.toggleFaq = function (el) {
    const item = el?.closest('.faq-item');
    if (!item) return;
    const ans = item.querySelector('.faq-answer');
    const isOpen = item.classList.toggle('open');
    if (ans) ans.style.maxHeight = isOpen ? `${ans.scrollHeight}px` : '0px';
  };

  window.closeMobile = function () {
    document.getElementById('mobileMenu')?.classList.remove('open');
  };

  async function loadSavedConfig() {
    try {
      const savedCfg = JSON.parse(localStorage.getItem(STORAGE_KEYS.config) || 'null');
      if (savedCfg && typeof savedCfg === 'object') {
        state.config = { ...state.config, ...savedCfg, wppNumber: sanitizeDigits(savedCfg.wppNumber || DEFAULT_WPP) || DEFAULT_WPP };
      }
      const savedCart = JSON.parse(localStorage.getItem(STORAGE_KEYS.cart) || '[]');
      if (Array.isArray(savedCart)) {
        state.cart = savedCart.map((i) => ({ ...i, tamanho: i.tamanho || '', cor: i.cor || '', key: i.key || cartKey(i.id, i.tamanho, i.cor) }));
      }
    } catch (_) {}

    try {
      const res = await fetch(`${API_URL}/config`);
      if (res.ok) {
        const remote = await res.json();
        if (remote && typeof remote === 'object') {
          state.config = {
            ...state.config,
            wppNumber: sanitizeDigits(remote.wppNumber || state.config.wppNumber || DEFAULT_WPP) || DEFAULT_WPP,
            aboutImage: remote.aboutImage ?? state.config.aboutImage ?? '',
            hiddenCategories: Array.isArray(remote.hiddenCategories) ? remote.hiddenCategories : state.config.hiddenCategories,
            brands: Array.isArray(remote.brands) ? remote.brands : state.config.brands,
          };
        }
      }
      saveAllToStorage();
    } catch (_) {}

    applyWppLinks();
    applyAboutImage();
    renderBrandsCarousel();
    renderCart();
  }

  /* ── INICIALIZAÇÃO ── */
  window.addEventListener('DOMContentLoaded', () => {
    const ham = document.getElementById('hamburger');
    const mob = document.getElementById('mobileMenu');
    if (ham && mob) ham.addEventListener('click', () => mob.classList.toggle('open'));
    ensureWhatsappField();
    prefillCliente();
    loadSavedConfig().then(loadSubcats).then(loadProducts).then(() => {
      // vindo da página do produto: abre a sacola
      if (new URLSearchParams(location.search).get('sacola') === '1') {
        history.replaceState(null, '', location.pathname + location.hash);
        const d = document.getElementById('cartDrawer');
        if (d && !d.classList.contains('open')) window.toggleCart();
      }
    });
  });
})();
