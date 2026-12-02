(function () {
  const API = (window.NIMARI_API_URL || '/api').replace(/\/$/, '');
  const FALLBACK_IMG = 'favicon_io/android-chrome-512x512.png';

  const SUBS = {
    cosmeticos: [
      ['pele', 'Cuidados com a Pele'], ['cabelo', 'Cuidados com o Cabelo'],
      ['perf-fem', 'Perfumaria Feminina'], ['perf-masc', 'Perfumaria Masculina'],
      ['infantil-cosm', 'Infantil'], ['outros-cosm', 'Outros'],
    ],
    confeccao: [
      ['intima-fem', 'Moda Íntima Feminina'],['moda-fem', 'Moda Feminina'], ['intima-inf', 'Moda Íntima Infantil'],
      ['sutia', 'Sutiã'], ['calcinha', 'Calcinha'], ['outros-conf', 'Outros'],
    ],
    kit: [['kit-presente', 'Kit Presente']],
  };
  const BADGES = [['none', 'Sem selo'], ['novo', 'Novo'], ['oferta', 'Oferta'], ['vendido', 'Mais vendido'], ['esgotado', 'Esgotado']];
  const CAT_LABEL = { cosmeticos: 'Cosméticos', confeccao: 'Confecção', kit: 'Kit' };

  let produtos = [];
  let editId = null;
  let imagens = [];
  let loteItens = [];

  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const getToken = () => sessionStorage.getItem('nimari_admin_token') || '';
  const brl = (v) => (Number(v) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const numToInput = (v) => (v === null || v === undefined || v === '' ? '' : String(Number(v)).replace('.', ','));

  function toast(msg, isErr) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.toggle('err', Boolean(isErr));
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 3000);
  }

  async function api(path, opts = {}) {
    const headers = new Headers(opts.headers || {});
    const tk = getToken();
    if (tk) headers.set('Authorization', `Bearer ${tk}`);
    if (!(opts.body instanceof FormData) && opts.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const res = await fetch(`${API}${path}`, { ...opts, headers });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && getToken()) {
      sairAdmin();
      $('loginErr').textContent = 'Sessão expirada. Entre novamente.';
      throw new Error('Sessão expirada.');
    }
    if (!res.ok) throw new Error(data.detail || data.error || `Erro ${res.status}`);
    return data;
  }

  /* ── AUTENTICAÇÃO ── */
  function atualizarTela() {
    const logado = Boolean(getToken());
    $('loginBox').classList.toggle('hidden', logado);
    $('panelBox').classList.toggle('hidden', !logado);
    $('btnSair').classList.toggle('hidden', !logado);
    if (logado) { carregarProdutos(); if (window.carregarPedidos) window.carregarPedidos(); }
  }

  window.fazerLogin = async function () {
    const err = $('loginErr');
    const pwd = $('pwdInput').value.trim();
    err.textContent = '';
    if (!pwd) { err.textContent = 'Digite a senha.'; return; }
    try {
      const res = await fetch(`${API}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: pwd }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) { err.textContent = data.error || 'Senha inválida.'; return; }
      sessionStorage.setItem('nimari_admin_token', data.token);
      $('pwdInput').value = '';
      atualizarTela();
    } catch {
      err.textContent = 'Erro de conexão com o servidor.';
    }
  };

  window.sairAdmin = function () {
    sessionStorage.removeItem('nimari_admin_token');
    atualizarTela();
  };

  /* ── ABAS ── */
  window.trocarAba = function (aba) {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === aba));
    ['lista', 'form', 'pedidos', 'clientes', 'lote'].forEach((k) => $(`aba-${k}`).classList.toggle('hidden', k !== aba));
  };

  /* ── LISTA ── */
  window.carregarProdutos = async function () {
    try {
      produtos = await api('/produtos?all=1');
      if (!Array.isArray(produtos)) produtos = [];
      renderLista();
    } catch (e) {
      $('lista').innerHTML = `<p class="msg">Erro ao carregar: ${esc(e.message)}</p>`;
    }
  };

  window.renderLista = function () {
    const q = $('busca').value.trim().toLowerCase();
    const st = $('filtroStatus').value;
    const lista = produtos.filter((p) => {
      if (st === 'ativos' && !p.ativo) return false;
      if (st === 'inativos' && p.ativo) return false;
      if (!q) return true;
      return [p.nome, p.sku, p.categoria, p.marca].some((v) => String(v || '').toLowerCase().includes(q));
    });
    $('contagem').textContent = `${lista.length} de ${produtos.length} produto(s)`;
    if (!lista.length) { $('lista').innerHTML = '<p class="hint" style="padding:14px 6px;">Nenhum produto encontrado.</p>'; return; }

    $('lista').innerHTML = lista.map((p) => {
      const img = p.imagem || FALLBACK_IMG;
      const selo = p.badge && p.badge !== 'none' ? `<span class="pill">${esc(p.badge)}</span>` : '';
      return `
        <div class="row ${p.ativo ? '' : 'inativo'}">
          <img src="${esc(img)}" alt="" onerror="this.onerror=null;this.src='${FALLBACK_IMG}'">
          <div class="info">
            <strong>${esc(p.nome)}${selo}<span class="pill ${p.ativo ? 'on' : ''}">${p.ativo ? 'ativo' : 'inativo'}</span></strong>
            <span>#${p.id} · ${esc(p.sku)} · ${esc(CAT_LABEL[p.categoria] || p.categoria)} · ${brl(p.preco)}${p.estoque === null || p.estoque === undefined ? '' : ' · estoque: ' + p.estoque}${(p.variacoes || []).length ? ' · ' + p.variacoes.length + ' variações' : ''}</span>
          </div>
          <div class="acts" style="display:flex;gap:8px;">
            <button type="button" class="btn sec sm" onclick="alternarAtivo(${p.id})">${p.ativo ? 'Desativar' : 'Ativar'}</button>
            <button type="button" class="btn sm" onclick="editarProduto(${p.id})">Editar</button>
          </div>
        </div>`;
    }).join('');
  };

  window.alternarAtivo = async function (id) {
    const p = produtos.find((x) => x.id === id);
    if (!p) return;
    try {
      await api(`/produtos/${id}`, { method: 'PATCH', body: JSON.stringify({ ativo: !p.ativo }) });
      toast(p.ativo ? 'Produto desativado.' : 'Produto ativado.');
      await carregarProdutos();
    } catch (e) { toast(e.message, true); }
  };

  /* ── FORMULÁRIO ── */
  function preencherSelects() {
    $('f-badge').innerHTML = BADGES.map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    syncSubs();
  }

  window.syncSubs = function (selecionada) {
    const cat = $('f-cat').value;
    $('f-sub').innerHTML =
      '<option value="">(nenhuma)</option>' +
      (SUBS[cat] || []).map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
    if (typeof selecionada === 'string') $('f-sub').value = selecionada;
  };

  function limparForm() {
    editId = null;
    imagens = [];
    ['f-nome', 'f-preco', 'f-antigo', 'f-marca', 'f-estoque', 'f-desc', 'f-wpp', 'f-mp'].forEach((id) => ($(id).value = ''));
    $('f-cat').value = 'cosmeticos';
    syncSubs('');
    $('f-badge').value = 'none';
    $('f-ativo').checked = true;
    $('f-files').value = '';
    $('formMsg').textContent = '';
    variacoes = [];
    $('grade-cores').value = '';
    document.querySelectorAll('#grade-sizes input').forEach((el) => { el.checked = false; });
    renderImagens();
    renderVariacoes();
  }

  window.novoProduto = function () {
    limparForm();
    $('formTitulo').textContent = 'Novo produto';
    $('tabForm').textContent = 'Novo produto';
    $('btnExcluir').classList.add('hidden');
    trocarAba('form');
  };

  window.editarProduto = function (id) {
    const p = produtos.find((x) => x.id === id);
    if (!p) return;
    limparForm();
    editId = p.id;
    $('f-nome').value = p.nome || '';
    $('f-preco').value = numToInput(p.preco);
    $('f-antigo').value = numToInput(p.preco_antigo);
    $('f-cat').value = p.categoria || 'cosmeticos';
    syncSubs(p.subcategoria || '');
    $('f-badge').value = p.badge || 'none';
    $('f-marca').value = p.marca || '';
    $('f-estoque').value = p.estoque ?? '';
    $('f-desc').value = p.descricao || '';
    $('f-wpp').value = p.wpp || '';
    $('f-mp').value = p.mp_link || '';
    $('f-ativo').checked = p.ativo !== false;
    imagens = Array.isArray(p.imagens) && p.imagens.length ? [...p.imagens] : p.imagem ? [p.imagem] : [];
    renderImagens();
    variacoes = (Array.isArray(p.variacoes) ? p.variacoes : []).map((v) => ({ tamanho: v.tamanho || '', cor: v.cor || '', estoque: v.estoque ?? '' }));
    renderVariacoes();
    $('formTitulo').textContent = `Editando #${p.id} · ${p.sku}`;
    $('tabForm').textContent = 'Editando produto';
    $('btnExcluir').classList.remove('hidden');
    trocarAba('form');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  function renderImagens() {
    $('imgs').innerHTML = imagens.map((u, i) => `
      <div class="img-item ${i === 0 ? 'main' : ''}">
        ${i === 0 ? '<span class="tag-main">Principal</span>' : ''}
        <img src="${esc(u)}" alt="" onerror="this.onerror=null;this.src='${FALLBACK_IMG}'">
        <div class="bar">
          <button type="button" title="Tornar principal" onclick="imgPrincipal(${i})">★</button>
          <button type="button" title="Remover" onclick="imgRemover(${i})">✕</button>
        </div>
      </div>`).join('');
  }
  window.imgPrincipal = function (i) {
    const [u] = imagens.splice(i, 1);
    imagens.unshift(u);
    renderImagens();
  };
  window.imgRemover = function (i) {
    imagens.splice(i, 1);
    renderImagens();
  };

  window.enviarImagens = async function (input) {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    const msg = $('formMsg');
    msg.className = 'msg';
    let ok = 0;
    for (let i = 0; i < files.length; i += 1) {
      msg.textContent = `Enviando imagem ${i + 1} de ${files.length}...`;
      try {
        const fd = new FormData();
        fd.append('file', files[i]);
        fd.append('pasta', 'produtos');
        const data = await api('/upload', { method: 'POST', body: fd });
        if (data.url) { imagens.push(data.url); ok += 1; }
      } catch (e) {
        msg.textContent = `Falha na imagem ${i + 1}: ${e.message}`;
        toast(e.message, true);
      }
    }
    input.value = '';
    renderImagens();
    if (ok) { msg.className = 'msg ok'; msg.textContent = `${ok} imagem(ns) enviada(s). Lembre de salvar o produto.`; }
  };

  window.salvarProduto = async function () {
    const msg = $('formMsg');
    msg.className = 'msg';
    msg.textContent = '';
    const nome = $('f-nome').value.trim();
    if (!nome) { msg.textContent = 'Informe o nome do produto.'; $('f-nome').focus(); return; }
    if (!$('f-preco').value.trim()) { msg.textContent = 'Informe o preço.'; $('f-preco').focus(); return; }

    const payload = {
      nome,
      preco: $('f-preco').value.trim(),
      preco_antigo: $('f-antigo').value.trim(),
      categoria: $('f-cat').value,
      subcategoria: $('f-sub').value,
      badge: $('f-badge').value,
      marca: $('f-marca').value.trim(),
      descricao: $('f-desc').value.trim(),
      wpp: $('f-wpp').value.trim(),
      mp_link: $('f-mp').value.trim(),
      estoque: $('f-estoque').value.trim(),
      variacoes: variacoes.map((v) => ({ tamanho: v.tamanho || '', cor: String(v.cor || '').trim(), estoque: v.estoque })),
      ativo: $('f-ativo').checked,
      imagem: imagens[0] || '',
      imagens: [...imagens],
    };

    const btn = $('btnSalvar');
    btn.disabled = true;
    try {
      if (editId) {
        await api(`/produtos/${editId}`, { method: 'PUT', body: JSON.stringify(payload) });
        toast('Produto atualizado!');
      } else {
        await api('/produtos', { method: 'POST', body: JSON.stringify(payload) });
        toast('Produto cadastrado!');
      }
      await carregarProdutos();
      trocarAba('lista');
    } catch (e) {
      msg.textContent = `Erro: ${e.message}`;
    } finally {
      btn.disabled = false;
    }
  };

  window.excluirProduto = async function () {
    if (!editId) return;
    const p = produtos.find((x) => x.id === editId);
    if (!confirm(`Excluir definitivamente "${p ? p.nome : '#' + editId}"?\n\nDica: use "Desativar" se quiser apenas esconder da vitrine.`)) return;
    try {
      await api(`/produtos/${editId}`, { method: 'DELETE' });
      toast('Produto excluído.');
      await carregarProdutos();
      trocarAba('lista');
    } catch (e) { $('formMsg').textContent = `Erro: ${e.message}`; }
  };

  /* ── IMPORTAÇÃO EM LOTE ── */
  const fmtVariacoesCelula = (vs) =>
    (Array.isArray(vs) ? vs : []).map((v) => `${v.tamanho || ''}/${v.cor || ''}/${v.estoque ?? ''}`).join('; ');

  function parseVariacoesCelula(txt) {
    return String(txt || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((parte) => {
        const [tamanho = '', cor = '', estoque = ''] = parte.split('/').map((x) => x.trim());
        return { tamanho, cor, estoque };
      });
  }

  window.baixarProdutos = function () {
    if (!window.XLSX) return toast('Biblioteca de planilha não carregou.', true);
    const linhas = produtos.length
      ? produtos.map((p) => {
          const temVar = Array.isArray(p.variacoes) && p.variacoes.length > 0;
          const imgs = Array.isArray(p.imagens) && p.imagens.length ? p.imagens : p.imagem ? [p.imagem] : [];
          return {
            codigo: p.sku,
            nome: p.nome,
            preco: Number(p.preco),
            preco_antigo: p.preco_antigo ?? '',
            categoria: p.categoria,
            subcategoria: p.subcategoria || '',
            marca: p.marca || '',
            descricao: p.descricao || '',
            imagem: imgs.join('; '),
            selo: p.badge && p.badge !== 'none' ? p.badge : '',
            estoque: temVar ? '' : p.estoque ?? '',
            variacoes: fmtVariacoesCelula(p.variacoes),
            ativo: p.ativo === false ? 'Não' : 'Sim',
          };
        })
      : [
          { codigo: '', nome: 'Sabonete Líquido', preco: 39.9, preco_antigo: 49.9, categoria: 'cosmeticos', subcategoria: 'pele', marca: '', descricao: 'Hidratação diária', imagem: '', selo: 'novo', estoque: 10, variacoes: '', ativo: 'Sim' },
          { codigo: '', nome: 'Baby Doll Carol', preco: 75, preco_antigo: '', categoria: 'confeccao', subcategoria: 'intima-fem', marca: '', descricao: 'Conforto e elegância', imagem: '', selo: '', estoque: '', variacoes: 'M/Preto/2; G/Preto/1', ativo: 'Sim' },
        ];
    const ws = XLSX.utils.json_to_sheet(linhas);
    ws['!cols'] = [14, 34, 10, 12, 12, 16, 14, 40, 40, 10, 9, 36, 7].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Produtos');
    XLSX.writeFile(wb, `produtos_nimari_${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast(produtos.length ? `${produtos.length} produto(s) exportado(s).` : 'Modelo baixado (ainda não há produtos).');
  };

  window.lerArquivoLote = function (file) {
    if (!file) return;
    if (!window.XLSX) return toast('Biblioteca de planilha não carregou.', true);
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const wb = XLSX.read(new Uint8Array(e.target.result), { type: 'array' });
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
        const ativoDaLinha = (v) => {
          const t = String(v ?? '').trim().toLowerCase();
          if (!t) return undefined; // coluna ausente/vazia: não mexe no status do produto
          return !['nao', 'não', 'n', '0', 'false', 'inativo'].includes(t);
        };
        loteItens = rows
          .map((r) => {
            const imgs = String(r.imagem || '').split(';').map((x) => x.trim()).filter(Boolean);
            return {
              sku: String(r.codigo || r.sku || '').trim(),
              nome: String(r.nome || r.name || '').trim(),
              preco: r.preco !== '' ? r.preco : r.price ?? 0,
              preco_antigo: r.preco_antigo ?? r.priceOld ?? '',
              categoria: String(r.categoria || 'cosmeticos').trim(),
              subcategoria: String(r.subcategoria || '').trim(),
              marca: String(r.marca || '').trim(),
              descricao: String(r.descricao || '').trim(),
              imagem: imgs[0] || '',
              imagens: imgs,
              badge: String(r.selo || r.badge || 'none').trim().toLowerCase() || 'none',
              estoque: r.estoque ?? '',
              variacoes: parseVariacoesCelula(r.variacoes),
              ativo: ativoDaLinha(r.ativo),
            };
          })
          .filter((x) => x.nome);
      } catch {
        loteItens = [];
        $('loteMsg').textContent = 'Não consegui ler esse arquivo.';
      }
      $('lotePreview').innerHTML = loteItens.length
        ? `<strong>${loteItens.length}</strong> produto(s) prontos para importar (mostrando 10):` +
          '<table><thead><tr><th>Nome</th><th>Preço</th><th>Categoria</th><th>Selo</th></tr></thead><tbody>' +
          loteItens.slice(0, 10).map((i) => `<tr><td>${esc(i.nome)}</td><td>${esc(i.preco)}</td><td>${esc(i.categoria)}</td><td>${esc(i.badge)}</td></tr>`).join('') +
          '</tbody></table>'
        : '<p class="hint">Nenhuma linha com nome encontrada.</p>';
      $('btnLote').classList.toggle('hidden', !loteItens.length);
    };
    reader.readAsArrayBuffer(file);
  };

  window.enviarLote = async function () {
    const msg = $('loteMsg');
    msg.className = 'msg';
    if (!loteItens.length) return;
    msg.textContent = 'Importando...';
    $('btnLote').disabled = true;
    try {
      const data = await api('/produtos/batch', { method: 'POST', body: JSON.stringify({ produtos: loteItens }) });
      msg.className = 'msg ok';
      msg.textContent = `Concluído: ${data.criados} novo(s) e ${data.atualizados} atualizado(s).`;
      loteItens = [];
      $('lotePreview').innerHTML = '';
      $('btnLote').classList.add('hidden');
      $('loteFile').value = '';
      await carregarProdutos();
    } catch (e) {
      msg.textContent = `Nada foi importado.\n${e.message}`;
    } finally {
      $('btnLote').disabled = false;
    }
  };

  /* ── VARIAÇÕES (tamanho e cor) ── */
  let variacoes = [];
  const TAMANHOS = ['PP', 'P', 'M', 'G', 'GG', 'Único'];

  function somaVariacoes() {
    if (!variacoes.length) return null;
    let soma = 0;
    for (const v of variacoes) {
      if (v.estoque === '' || v.estoque === null || v.estoque === undefined) return null;
      const n = Number(v.estoque);
      if (!Number.isFinite(n)) return null;
      soma += n;
    }
    return soma;
  }

  function renderVariacoes() {
    const box = $('variacoes');
    box.innerHTML = variacoes.length
      ? variacoes.map((v, i) => `
        <div class="var-row">
          <select onchange="updVar(${i}, 'tamanho', this.value)">
            <option value="">Sem tamanho</option>
            ${TAMANHOS.map((t) => `<option value="${t}" ${v.tamanho === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
          <input value="${esc(v.cor)}" placeholder="Cor" maxlength="40" onchange="updVar(${i}, 'cor', this.value)">
          <input value="${esc(v.estoque)}" placeholder="Estoque" inputmode="numeric" onchange="updVar(${i}, 'estoque', this.value)">
          <button type="button" class="btn del sm" onclick="removerVariacao(${i})">✕</button>
        </div>`).join('')
      : '<p class="hint">Nenhuma variação. O produto usa apenas o campo Estoque.</p>';

    const campo = $('f-estoque');
    const tem = variacoes.length > 0;
    campo.disabled = tem;
    if (tem) {
      const soma = somaVariacoes();
      campo.value = soma === null ? '' : soma;
      campo.placeholder = 'Soma das variações';
    } else {
      campo.placeholder = 'Em branco = não controlar';
    }
  }

  window.updVar = function (i, campo, valor) {
    if (!variacoes[i]) return;
    variacoes[i][campo] = valor;
    renderVariacoes();
  };

  window.addVariacao = function () {
    variacoes.push({ tamanho: '', cor: '', estoque: '' });
    renderVariacoes();
  };

  window.removerVariacao = function (i) {
    variacoes.splice(i, 1);
    renderVariacoes();
  };

  window.gerarGrade = function () {
    const tams = [...document.querySelectorAll('#grade-sizes input:checked')].map((el) => el.value);
    const cores = $('grade-cores').value.split(',').map((s) => s.trim()).filter(Boolean);
    if (!tams.length && !cores.length) { toast('Marque tamanhos e/ou informe cores.', true); return; }
    let novos = 0;
    for (const t of tams.length ? tams : ['']) {
      for (const c of cores.length ? cores : ['']) {
        if (variacoes.some((v) => v.tamanho === t && String(v.cor).toLowerCase() === c.toLowerCase())) continue;
        variacoes.push({ tamanho: t, cor: c, estoque: '' });
        novos += 1;
      }
    }
    variacoes.sort((a, b) => TAMANHOS.indexOf(a.tamanho) - TAMANHOS.indexOf(b.tamanho) || String(a.cor).localeCompare(String(b.cor), 'pt-BR'));
    renderVariacoes();
    toast(`${novos} variação(ões) criada(s). Preencha o estoque de cada uma.`);
  };

  /* ── CLIENTES ── */
  let clientes = [];
  let clienteId = null;

  const fmtWpp = (d) => {
    const n = String(d || '');
    if (n.startsWith('55') && (n.length === 12 || n.length === 13)) {
      const rest = n.slice(4);
      const corpo = rest.length === 9 ? `${rest.slice(0, 5)}-${rest.slice(5)}` : `${rest.slice(0, 4)}-${rest.slice(4)}`;
      return `(${n.slice(2, 4)}) ${corpo}`;
    }
    return n;
  };

  window.abrirClientes = function () {
    trocarAba('clientes');
    carregarClientes();
  };

  window.carregarClientes = async function () {
    try {
      const lista = await api('/clientes');
      clientes = Array.isArray(lista) ? lista : [];
      renderClientes();
    } catch (e) {
      $('listaClientes').innerHTML = `<p class="msg">Erro ao carregar: ${esc(e.message)}</p>`;
    }
  };

  window.renderClientes = function () {
    const q = $('buscaClientes').value.trim().toLowerCase();
    const qd = q.replace(/\D/g, '');
    const lista = clientes.filter(
      (c) => !q || c.nome.toLowerCase().includes(q) || (c.cidade || '').toLowerCase().includes(q) || (qd && c.whatsapp.includes(qd))
    );
    $('contagemClientes').textContent = `${lista.length} de ${clientes.length} cliente(s)`;
    if (!lista.length) { $('listaClientes').innerHTML = '<p class="hint" style="padding:10px 4px;">Nenhuma cliente encontrada.</p>'; return; }
    $('listaClientes').innerHTML = lista.map((c) => `
      <div class="row">
        <div class="info">
          <strong>${esc(c.nome)}</strong>
          <span>${esc(fmtWpp(c.whatsapp) || 'sem WhatsApp')}${c.cidade ? ' · ' + esc(c.cidade) : ''} · ${c.pedidos} pedido(s) · ${brl(c.total_gasto)}</span>
        </div>
        <div class="acts"><button type="button" class="btn sec sm" onclick="abrirCliente(${c.id})">Abrir</button></div>
      </div>`).join('');
  };

  function mostrarFormCliente(c) {
    clienteId = c ? c.id : null;
    $('c-nome').value = c ? c.nome : '';
    $('c-wpp').value = c ? fmtWpp(c.whatsapp) : '';
    $('c-cidade').value = c ? c.cidade : '';
    $('c-end').value = c ? c.endereco : '';
    $('c-obs').value = c ? c.observacoes : '';
    $('clienteTitulo').textContent = c ? `Cliente: ${c.nome}` : 'Nova cliente';
    $('c-excluir').classList.toggle('hidden', !c);
    const chamar = $('c-chamar');
    chamar.classList.toggle('hidden', !(c && c.whatsapp));
    if (c && c.whatsapp) chamar.href = `https://wa.me/${c.whatsapp}`;
    $('clienteMsg').textContent = '';
    $('clienteHistorico').innerHTML = '';
    $('formCliente').classList.remove('hidden');
  }

  window.novoCliente = function () {
    mostrarFormCliente(null);
    $('formCliente').scrollIntoView({ behavior: 'smooth' });
  };

  window.fecharCliente = function () {
    clienteId = null;
    $('formCliente').classList.add('hidden');
  };

  window.abrirCliente = async function (id) {
    try {
      const c = await api(`/clientes/${id}`);
      mostrarFormCliente(c);
      const h = c.historico || [];
      $('clienteHistorico').innerHTML = h.length
        ? `<h4 style="margin:16px 0 6px;">Histórico de pedidos</h4>` + h.map((p) => `
            <div class="hist">
              <span>#${esc(p.numero)} · ${esc(fmtData(p.created_at))} · <span class="st st-${esc(p.status)}">${esc(STATUS_LABEL[p.status] || p.status)}</span></span>
              <strong>${brl(p.total)}</strong>
            </div>`).join('')
        : '<p class="hint" style="margin-top:14px;">Sem pedidos ainda.</p>';
      $('formCliente').scrollIntoView({ behavior: 'smooth' });
    } catch (e) { toast(e.message, true); }
  };

  window.salvarCliente = async function () {
    const msg = $('clienteMsg');
    msg.className = 'msg';
    const body = {
      nome: $('c-nome').value.trim(),
      whatsapp: $('c-wpp').value.trim(),
      cidade: $('c-cidade').value.trim(),
      endereco: $('c-end').value.trim(),
      observacoes: $('c-obs').value.trim(),
    };
    if (!body.nome) { msg.textContent = 'Informe o nome da cliente.'; return; }
    try {
      if (clienteId) await api(`/clientes/${clienteId}`, { method: 'PUT', body: JSON.stringify(body) });
      else await api('/clientes', { method: 'POST', body: JSON.stringify(body) });
      toast('Cliente salva!');
      fecharCliente();
      await carregarClientes();
    } catch (e) { msg.textContent = `Erro: ${e.message}`; }
  };

  window.excluirCliente = async function () {
    if (!clienteId) return;
    const c = clientes.find((x) => x.id === clienteId);
    if (!confirm(`Excluir a cliente "${c ? c.nome : '#' + clienteId}"?`)) return;
    try {
      await api(`/clientes/${clienteId}`, { method: 'DELETE' });
      toast('Cliente excluída.');
      fecharCliente();
      await carregarClientes();
    } catch (e) { $('clienteMsg').textContent = `Erro: ${e.message}`; }
  };

  /* ── PEDIDOS ── */
  let pedidos = [];
  let ultimoNovos = null;
  const STATUS_LABEL = { novo: 'Novo', separado: 'Separado', entregue: 'Entregue', cancelado: 'Cancelado' };
  const fmtData = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

  window.abrirPedidos = function () {
    trocarAba('pedidos');
    carregarPedidos();
  };

  window.carregarPedidos = async function (silencioso) {
    try {
      const lista = await api('/pedidos');
      pedidos = Array.isArray(lista) ? lista : [];
      const novos = pedidos.filter((p) => p.status === 'novo').length;
      if (silencioso === true && ultimoNovos !== null && novos > ultimoNovos) toast('Novo pedido recebido!');
      ultimoNovos = novos;
      renderPedidos();
    } catch (e) {
      if (silencioso !== true) $('listaPedidos').innerHTML = `<p class="msg">Erro ao carregar: ${esc(e.message)}</p>`;
    }
  };

  window.renderPedidos = function () {
    const novos = pedidos.filter((p) => p.status === 'novo').length;
    const badge = $('badgePedidos');
    badge.textContent = novos;
    badge.classList.toggle('hidden', !novos);

    const f = $('filtroPedidos').value;
    const lista = pedidos.filter((p) => {
      if (f === 'todos') return true;
      if (f === 'abertos') return p.status === 'novo' || p.status === 'separado';
      return p.status === f;
    });
    if (!lista.length) { $('listaPedidos').innerHTML = '<p class="hint" style="padding:10px 4px;">Nenhum pedido nesta lista.</p>'; return; }

    $('listaPedidos').innerHTML = lista.map((p) => {
      const itens = (p.itens || []).map((i) => `<li><span>${esc(i.qty)}x ${esc(i.nome)}${i.variacao ? ' (' + esc(i.variacao) + ')' : ''}</span><span>${brl(i.subtotal)}</span></li>`).join('');
      const acoes = [];
      if (p.status === 'novo') acoes.push(`<button type="button" class="btn sm" onclick="mudarStatus(${p.id}, 'separado')">Marcar como separado</button>`);
      if (p.status === 'separado') acoes.push(`<button type="button" class="btn sm" onclick="mudarStatus(${p.id}, 'entregue')">Marcar como entregue</button>`);
      if (p.status === 'novo' || p.status === 'separado') acoes.push(`<button type="button" class="btn del sm" onclick="mudarStatus(${p.id}, 'cancelado')">Cancelar pedido</button>`);
      return `
        <div class="pedido">
          <div class="pedido-head">
            <strong>#${esc(p.numero)} · ${esc(p.cliente_nome)}</strong>
            <span><span class="st st-${esc(p.status)}">${esc(STATUS_LABEL[p.status] || p.status)}</span></span>
          </div>
          <div class="hint">${esc(fmtData(p.created_at))}${p.cliente_whatsapp ? ' · <a href="https://wa.me/' + esc(p.cliente_whatsapp) + '" target="_blank" rel="noopener" style="color:#9fe0bb">' + esc(fmtWpp(p.cliente_whatsapp)) + '</a>' : ''}</div>
          <ul>${itens}<li><strong>Total</strong><strong>${brl(p.total)}</strong></li></ul>
          <div class="end">Entrega: ${esc(p.cliente_endereco)}</div>
          <div class="acts">${acoes.join('')}</div>
        </div>`;
    }).join('');
  };

  window.mudarStatus = async function (id, status) {
    const p = pedidos.find((x) => x.id === id);
    if (status === 'cancelado' && !confirm(`Cancelar o pedido #${p ? p.numero : id}?\n\nO estoque dos itens será devolvido e o pedido não poderá ser reaberto.`)) return;
    try {
      await api(`/pedidos/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
      toast(status === 'cancelado' ? 'Pedido cancelado e estoque devolvido.' : `Pedido marcado como ${STATUS_LABEL[status].toLowerCase()}.`);
      await carregarPedidos();
      carregarProdutos();
    } catch (e) { toast(e.message, true); }
  };

  window.addEventListener('DOMContentLoaded', () => {
    preencherSelects();
    atualizarTela();
    setInterval(() => { if (getToken()) carregarPedidos(true); }, 60000);
  });
})();
