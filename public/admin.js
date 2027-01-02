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
    $('shell').classList.toggle('logged', logado);
    $('btnSair').classList.add('hidden'); // a saída fica no menu quando logado
    $('btnVitrine').classList.toggle('hidden', logado);
    $('topBar').classList.toggle('hidden', !logado && false);
    if (logado) { carregarProdutos(); window.abrirPainel(); if (window.carregarVendas) window.carregarVendas(true); }
    else { $('pgTitulo').textContent = 'Painel Administrativo · NIMARI'; $('pgSub').textContent = 'Acesso restrito'; $('btnNovaVenda').classList.add('hidden'); }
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
    const menu = aba === 'form' || aba === 'lote' || aba === 'etiquetas' ? 'lista' : aba;
    document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === menu));
    ['painel', 'lista', 'form', 'vendas', 'clientes', 'config', 'lote', 'relatorios', 'categorias', 'etiquetas', 'promo'].forEach((k) => $(`aba-${k}`).classList.toggle('hidden', k !== aba));
    const T = {
      painel: ['Painel inicial', 'Visão geral da loja'], lista: ['Produtos', 'Catálogo e estoque'],
      form: ['Produto', 'Cadastro e edição'], etiquetas: ['Etiquetas e bipe', 'Códigos de barras, impressão e entrada de estoque'], lote: ['Importar planilha', 'Cadastro em lote'],
      vendas: ['Vendas', 'Pedidos, pagamentos e recibos'], clientes: ['Clientes', 'Cadastro e histórico'],
      config: ['Configurações', 'Dados da loja, recibo e backup'], categorias: ['Subcategorias', 'Criar, renomear e organizar'], promo: ['Promoção relâmpago', 'Desconto por tempo limitado'], relatorios: ['Relatórios', 'Vendas, lucro e desempenho'],
    }[aba] || ['Painel', ''];
    $('pgTitulo').textContent = T[0];
    $('pgSub').textContent = T[1];
    $('btnNovaVenda').classList.toggle('hidden', !['painel', 'vendas', 'clientes'].includes(aba));
    window.scrollTo(0, 0);
  };


  /* ── PAINEL INICIAL ── */
  const MESES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const pnData = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
  const ORIGEM_PN = { site: 'Site', whatsapp: 'WhatsApp', instagram: 'Instagram', presencial: 'Presencial', outro: 'Outro' };


  /* ── RELATÓRIOS ── */
  let rpPeriodo = 'mes';
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const CAT_RP = { cosmeticos: 'Cosméticos', confeccao: 'Confecção', kit: 'Kit', outros: 'Sem categoria' };
  function intervalo() {
    const h = new Date(); const y = h.getFullYear(), m = h.getMonth();
    if (rpPeriodo === 'ant') return [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))];
    if (rpPeriodo === '3m') return [iso(new Date(y, m - 2, 1)), iso(h)];
    if (rpPeriodo === 'ano') return [iso(new Date(y, 0, 1)), iso(h)];
    if (rpPeriodo === 'per') return [$('rpDe').value, $('rpAte').value];
    return [iso(new Date(y, m, 1)), iso(h)];
  }
  window.abrirRelatorios = function () {
    trocarAba('relatorios');
    document.querySelectorAll('#rpChips button').forEach((b) => { b.onclick = () => {
      rpPeriodo = b.dataset.p;
      document.querySelectorAll('#rpChips button').forEach((x) => x.classList.toggle('on', x === b));
      $('rpRange').classList.toggle('hidden', rpPeriodo !== 'per');
      if (rpPeriodo !== 'per') carregarRelatorios();
    }; });
    if (!$('rpDe').value) { const [a, b] = [iso(new Date(new Date().getFullYear(), new Date().getMonth(), 1)), iso(new Date())]; $('rpDe').value = a; $('rpAte').value = b; }
    carregarRelatorios();
  };
  window.carregarRelatorios = async function () {
    const box = $('relConteudo');
    const [de, ate] = intervalo();
    if (!de || !ate) { box.innerHTML = '<p class="msg">Escolha as duas datas.</p>'; return; }
    box.innerHTML = '<p class="hint">Carregando...</p>';
    try { box.innerHTML = renderRelatorio(await api(`/relatorios?de=${de}&ate=${ate}`)); }
    catch (e) { box.innerHTML = `<p class="msg">Erro ao carregar: ${esc(e.message)}</p>`; }
  };
  function renderRelatorio(d) {
    const r = d.resumo;
    const lin = (arr, fn, vazio) => (arr.length ? arr.map(fn).join('') : `<div class="pn-vazio">${vazio}</div>`);
    const kpis = `<div class="kpis k4">
      <div class="kpi destaque"><small>Vendas no período</small><strong>${brl(r.vendas_total)}</strong><span>${r.vendas_qtd} venda(s) · ${r.unidades} un.</span></div>
      <div class="kpi"><small>Ticket médio</small><strong>${brl(r.ticket_medio)}</strong><span>por venda</span></div>
      <div class="kpi"><small>Lucro bruto</small><strong>${r.lucro === null ? '—' : brl(r.lucro)}</strong><span>${r.margem === null ? 'cadastre o custo dos produtos' : `margem de ${String(r.margem).replace('.', ',')}%`}</span></div>
      <div class="kpi"><small>Descontos dados</small><strong>${brl(r.descontos)}</strong><span>entregas cobradas: ${brl(r.entregas)}</span></div>
    </div>`;
    const aviso = r.itens_sem_custo && r.lucro !== null
      ? `<div class="rp-aviso">${r.itens_sem_custo} item(ns) vendido(s) sem custo cadastrado ficaram fora do cálculo de lucro. O lucro é dos itens, antes de descontos e entrega.</div>` : '';

    const MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
    const base = new Date(`${d.ate}T12:00:00`); const serie = [];
    for (let i = 11; i >= 0; i--) {
      const dt = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const ch = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const a = d.meses.find((x) => x.mes === ch);
      serie.push({ rot: MES[dt.getMonth()], total: a ? a.total : 0, atual: i === 0 });
    }
    const max = Math.max(...serie.map((x) => x.total), 1);
    const graf = `<div class="bars">${serie.map((x) => `<div class="bar-col ${x.atual ? 'atual' : ''}" title="${brl(x.total)}"><div class="b" style="height:${Math.max((x.total / max) * 100, 2)}%"></div><span>${x.rot}</span></div>`).join('')}</div>`;

    const prod = d.produtos.length ? `<table class="rp-tab"><thead><tr><th>Produto</th><th class="r">Qtd</th><th class="r">Receita</th><th class="r">Lucro</th></tr></thead><tbody>${d.produtos.map((p, i) =>
      `<tr><td>${i + 1}. ${esc(p.nome)}</td><td class="r">${p.qtd}</td><td class="r">${brl(p.receita)}</td><td class="r">${p.lucro === null ? '—' : brl(p.lucro)}${p.lucro !== null && !p.tem_custo ? '*' : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="pn-vazio">Sem vendas no período.</div>';
    const cli = d.clientes.length ? `<table class="rp-tab"><thead><tr><th>Cliente</th><th class="r">Vendas</th><th class="r">Total</th></tr></thead><tbody>${d.clientes.map((c, i) =>
      `<tr><td>${i + 1}. ${esc(c.nome)}<small>última compra em ${pnData(c.ultima)}</small></td><td class="r">${c.vendas}</td><td class="r">${brl(c.total)}</td></tr>`).join('')}</tbody></table>` : '<div class="pn-vazio">Sem vendas no período.</div>';
    const cats = lin(d.categorias, (c) => `<div class="pn-item"><div><strong>${esc(CAT_RP[c.categoria] || c.categoria)}</strong><small>${c.qtd} un.</small></div><div class="v">${brl(c.receita)}</div></div>`, 'Sem vendas no período.');
    const orig = lin(d.origens, (o) => `<div class="pn-item"><div><strong>${esc(ORIGEM_PN[o.origem] || o.origem)}</strong><small>${o.qtd} venda(s)</small></div><div class="v">${brl(o.total)}</div></div>`, 'Sem vendas no período.');
    const meios = lin(d.meios, (m) => `<div class="pn-item"><div><strong>${esc(m.meio)}</strong><small>${m.qtd} pagamento(s)</small></div><div class="v">${brl(m.total)}</div></div>`, 'Nenhum pagamento no período.');
    const par = d.parados.itens.length
      ? `<p class="hint" style="margin-bottom:8px;">${d.parados.total} produto(s) com estoque sem vender há 60 dias · ${brl(d.parados.valor)} parados</p>` + d.parados.itens.map((p) => `<div class="pn-item clic" onclick="editarProduto(${p.id})"><div><strong>${esc(p.nome)}</strong><small>${p.estoque} un. em estoque</small></div><div class="v">${brl(p.parado)}</div></div>`).join('')
      : '<div class="pn-vazio">Nenhum produto parado. Bom sinal.</div>';

    return `<p class="hint" style="margin-bottom:12px;">${pnData(d.de)} a ${pnData(d.ate)}. Vendas canceladas não entram.</p>${kpis}${aviso}
      <div class="pn-grid">
        <div class="pn-card wide"><h3>Vendas por mês · 12 meses até ${pnData(d.ate)}</h3>${graf}</div>
        <div class="pn-card wide"><h3>Produtos mais vendidos</h3>${prod}</div>
        <div class="pn-card wide"><h3>Melhores clientes</h3>${cli}</div>
        <div class="pn-card"><h3>Por categoria</h3>${cats}</div>
        <div class="pn-card"><h3>Por origem da venda</h3>${orig}</div>
        <div class="pn-card"><h3>Recebido por forma de pagamento</h3>${meios}</div>
        <div class="pn-card"><h3>Estoque parado</h3>${par}</div>
      </div>`;
  }

  /* ── BACKUP ── */
  window.baixarBackup = async function (tipo) {
    const msg = $('bkMsg'); msg.textContent = 'Gerando backup...';
    try {
      const d = await api('/backup');
      const dia = new Date().toISOString().slice(0, 10);
      if (tipo === 'json') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' }));
        a.download = `nimari-backup-${dia}.json`; document.body.appendChild(a); a.click(); a.remove();
      } else {
        if (!window.XLSX) throw new Error('Biblioteca de planilha não carregou.');
        const wb = XLSX.utils.book_new();
        const add = (nome, linhas) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(linhas.length ? linhas : [{}]), nome);
        add('Produtos', d.produtos.map((p) => ({ codigo: p.sku, gtin: p.gtin || '', nome: p.nome, categoria: p.categoria, subcategoria: p.subcategoria, marca: p.marca, preco: Number(p.preco), custo: p.custo ?? '', estoque: p.estoque ?? '', ativo: p.ativo ? 'Sim' : 'Não', variacoes: JSON.stringify(p.variacoes || []) })));
        add('Clientes', d.clientes_loja.map((c) => ({ nome: c.nome, whatsapp: c.whatsapp, endereco: c.endereco })));
        add('Vendas', d.pedidos_loja.map((v) => ({ numero: String(v.id).padStart(4, '0'), data: String(v.data_venda || '').slice(0, 10), cliente: v.cliente_nome, whatsapp: v.cliente_whatsapp, origem: v.origem, status: v.status, subtotal: Number(v.subtotal), desconto: Number(v.desconto || 0), entrega: Number(v.taxa_entrega || 0), total: Number(v.total), vencimento: String(v.vencimento || '').slice(0, 10), observacoes: v.observacoes || '' })));
        add('Itens das vendas', d.pedidos_loja.flatMap((v) => (v.itens || []).map((i) => ({ venda: String(v.id).padStart(4, '0'), produto: i.nome, variacao: i.variacao || '', qtd: i.qty, preco: i.preco, subtotal: i.subtotal, custo: i.custo ?? '' }))));
        add('Pagamentos', d.pagamentos_loja.map((p) => ({ venda: String(p.venda_id).padStart(4, '0'), data: String(p.data || '').slice(0, 10), meio: p.meio, valor: Number(p.valor), estornado: p.estornado ? 'Sim' : 'Não', observacao: p.observacao || '' })));
        XLSX.writeFile(wb, `nimari-backup-${dia}.xlsx`);
      }
      try { localStorage.setItem('nimari_ultimo_backup', new Date().toISOString()); } catch (_) { /* sem storage */ }
      msg.textContent = `Backup baixado: ${d.contagem.produtos} produtos, ${d.contagem.clientes_loja} clientes, ${d.contagem.pedidos_loja} vendas, ${d.contagem.pagamentos_loja} pagamentos.`;
      $('bkUltimo').textContent = `Último backup baixado neste aparelho: ${new Date().toLocaleString('pt-BR')}.`;
    } catch (e) { msg.textContent = `Erro: ${e.message}`; }
  };

  window.abrirPainel = async function () {
    trocarAba('painel');
    const box = $('painelConteudo');
    try {
      const d = await api('/painel');
      box.innerHTML = renderPainel(d);
    } catch (e) {
      box.innerHTML = `<p class="msg">Erro ao carregar o painel: ${esc(e.message)}</p>`;
    }
  };

  function variacao(atual, anterior) {
    if (!anterior) return atual ? '<span class="var up">primeiro mês com vendas</span>' : '<span class="var">sem vendas ainda</span>';
    const pc = Math.round(((atual - anterior) / anterior) * 100);
    if (pc === 0) return '<span class="var">igual ao mês anterior</span>';
    return `<span class="var ${pc > 0 ? 'up' : 'down'}">${pc > 0 ? '▲' : '▼'} ${Math.abs(pc)}% vs. mês anterior</span>`;
  }

  function renderPainel(d) {
    const m = d.mes;
    const hojeTxt = new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'America/Fortaleza' });

    const kpis = `
      <div class="kpis k6">
        <div class="kpi destaque"><small>Vendas no mês</small><strong>${brl(m.vendas_total)}</strong>
          <span>${m.vendas_qtd} venda(s)</span><br>${variacao(m.vendas_total, m.vendas_total_anterior)}</div>
        <div class="kpi"><small>Recebido no mês</small><strong>${brl(m.recebido)}</strong><span>pagamentos confirmados</span></div>
        <div class="kpi clic ${d.vencidas.qtd ? 'alerta' : ''}" onclick="abrirVendas()"><small>A receber</small><strong>${brl(d.a_receber)}</strong>
          <span>${d.vencidas.qtd ? `${d.vencidas.qtd} vencida(s): ${brl(d.vencidas.valor)}` : `${d.abertas} venda(s) em aberto`}</span></div>
        <div class="kpi"><small>Ticket médio</small><strong>${brl(m.ticket_medio)}</strong><span>por venda no mês</span></div>
        <div class="kpi clic ${d.novas ? 'alerta' : ''}" onclick="abrirVendas()"><small>Pedidos novos</small><strong>${d.novas}</strong><span>${d.novas ? 'aguardando separação' : 'nenhum pendente'}</span></div>
        <div class="kpi clic ${d.estoque.total_esgotados ? 'alerta' : ''}" onclick="trocarAba('lista')"><small>Estoque</small><strong>${d.estoque.total_esgotados + d.estoque.total_baixos}</strong>
          <span>${d.estoque.total_esgotados} esgotado(s) · ${d.estoque.total_baixos} baixo(s)</span></div>
      </div>`;

    // gráfico dos últimos 6 meses (completa meses sem venda)
    const base = new Date(`${d.hoje}T12:00:00`);
    const serie = [];
    for (let i = 5; i >= 0; i--) {
      const dt = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const chave = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const achou = d.meses.find((x) => x.mes === chave);
      serie.push({ chave, rot: MESES[dt.getMonth()], total: achou ? achou.total : 0, atual: i === 0 });
    }
    const max = Math.max(...serie.map((x) => x.total), 1);
    const grafico = `<div class="bars">${serie
      .map((x) => `<div class="bar-col ${x.atual ? 'atual' : ''}" title="${brl(x.total)}"><em>${x.total ? brl(x.total).replace(/\s/g, '').replace(',00', '') : ''}</em><div class="b" style="height:${Math.max((x.total / max) * 100, 2)}%"></div><span>${x.rot}</span></div>`)
      .join('')}</div>`;

    const lista = (arr, fn, vazio) => (arr.length ? arr.map(fn).join('') : `<div class="pn-vazio">${vazio}</div>`);

    const vencidas = lista(
      d.vencidas_lista,
      (v) => `<div class="pn-item clic" onclick="trocarAba('vendas');abrirVenda(${v.id})"><div><strong>${esc(v.cliente_nome)}</strong><small>Venda #${String(v.id).padStart(4, '0')} · venceu em ${pnData(v.vencimento)}${v.cobrado_em ? ' · cobrado em ' + esc(new Date(v.cobrado_em).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })) : ''}</small></div><div style="display:flex;align-items:center;gap:10px;"><div class="v" style="color:#f0a5a5">${brl(v.saldo)}</div>${v.cliente_whatsapp ? `<button type="button" class="btn sm" style="background:#25a35a;border-color:transparent;" onclick="event.stopPropagation();cobrarVenda(${v.id}, 'painel')">Cobrar</button>` : ''}</div></div>`,
      'Nenhuma venda vencida. 👏'.replace(' 👏', '')
    );
    const devedores = lista(
      d.clientes_com_saldo,
      (c) => `<div class="pn-item ${c.cliente_id ? 'clic' : ''}" ${c.cliente_id ? `onclick="trocarAba('clientes');abrirCliente(${c.cliente_id})"` : ''}><div><strong>${esc(c.nome)}</strong><small>${c.vendas} venda(s) em aberto</small></div><div class="v">${brl(c.saldo)}</div></div>`,
      'Ninguém com saldo em aberto.'
    );
    const top = lista(
      d.mais_vendidos,
      (p, i) => `<div class="pn-item"><div><strong>${i + 1}. ${esc(p.nome)}</strong><small>${brl(p.total)}</small></div><div class="v">${p.qtd} un.</div></div>`,
      'Ainda sem vendas neste mês.'
    );
    const origens = lista(
      d.origens,
      (o) => `<div class="pn-item"><div><strong>${esc(ORIGEM_PN[o.origem] || o.origem)}</strong><small>${o.qtd} venda(s)</small></div><div class="v">${brl(o.total)}</div></div>`,
      'Sem vendas neste mês.'
    );
    const meios = lista(
      d.recebido_por_meio,
      (o) => `<div class="pn-item"><strong>${esc(o.meio)}</strong><div class="v">${brl(o.total)}</div></div>`,
      'Nenhum pagamento neste mês.'
    );
    const est = [
      ...d.estoque.esgotados.map((p) => `<div class="pn-item clic" onclick="editarProduto(${p.id})"><strong>${esc(p.nome)}</strong><span class="tag-st zero">ESGOTADO</span></div>`),
      ...d.estoque.baixos.map((p) => `<div class="pn-item clic" onclick="editarProduto(${p.id})"><div><strong>${esc(p.nome)}</strong><small>${esc(p.detalhe)}</small></div><span class="tag-st low">POUCO</span></div>`),
    ].join('') || '<div class="pn-vazio">Estoque em dia.</div>';

    return `
      <p class="hello">${esc(hojeTxt.charAt(0).toUpperCase() + hojeTxt.slice(1))} · <a href="#" onclick="abrirRelatorios();return false" style="color:inherit;text-decoration:underline">ver relatórios completos</a></p>
      ${kpis}
      <div class="pn-grid">
        <div class="pn-card"><h3>Vendas · últimos 6 meses</h3>${grafico}</div>
        <div class="pn-card"><h3>Vencidas</h3>${vencidas}</div>
        <div class="pn-card"><h3>Clientes com saldo</h3>${devedores}</div>
        <div class="pn-card"><h3>Mais vendidos no mês</h3>${top}</div>
        <div class="pn-card"><h3>Estoque a repor <small style="font-weight:400;letter-spacing:0">(até ${d.estoque.limite} un.)</small></h3>${est}</div>
        <div class="pn-card"><h3>Onde vendi no mês</h3>${origens}</div>
        <div class="pn-card"><h3>Recebido por forma de pagamento</h3>${meios}</div>
      </div>`;
  }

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
      return [p.nome, p.sku, p.gtin, p.categoria, p.marca].some((v) => String(v || '').toLowerCase().includes(q));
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
            <button type="button" class="btn sec sm" onclick="abrirInstagram(${p.id})">Instagram</button>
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


  /* ── DIVULGAÇÃO NO INSTAGRAM ── */
  const SITE_PUBLICO = 'https://www.nimari.com.br';
  const slugAdm = (t) => String(t || 'produto').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'produto';
  const HASH = {
    pele: '#skincare #cuidadoscomapele #autocuidado', cabelo: '#cuidadoscomocabelo #cabelos #hidratacao',
    'perf-fem': '#perfumefeminino #perfumaria', 'perf-masc': '#perfumemasculino #perfumaria',
    'infantil-cosm': '#cosmeticosinfantis', 'intima-fem': '#modaintima #lingerie', 'moda-fem': '#modafeminina #lookdodia',
    'intima-inf': '#modaintimainfantil', sutia: '#sutia #lingerie #modaintima', calcinha: '#calcinha #lingerie #modaintima',
  };
  const BASE_HASH = { cosmeticos: '#cosmeticos #beleza', confeccao: '#modaintima #lingerie', kit: '#kitpresente #presente' };
  function instaLink(p, onde) {
    const q = new URLSearchParams({ utm_source: 'instagram', utm_medium: 'social', utm_campaign: slugAdm(p.nome), utm_content: onde });
    return onde === 'bio' ? `${SITE_PUBLICO}/?${q}` : `${SITE_PUBLICO}/produto/${slugAdm(p.nome)}-${p.id}?${q}`;
  }
  function instaTexto(p, onde) {
    const preco = brl(p.preco);
    const antigo = Number(p.preco_antigo) > Number(p.preco) ? ` (de ${brl(p.preco_antigo)})` : '';
    const vs = Array.isArray(p.variacoes) ? p.variacoes : [];
    const tams = [...new Set(vs.map((v) => v.tamanho).filter(Boolean))];
    const cores = [...new Set(vs.map((v) => v.cor).filter(Boolean))];
    const detalhes = [tams.length ? `Tamanhos: ${tams.join(', ')}` : '', cores.length ? `Cores: ${cores.join(', ')}` : ''].filter(Boolean).join('\n');
    const desc = String(p.descricao || '').trim();
    const resumo = desc.length > 220 ? desc.slice(0, 217).replace(/\s+\S*$/, '') + '...' : desc;
    if (onde === 'story') {
      return [`${p.nome}`, `${preco}${antigo}`, detalhes.replace('\n', ' · '), 'Toque no link para ver e comprar'].filter(Boolean).join('\n');
    }
    if (onde === 'bio') return 'Link do site para a bio do Instagram (página inicial da loja).';
    const tags = ['#nimari', BASE_HASH[p.categoria] || '', HASH[p.subcategoria] || ''].filter(Boolean).join(' ');
    const chamada = onde === 'reels' ? 'Quer o seu? Peça pelo link na bio ou chame no WhatsApp.' : 'Peça pelo link na bio ou chame no WhatsApp.';
    return [p.nome, resumo, `${preco}${antigo}`, detalhes, chamada, tags].filter(Boolean).join('\n\n');
  }
  async function copiarTexto(txt, ok) {
    try { await navigator.clipboard.writeText(txt); }
    catch (_) { const t = document.createElement('textarea'); t.value = txt; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); }
    toast(ok);
  }
  let igProd = null, igOnde = 'story';
  window.abrirInstagram = function (id) {
    igProd = produtos.find((x) => x.id === id);
    if (!igProd) return;
    igOnde = 'story';
    let ov = $('igOverlay');
    if (!ov) { ov = document.createElement('div'); ov.id = 'igOverlay'; ov.className = 'ig-ov'; document.body.appendChild(ov); ov.addEventListener('click', (e) => { if (e.target === ov) ov.style.display = 'none'; }); }
    ov.style.display = 'flex';
    renderInstagram();
  };
  function renderInstagram() {
    const p = igProd, onde = igOnde;
    const aviso = !p.ativo ? 'Este produto está inativo: ative-o antes de divulgar, ou o link mostrará "não encontrado".'
      : (p.badge === 'esgotado' || p.estoque === 0) ? 'Atenção: este produto está esgotado no momento.' : '';
    const dica = { story: 'No Story: publique a foto ou vídeo, toque na figurinha "Link", cole o link abaixo e use o texto como apoio sobre a imagem.',
      post: 'No post: o Instagram não deixa link clicável na legenda. Por isso a legenda manda a pessoa para o link da bio. Deixe o link do produto na bio por alguns dias, ou use o Story.',
      reels: 'No Reels: igual ao post. Vídeos curtos de 10 a 15 segundos mostrando o produto funcionam bem.',
      bio: 'Cole este link em "Editar perfil > Links". Ele leva à página inicial da loja.' }[onde];
    $('igOverlay').innerHTML = `<div class="ig-box">
      <div style="display:flex;justify-content:space-between;gap:8px;"><h3>Divulgar no Instagram</h3><button type="button" class="btn sec sm" onclick="document.getElementById('igOverlay').style.display='none'">Fechar</button></div>
      <p class="hint" style="margin:4px 0 10px;"><strong>${esc(p.nome)}</strong> · ${brl(p.preco)}</p>
      ${aviso ? `<p class="msg" style="margin:0 0 10px;">${esc(aviso)}</p>` : ''}
      <div class="ig-tabs">${[['story', 'Story'], ['post', 'Post'], ['reels', 'Reels'], ['bio', 'Bio']].map(([k, l]) => `<button type="button" class="${k === onde ? 'on' : ''}" onclick="igTab('${k}')">${l}</button>`).join('')}</div>
      <p class="hint" style="margin:10px 0;">${esc(dica)}</p>
      <label for="ig-txt">${onde === 'bio' ? 'Instrução' : 'Texto (pode editar antes de copiar)'}</label>
      <textarea id="ig-txt" style="min-height:${onde === 'bio' ? 50 : 190}px;" ${onde === 'bio' ? 'readonly' : ''}>${esc(instaTexto(p, onde))}</textarea>
      ${onde === 'bio' ? '' : '<button type="button" class="btn" style="margin-top:8px;" onclick="igCopiarTexto()">Copiar texto</button>'}
      <label for="ig-link" style="margin-top:12px;display:block;">${onde === 'bio' ? 'Link para a bio' : 'Link do produto (com rastreio do Google Analytics)'}</label>
      <input id="ig-link" readonly value="${esc(instaLink(p, onde))}" onclick="this.select()">
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
        <button type="button" class="btn" onclick="igCopiarLink()">Copiar link</button>
        ${p.imagem ? `<a class="btn sec" href="${esc(p.imagem)}" target="_blank" rel="noopener" style="text-decoration:none;">Abrir foto principal</a>` : ''}
      </div></div>`;
  }
  window.igTab = function (k) { igOnde = k; renderInstagram(); };
  window.igCopiarTexto = () => copiarTexto($('ig-txt').value, 'Texto copiado!');
  window.igCopiarLink = () => copiarTexto($('ig-link').value, 'Link copiado!');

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
    ['f-nome', 'f-gtin', 'f-preco', 'f-antigo', 'f-custo', 'f-marca', 'f-estoque', 'f-desc', 'f-wpp', 'f-mp', 'f-ia-dicas'].forEach((id) => ($(id).value = ''));
    if (window.descartarDescricaoIA) window.descartarDescricaoIA();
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
    const _tf = $('tabForm'); if (_tf) _tf.textContent = 'Novo produto';
    $('btnExcluir').classList.add('hidden');
    trocarAba('form');
  };

  window.editarProduto = function (id) {
    const p = produtos.find((x) => x.id === id);
    if (!p) return;
    limparForm();
    editId = p.id;
    $('f-nome').value = p.nome || '';
    $('f-gtin').value = p.gtin || '';
    $('f-preco').value = numToInput(p.preco);
    $('f-antigo').value = numToInput(p.preco_antigo);
    $('f-custo').value = numToInput(p.custo);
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
    variacoes = (Array.isArray(p.variacoes) ? p.variacoes : []).map((v) => ({ tamanho: v.tamanho || '', cor: v.cor || '', estoque: v.estoque ?? '', gtin: v.gtin || '' }));
    renderVariacoes();
    $('formTitulo').textContent = `Editando #${p.id} · ${p.sku}`;
    const _tf = $('tabForm'); if (_tf) _tf.textContent = 'Editando produto';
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

  /* ── GERADOR DE DESCRIÇÃO COM IA ── */
  let iaSugestao = '';
  window.gerarDescricaoIA = async function () {
    const nome = $('f-nome').value.trim();
    if (!nome) { toast('Preencha o nome do produto primeiro.', true); $('f-nome').focus(); return; }
    const btn = $('btnIA');
    const rotulo = btn.textContent;
    btn.disabled = true; btn.textContent = 'Gerando...';
    try {
      const catSel = $('f-cat').selectedOptions[0];
      const subSel = $('f-sub').selectedOptions[0];
      const tamanhos = [...new Set(variacoes.map((v) => v.tamanho).filter(Boolean))].join(', ');
      const cores = [...new Set(variacoes.map((v) => v.cor).filter(Boolean))].join(', ');
      const r = await api('/produtos/gerar-descricao', {
        method: 'POST',
        body: JSON.stringify({
          nome,
          categoria: catSel ? catSel.textContent : '',
          subcategoria: subSel && subSel.value ? subSel.textContent : '',
          marca: $('f-marca').value.trim(),
          tamanhos, cores,
          dicas: $('f-ia-dicas').value.trim(),
          descricaoAtual: $('f-desc').value.trim(),
          imagem: imagens[0] || '',
        }),
      });
      iaSugestao = r.descricao;
      $('iaTexto').textContent = r.descricao;
      $('iaConfirmar').innerHTML = (r.confirmar || []).map((t) => `<li>Conferir: ${esc(t)}</li>`).join('');
      $('iaPreview').classList.remove('hidden');
    } catch (e) {
      toast(e.message || 'Não foi possível gerar a descrição.', true);
    } finally {
      btn.disabled = false; btn.textContent = rotulo;
    }
  };
  window.usarDescricaoIA = function () {
    if (!iaSugestao) return;
    $('f-desc').value = iaSugestao;
    descartarDescricaoIA();
    toast('Descrição aplicada. Revise e salve o produto.');
  };
  window.descartarDescricaoIA = function () {
    iaSugestao = '';
    $('iaPreview').classList.add('hidden');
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
      gtin: $('f-gtin').value.replace(/\D+/g, ''),
      preco: $('f-preco').value.trim(),
      preco_antigo: $('f-antigo').value.trim(),
      custo: $('f-custo').value.trim(),
      categoria: $('f-cat').value,
      subcategoria: $('f-sub').value,
      badge: $('f-badge').value,
      marca: $('f-marca').value.trim(),
      descricao: $('f-desc').value.trim(),
      wpp: $('f-wpp').value.trim(),
      mp_link: $('f-mp').value.trim(),
      estoque: $('f-estoque').value.trim(),
      variacoes: variacoes.map((v) => ({ tamanho: v.tamanho || '', cor: String(v.cor || '').trim(), estoque: v.estoque, gtin: String(v.gtin || '').replace(/\D+/g, '') })),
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
    (Array.isArray(vs) ? vs : []).map((v) => `${v.tamanho || ''}/${v.cor || ''}/${v.estoque ?? ''}${v.gtin ? '/' + v.gtin : ''}`).join('; ');

  function parseVariacoesCelula(txt) {
    return String(txt || '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((parte) => {
        const [tamanho = '', cor = '', estoque = '', gtin = ''] = parte.split('/').map((x) => x.trim());
        const g = gtin.replace(/\D+/g, '');
        return g ? { tamanho, cor, estoque, gtin: g } : { tamanho, cor, estoque };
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
            gtin: p.gtin || '',
            nome: p.nome,
            preco: Number(p.preco),
            preco_antigo: p.preco_antigo ?? '',
            custo: p.custo ?? '',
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
          { codigo: '', nome: 'Baby Doll Carol', preco: 75, preco_antigo: '', categoria: 'confeccao', subcategoria: 'intima-fem', marca: '', descricao: 'Conforto e elegância', imagem: '', selo: '', estoque: '', variacoes: 'M/Preto/2/7891000100103; G/Preto/1', ativo: 'Sim' },
        ];
    const ws = XLSX.utils.json_to_sheet(linhas);
    ws['!cols'] = [14, 34, 10, 12, 12, 16, 14, 40, 40, 10, 9, 36, 7].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Produtos');
    if (produtos.length) {
      // aba só para consulta: um código de barras por linha (por variação quando há variações)
      const cod = [];
      produtos.forEach((p) => {
        const vs = Array.isArray(p.variacoes) ? p.variacoes : [];
        if (vs.length) vs.forEach((v) => cod.push({ produto: p.nome, tamanho: v.tamanho || '', cor: v.cor || '', estoque: v.estoque ?? '', codigo_de_barras: String(v.gtin || ''), codigo_produto: p.sku }));
        else cod.push({ produto: p.nome, tamanho: '', cor: '', estoque: p.estoque ?? '', codigo_de_barras: String(p.gtin || ''), codigo_produto: p.sku });
      });
      const wc = XLSX.utils.json_to_sheet(cod);
      wc['!cols'] = [40, 10, 18, 9, 18, 24].map((wch) => ({ wch }));
      XLSX.utils.book_append_sheet(wb, wc, 'Códigos de barras');
    }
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
              gtin: String(r.gtin || r.ean || r.codigo_barras || '').replace(/\D+/g, ''),
              nome: String(r.nome || r.name || '').trim(),
              preco: r.preco !== '' ? r.preco : r.price ?? 0,
              preco_antigo: r.preco_antigo ?? r.priceOld ?? '',
              custo: r.custo ?? '',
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
          <input value="${esc(v.gtin || '')}" placeholder="Código de barras" inputmode="numeric" maxlength="14" title="Deixe em branco para gerar um código interno ao imprimir a etiqueta" onchange="updVar(${i}, 'gtin', this.value)">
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
    variacoes.push({ tamanho: '', cor: '', estoque: '', gtin: '' });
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

  /* ── VENDAS ── */
  const STATUS_LABEL = { novo: 'Nova', separado: 'Separada', entregue: 'Entregue', cancelado: 'Cancelada' };
  const SITUACAO_LABEL = { pendente: 'Pendente', parcial: 'Parcial', paga: 'Paga', cancelada: 'Cancelada' };
  const ORIGEM_LABEL = { site: 'Site', whatsapp: 'WhatsApp', instagram: 'Instagram', presencial: 'Presencial', outro: 'Outro' };
  const MEIOS = ['Pix', 'Mercado Pago', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito', 'Transferência', 'Outro'];
  const fmtData = (iso) => new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
  const fmtDia = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');
  const hojeISO = () => new Date().toLocaleDateString('en-CA');
  const parseMoney = (v) => {
    const raw = String(v ?? '').trim();
    if (!raw) return 0;
    if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(raw)) return Number(raw.replace(/\./g, '').replace(',', '.'));
    const n = Number(raw.replace(/,/g, '.').replace(/[^0-9.-]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };
  const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const opts = (lista, sel) => lista.map((m) => `<option value="${esc(m)}" ${m === sel ? 'selected' : ''}>${esc(m)}</option>`).join('');

  let vendas = [];
  let ultimasNovas = null;
  let vendaAtual = null;

  function mostrarVendasPainel(qual) {
    $('vendasLista').classList.toggle('hidden', qual !== 'lista');
    $('vendaDetalhe').classList.toggle('hidden', qual !== 'detalhe');
    $('vendaForm').classList.toggle('hidden', qual !== 'form');
  }

  window.abrirVendas = async function () {
    trocarAba('vendas');
    mostrarVendasPainel('lista');
    await carregarVendas();
  };

  window.carregarVendas = async function (silencioso) {
    try {
      const d = await api('/vendas');
      vendas = Array.isArray(d.vendas) ? d.vendas : [];
      const rs = d.resumo || {};
      const novas = Number(rs.novas || 0);
      if (silencioso === true && ultimasNovas !== null && novas > ultimasNovas) toast('Nova venda recebida pelo site!');
      ultimasNovas = novas;
      document.querySelectorAll('.badge-vendas').forEach((badge) => {
        badge.textContent = novas;
        badge.classList.toggle('hidden', !novas);
      });

      $('vendasResumo').innerHTML = `
        <div class="kpi"><small>Vendas no mês</small><strong>${brl(rs.vendas_mes_total)}</strong><span>${rs.vendas_mes_qtd || 0} venda(s)</span></div>
        <div class="kpi"><small>Recebido no mês</small><strong>${brl(rs.recebido_mes)}</strong><span>pagamentos confirmados</span></div>
        <div class="kpi ${rs.vencidas_qtd ? 'alerta' : ''}"><small>A receber</small><strong>${brl(rs.a_receber)}</strong><span>${rs.vencidas_qtd ? `${rs.vencidas_qtd} vencida(s): ${brl(rs.vencidas_valor)}` : 'nada vencido'}</span></div>
        <div class="kpi"><small>Aguardando separação</small><strong>${novas}</strong><span>vendas novas</span></div>`;
      renderVendas();
    } catch (e) {
      if (silencioso !== true) $('listaVendas').innerHTML = `<p class="msg">Erro ao carregar: ${esc(e.message)}</p>`;
    }
  };

  window.renderVendas = function () {
    const q = $('buscaVendas').value.trim().toLowerCase();
    const qd = q.replace(/\D/g, '');
    const fs = $('filtroStatusVenda').value;
    const fp = $('filtroSituacao').value;
    const lista = vendas.filter((v) => {
      if (fs === 'abertos' && !(v.status === 'novo' || v.status === 'separado')) return false;
      if (fs && fs !== 'abertos' && v.status !== fs) return false;
      if (fp === 'vencida' ? !v.vencida : fp && v.situacao !== fp) return false;
      if (!q) return true;
      return v.numero.includes(q.replace('#', '')) || v.cliente_nome.toLowerCase().includes(q) || (qd && String(v.cliente_whatsapp || '').includes(qd));
    });
    $('vendasContagem').textContent = `${lista.length} de ${vendas.length} venda(s)`;
    $('listaVendas').innerHTML = lista.length
      ? lista.map((v) => {
          const un = (v.itens || []).reduce((a, i) => a + Number(i.qty || 0), 0);
          return `
          <div class="venda" onclick="abrirVenda(${v.id})">
            <div class="l"><strong>#${esc(v.numero)} · ${esc(v.cliente_nome)}</strong>
              <span>${esc(fmtDia(v.data_venda))} · ${esc(ORIGEM_LABEL[v.origem] || v.origem)} · ${un} item(ns)</span></div>
            <div class="r"><strong>${brl(v.total)}</strong>
              <span><span class="st st-${esc(v.status)}">${esc(STATUS_LABEL[v.status] || v.status)}</span><span class="sit sit-${esc(v.situacao)}">${esc(SITUACAO_LABEL[v.situacao] || v.situacao)}</span>${v.vencida ? '<span class="sit sit-vencida">Vencida</span>' : ''}</span>
              ${v.saldo > 0 && v.status !== 'cancelado' ? `<span>Saldo ${brl(v.saldo)}${v.vencimento ? ' · vence ' + esc(fmtDia(v.vencimento)) : ''}</span>` : ''}</div>
          </div>`;
        }).join('')
      : '<p class="hint" style="padding:10px 4px;">Nenhuma venda nesta lista.</p>';
  };

  /* ---- detalhe da venda ---- */
  window.abrirVenda = async function (id) {
    try {
      vendaAtual = await api(`/vendas/${id}`);
      renderDetalhe();
      mostrarVendasPainel('detalhe');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { toast(e.message, true); }
  };

  function renderDetalhe() {
    const v = vendaAtual;
    const aberta = v.status !== 'cancelado';
    const itens = (v.itens || []).map((i, idx) => `
      <div class="hist"><span>${esc(i.qty)}x ${esc(i.nome)}${i.variacao ? ' (' + esc(i.variacao) + ')' : ''} · ${brl(i.preco)}</span><span><strong>${brl(i.subtotal)}</strong>${aberta ? ` <button type="button" class="btn sec sm" onclick="abrirTroca(${idx})">Trocar</button> <button type="button" class="btn del sm" onclick="excluirItemVenda(${idx})">Excluir</button>` : ''}</span></div>`).join('')
      + (aberta ? '<div style="margin-top:10px;"><button type="button" class="btn sm" onclick="abrirAdicionar()">+ Adicionar item</button></div>' : '')
      + '<div id="trocaBox"></div>'
      + ((v.trocas || []).length ? `<p class="hint" style="margin-top:10px;"><strong>Alterações no pedido:</strong><br>${v.trocas.map((t) => { const dia = esc(new Date(t.em).toLocaleDateString('pt-BR')); const nm = (x) => `${esc(x.qty)}x ${esc(x.nome)}${x.variacao ? ' (' + esc(x.variacao) + ')' : ''}`; const df = `(${t.diferenca > 0 ? '+' : ''}${brl(t.diferenca)})`; return !t.de ? `${dia}: adicionado ${nm(t.para)} ${df}` : !t.para ? `${dia}: excluído ${nm(t.de)} ${df}` : `${dia}: ${nm(t.de)} &rarr; ${nm(t.para)} ${df}`; }).join('<br>')}</p>` : '');
    const pags = (v.pagamentos || []).map((p) => `
      <div class="hist ${p.estornado ? 'estornado' : ''}">
        <span>${esc(fmtDia(p.data))} · ${esc(p.meio)}${p.observacao ? ' · ' + esc(p.observacao) : ''}${p.estornado ? ' (estornado)' : ''}</span>
        <span><strong>${brl(p.valor)}</strong>${!p.estornado ? ` <button type="button" class="btn del sm" onclick="estornarPagamento(${v.id}, ${p.id})">Estornar</button>` : ''}</span>
      </div>`).join('');
    const wpp = v.cliente_whatsapp
      ? ` · <a href="https://wa.me/${esc(v.cliente_whatsapp)}" target="_blank" rel="noopener" style="color:#9fe0bb">${esc(fmtWpp(v.cliente_whatsapp))}</a>` : '';

    const statusBtns = [];
    if (v.status === 'novo') statusBtns.push(`<button type="button" class="btn sm" onclick="mudarStatusVenda(${v.id}, 'separado')">Marcar como separada</button>`);
    if (v.status === 'novo' || v.status === 'separado') statusBtns.push(`<button type="button" class="btn sm" onclick="mudarStatusVenda(${v.id}, 'entregue')">Marcar como entregue</button>`);
    if (aberta) statusBtns.push(`<button type="button" class="btn del sm" onclick="mudarStatusVenda(${v.id}, 'cancelado')">Cancelar venda</button>`);

    $('vendaDetalhe').innerHTML = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:8px;">
          <h3>Venda #${esc(v.numero)}
            <span class="st st-${esc(v.status)}">${esc(STATUS_LABEL[v.status] || v.status)}</span><span class="sit sit-${esc(v.situacao)}">${esc(SITUACAO_LABEL[v.situacao] || v.situacao)}</span>${v.vencida ? '<span class="sit sit-vencida">Vencida</span>' : ''}</h3>
          <button type="button" class="btn sec sm" onclick="abrirVendas()">&larr; Voltar</button>
        </div>
        <p class="hint">${esc(v.cliente_nome)}${wpp}<br>${esc(v.cliente_endereco || 'Sem endereço')}<br>${esc(fmtDia(v.data_venda))} · ${esc(ORIGEM_LABEL[v.origem] || v.origem)}${v.observacoes ? '<br>Obs.: ' + esc(v.observacoes) : ''}</p>
        <div style="margin:10px 0;">${itens}</div>
        <div class="totais">
          <div><span>Subtotal</span><span>${brl(v.subtotal)}</span></div>
          ${v.desconto > 0 ? `<div><span>Desconto</span><span>- ${brl(v.desconto)}</span></div>` : ''}
          ${aberta ? `<div id="dsc-linha"><span></span><span><button type="button" class="btn sec sm" onclick="abrirDesconto()">${v.desconto > 0 ? 'Alterar desconto' : 'Aplicar desconto'}</button></span></div>
          <div id="dsc-box" class="hidden" style="padding:10px;border:1px solid #3a3236;border-radius:10px;margin:6px 0;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
              <select id="dsc-tipo" style="width:auto;"><option value="v">R$</option><option value="p">%</option></select>
              <input id="dsc-valor" inputmode="decimal" placeholder="Ex.: 10,00" style="flex:1;min-width:110px;">
              <button type="button" class="btn sm" onclick="confirmarDesconto()">Aplicar</button>
              ${v.desconto > 0 ? '<button type="button" class="btn sec sm" onclick="removerDesconto()">Remover desconto</button>' : ''}
            </div>
            <div class="hint" id="dsc-prev" style="margin-top:6px;"></div>
            <div class="msg" id="dsc-msg"></div>
          </div>` : ''}
          ${v.taxa_entrega > 0 ? `<div><span>Taxa de entrega</span><span>${brl(v.taxa_entrega)}</span></div>` : ''}
          <div class="t"><span>Total</span><span>${brl(v.total)}</span></div>
          <div><span>Pago</span><span>${brl(v.pago)}</span></div>
          <div class="s"><span>Saldo restante</span><span>${brl(v.saldo)}</span></div>
          ${v.pago > v.total && aberta ? `<div class="s"><span>Pago a mais (devolver ao cliente)</span><span>${brl(Math.round((v.pago - v.total) * 100) / 100)}</span></div>` : ''}
          ${v.vencimento ? `<div><span>Vencimento do saldo</span><span>${esc(fmtDia(v.vencimento))}</span></div>` : ''}
        </div>
        <div class="acts" style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;">
          <button type="button" class="btn sm" onclick="baixarRecibo(${v.id})">Baixar recibo (PDF)</button>
          <button type="button" class="btn sm" onclick="enviarRecibo(${v.id})">Enviar recibo pelo WhatsApp</button>
          ${v.saldo > 0 && v.situacao !== 'cancelada' ? `<button type="button" class="btn sm" style="background:#25a35a;border-color:transparent;" onclick="cobrarVenda(${v.id})">Cobrar saldo pelo WhatsApp</button>` : ''}
        </div>
        ${v.cobrado_em ? `<p class="hint" style="margin-top:8px;">Última cobrança enviada em ${esc(new Date(v.cobrado_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }))}.</p>` : ''}
      </div>

      <div class="card">
        <h3 style="margin-bottom:10px;">Pagamentos</h3>
        ${pags || '<p class="hint">Nenhum pagamento registrado.</p>'}
        ${aberta && v.saldo > 0 ? `
          <div class="grid" style="margin-top:14px;">
            <div><label for="pg-valor">Valor (R$)</label><input id="pg-valor" inputmode="decimal" value="${esc(String(v.saldo).replace('.', ','))}"></div>
            <div><label for="pg-meio">Meio</label><select id="pg-meio">${opts(MEIOS, 'Pix')}</select></div>
            <div><label for="pg-data">Data</label><input id="pg-data" type="date" value="${hojeISO()}"></div>
            <div><label for="pg-obs">Observação</label><input id="pg-obs" maxlength="200"></div>
          </div>
          <button type="button" class="btn" style="margin-top:12px;" onclick="registrarPagamento(${v.id})">Registrar pagamento</button>
          <div id="pg-msg" class="msg"></div>` : ''}
        <p class="hint" style="margin-top:10px;">Pagamento não se edita nem se apaga: se algo foi lançado errado, use Estornar e registre o correto.</p>
      </div>

      <div class="card">
        <h3 style="margin-bottom:10px;">Andamento e dados</h3>
        <div class="acts" style="display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;">${statusBtns.join('') || '<span class="hint">Venda cancelada.</span>'}</div>
        <div class="grid">
          <div><label for="vd-data">Data da venda</label><input id="vd-data" type="date" value="${esc(String(v.data_venda || '').slice(0, 10))}"></div>
          <div><label for="vd-origem">Origem</label><select id="vd-origem">${Object.entries(ORIGEM_LABEL).map(([k, l]) => `<option value="${k}" ${k === v.origem ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          <div><label for="vd-venc">Vencimento do saldo</label><input id="vd-venc" type="date" value="${esc(String(v.vencimento || '').slice(0, 10))}"></div>
          <div class="full"><label for="vd-obs">Observações</label><textarea id="vd-obs" maxlength="1000" style="min-height:60px;">${esc(v.observacoes)}</textarea></div>
        </div>
        <button type="button" class="btn sec" style="margin-top:12px;" onclick="salvarDadosVenda(${v.id})">Salvar dados</button>
        <div id="vd-msg" class="msg"></div>
      </div>`;
  }


  /* ── TROCAR ITEM ── */
  let trocaIdx = -1;
  function trocaVar() {
    const p = produtos.find((x) => String(x.id) === $('tr-prod').value);
    return p && Array.isArray(p.variacoes) ? p.variacoes : [];
  }
  let trocaModo = 'troca';
  function trocaPreview() {
    const v = vendaAtual, it = v.itens[trocaIdx];
    if (trocaModo === 'add') {
      const pa = produtos.find((x) => String(x.id) === $('tr-prod').value);
      const pr = parseMoney($('tr-preco').value);
      $('tr-prev').textContent = pa && Number.isFinite(pr) ? `Soma ${brl(pr * (parseInt($('tr-qe').value, 10) || 0))} ao total do pedido.` : '';
      return;
    }
    const p = produtos.find((x) => String(x.id) === $('tr-prod').value);
    const el = $('tr-prev');
    if (!p) { el.textContent = ''; return; }
    const preco = parseMoney($('tr-preco').value);
    const entra = preco * (parseInt($('tr-qe').value, 10) || 0);
    const sai = Number(it.preco) * (parseInt($('tr-qs').value, 10) || 0);
    const d = Math.round((entra - sai) * 100) / 100;
    el.textContent = d > 0 ? `O novo item custa ${brl(d)} a mais.` : d < 0 ? `O novo item custa ${brl(-d)} a menos.` : 'Mesmo valor: sem diferença.';
  }
  function trocaProdChange(manterPreco) {
    const p = produtos.find((x) => String(x.id) === $('tr-prod').value);
    const vs = trocaVar();
    $('tr-varwrap').style.display = vs.length ? '' : 'none';
    $('tr-var').innerHTML = vs.map((x, i) => `<option value="${i}">${esc([x.tamanho, x.cor].filter(Boolean).join(' · ') || 'Única')}${x.estoque === '' || x.estoque === null || x.estoque === undefined ? '' : ' (estoque ' + x.estoque + ')'}</option>`).join('');
    if (p && !manterPreco) $('tr-preco').value = String(p.preco).replace('.', ',');
    trocaPreview();
  }
  window.abrirTroca = async function (idx) {
    trocaModo = 'troca';
    if (!produtos.length) { try { produtos = await api('/produtos?all=1'); } catch (_) {} }
    trocaIdx = idx;
    const it = vendaAtual.itens[idx];
    const box = $('trocaBox');
    box.innerHTML = `<div class="tr-box">
      <strong>Trocar: ${esc(it.qty)}x ${esc(it.nome)}${it.variacao ? ' (' + esc(it.variacao) + ')' : ''}</strong>
      <div class="grid" style="margin-top:10px;">
        <div><label for="tr-qs">Quantidade que sai</label><input id="tr-qs" type="number" min="1" max="${esc(it.qty)}" value="${esc(it.qty)}"></div>
        <div><label for="tr-busca">Buscar o item que entra</label><input id="tr-busca" placeholder="Digite parte do nome"></div>
        <div class="full"><label for="tr-prod">Item que entra</label><select id="tr-prod"></select></div>
        <div id="tr-varwrap"><label for="tr-var">Tamanho / cor</label><select id="tr-var"></select></div>
        <div><label for="tr-qe">Quantidade que entra</label><input id="tr-qe" type="number" min="1" max="99" value="${esc(it.qty)}"></div>
        <div><label for="tr-preco">Preço unitário (R$)</label><input id="tr-preco" inputmode="decimal"></div>
      </div>
      <p id="tr-prev" class="hint" style="margin:8px 0;"></p>
      <button type="button" class="btn" onclick="confirmarTroca()">Confirmar troca</button>
      <button type="button" class="btn sec" onclick="document.getElementById('trocaBox').innerHTML=''">Cancelar</button>
      <div id="tr-msg" class="msg"></div></div>`;
    const preencher = () => {
      const q = semAcentoAdm($('tr-busca').value);
      const atual = $('tr-prod').value;
      const lista = produtos.filter((p) => p.ativo !== false && (!q || semAcentoAdm(p.nome).includes(q)));
      $('tr-prod').innerHTML = lista.map((p) => `<option value="${p.id}">${esc(p.nome)} — ${brl(p.preco)}</option>`).join('') || '<option value="">Nenhum produto encontrado</option>';
      if (lista.some((p) => String(p.id) === atual)) $('tr-prod').value = atual;
      trocaProdChange(false);
    };
    $('tr-busca').addEventListener('input', preencher);
    $('tr-prod').addEventListener('change', () => trocaProdChange(false));
    ['tr-qs', 'tr-qe', 'tr-preco'].forEach((i) => $(i).addEventListener('input', trocaPreview));
    preencher();
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  const semAcentoAdm = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  /* ---- desconto na venda ---- */
  function calcDescontoPrev() {
    const v = vendaAtual;
    const n = parseMoney($('dsc-valor').value);
    const val = Number.isFinite(n) && n > 0 ? n : 0;
    const d = Math.min(v.subtotal, Math.round(($('dsc-tipo').value === 'p' ? (v.subtotal * Math.min(val, 100)) / 100 : val) * 100) / 100);
    const total = Math.round((v.subtotal - d + (v.taxa_entrega || 0)) * 100) / 100;
    $('dsc-prev').textContent = `Desconto de ${brl(d)}. Novo total: ${brl(total)}${v.pago > total ? ' (o cliente já pagou mais que isso)' : ''}.`;
  }
  window.abrirDesconto = function () {
    const box = $('dsc-box');
    box.classList.toggle('hidden');
    if (box.classList.contains('hidden')) return;
    $('dsc-tipo').value = 'v';
    $('dsc-valor').value = vendaAtual.desconto > 0 ? String(vendaAtual.desconto).replace('.', ',') : '';
    $('dsc-valor').oninput = calcDescontoPrev;
    $('dsc-tipo').onchange = calcDescontoPrev;
    calcDescontoPrev();
    $('dsc-valor').focus();
  };
  async function enviarDesconto(tipo, valor) {
    const msg = $('dsc-msg');
    msg.className = 'msg';
    try {
      vendaAtual = await api(`/vendas/${vendaAtual.id}/desconto`, { method: 'POST', body: JSON.stringify({ tipo, valor }) });
      renderDetalhe();
      carregarVendas(true);
      toast(vendaAtual.desconto > 0 ? `Desconto de ${brl(vendaAtual.desconto)} aplicado. Novo total: ${brl(vendaAtual.total)}.` : 'Desconto removido.');
    } catch (e) { msg.textContent = `Erro: ${e.message}`; }
  }
  window.confirmarDesconto = function () {
    const n = parseMoney($('dsc-valor').value);
    if (!Number.isFinite(n) || n < 0) { $('dsc-msg').textContent = 'Informe um valor válido.'; return; }
    enviarDesconto($('dsc-tipo').value, n);
  };
  window.removerDesconto = function () { enviarDesconto('v', 0); };

  window.confirmarTroca = async function () {
    const msg = $('tr-msg');
    msg.className = 'msg';
    const p = produtos.find((x) => String(x.id) === $('tr-prod').value);
    if (!p) { msg.textContent = 'Escolha o item que entra.'; return; }
    const vs = trocaVar();
    const v = vs.length ? vs[Number($('tr-var').value)] : null;
    if (vs.length && !v) { msg.textContent = 'Escolha o tamanho/cor.'; return; }
    const preco = parseMoney($('tr-preco').value);
    const body = {
      indice: trocaIdx,
      qty_sai: Number($('tr-qs').value),
      novo: { id: p.id, qty: Number($('tr-qe').value), tamanho: v ? v.tamanho || '' : '', cor: v ? v.cor || '' : '', preco: Number.isFinite(preco) && preco >= 0 ? preco : undefined },
    };
    try {
      const r = await api(`/vendas/${vendaAtual.id}/trocar-item`, { method: 'POST', body: JSON.stringify(body) });
      vendaAtual = r;
      renderDetalhe();
      carregarProdutos();
      carregarVendas(true);
      const t = r.troca || {};
      let aviso = 'Troca feita.';
      if (t.a_devolver > 0) aviso += ` O cliente pagou ${brl(t.a_devolver)} a mais: devolva esse valor: estorne o pagamento e registre de novo só o valor certo.`;
      else if (r.saldo > 0) aviso += ` Saldo a receber: ${brl(r.saldo)}.`;
      else aviso += ' Venda sem saldo pendente.';
      toast(aviso);
    } catch (e) { msg.textContent = `Erro: ${e.message}`; }
  };

  window.registrarPagamento = async function (id) {
    const msg = $('pg-msg');
    msg.className = 'msg';
    const valor = parseMoney($('pg-valor').value);
    if (!(valor > 0)) { msg.textContent = 'Informe o valor do pagamento.'; return; }
    try {
      vendaAtual = await api(`/vendas/${id}/pagamentos`, {
        method: 'POST',
        body: JSON.stringify({ valor, meio: $('pg-meio').value, data: $('pg-data').value, observacao: $('pg-obs').value.trim() }),
      });
      toast(vendaAtual.saldo > 0 ? 'Pagamento registrado.' : 'Pagamento registrado. Venda quitada!');
      renderDetalhe();
      carregarVendas(true);
    } catch (e) { msg.textContent = `Erro: ${e.message}`; }
  };

  window.estornarPagamento = async function (id, pid) {
    if (!confirm('Estornar este pagamento?\n\nEle continua aparecendo no histórico, riscado, e o saldo da venda volta a subir.')) return;
    try {
      vendaAtual = await api(`/vendas/${id}/pagamentos/${pid}/estornar`, { method: 'POST' });
      toast('Pagamento estornado.');
      renderDetalhe();
      carregarVendas(true);
    } catch (e) { toast(e.message, true); }
  };

  window.mudarStatusVenda = async function (id, status) {
    const v = vendaAtual;
    if (status === 'cancelado') {
      if ((v.pago || 0) > 0) { toast('Esta venda tem pagamentos. Estorne os pagamentos antes de cancelar.', true); return; }
      if (!confirm(`Cancelar a venda #${v.numero}?\n\nO estoque dos itens será devolvido e a venda não poderá ser reaberta.`)) return;
    }
    try {
      await api(`/pedidos/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
      toast(status === 'cancelado' ? 'Venda cancelada e estoque devolvido.' : `Venda marcada como ${STATUS_LABEL[status].toLowerCase()}.`);
      await abrirVenda(id);
      carregarVendas(true);
      carregarProdutos();
    } catch (e) { toast(e.message, true); }
  };

  window.salvarDadosVenda = async function (id) {
    const msg = $('vd-msg');
    msg.className = 'msg';
    try {
      vendaAtual = await api(`/vendas/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ data_venda: $('vd-data').value, origem: $('vd-origem').value, vencimento: $('vd-venc').value, observacoes: $('vd-obs').value.trim() }),
      });
      toast('Dados da venda salvos.');
      renderDetalhe();
      carregarVendas(true);
    } catch (e) { msg.textContent = `Erro: ${e.message}`; }
  };

  /* ---- recibo em PDF ---- */
  async function obterRecibo(id) {
    const res = await fetch(`${API}/vendas/${id}/recibo.pdf`, { headers: { Authorization: `Bearer ${getToken()}` } });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      throw new Error(d.error || 'Não foi possível gerar o recibo.');
    }
    return { blob: await res.blob(), nome: res.headers.get('X-Filename') || `pedido_${id}.pdf` };
  }

  function baixarBlob(blob, nome) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  window.baixarRecibo = async function (id) {
    try {
      const { blob, nome } = await obterRecibo(id);
      baixarBlob(blob, nome);
      toast('Recibo gerado.');
    } catch (e) { toast(e.message, true); }
  };

  // Abre o WhatsApp com a mensagem pronta. A janela é aberta antes da chamada à API
  // para o navegador não bloquear o pop-up.
  async function abrirWhatsApp(buscar) {
    const w = window.open('about:blank', '_blank');
    try {
      const r = await buscar();
      const url = `https://wa.me/${r.whatsapp}?text=${encodeURIComponent(r.texto)}`;
      if (w) w.location.href = url; else window.location.href = url;
      return r;
    } catch (e) {
      if (w) w.close();
      toast(e.message, true);
      return null;
    }
  }

  window.enviarRecibo = async function (id) {
    const r = await abrirWhatsApp(() => api(`/vendas/${id}/mensagem-recibo`));
    if (r) toast('WhatsApp aberto com o link do recibo.');
  };

  window.cobrarVenda = async function (id, origem) {
    const r = await abrirWhatsApp(() => api(`/vendas/${id}/cobranca`, { method: 'POST' }));
    if (!r) return;
    toast('Cobrança aberta no WhatsApp. Envie a mensagem lá.');
    if (origem === 'painel') abrirPainel(); else if (vendaAtual && vendaAtual.id === id) abrirVenda(id);
  };

  /* ---- nova venda ---- */
  let vfCliente = null;
  let vfItens = [];
  let vfCand = [];

  window.novaVenda = async function () {
    vfCliente = null;
    vfItens = [];
    vfCand = [];
    ['vf-cliBusca', 'vf-cn-nome', 'vf-cn-wpp', 'vf-cn-cidade', 'vf-cn-end', 'vf-prodBusca', 'vf-desc', 'vf-taxa', 'vf-entrada', 'vf-venc', 'vf-obs'].forEach((id) => { $(id).value = ''; });
    $('vf-desc-tipo').value = 'r';
    $('vf-origem').value = 'whatsapp';
    $('vf-data').value = hojeISO();
    $('vf-meio').innerHTML = opts(MEIOS, 'Pix');
    $('vf-cliSel').classList.add('hidden');
    $('vf-cliBox').classList.remove('hidden');
    $('vf-cliNova').classList.add('hidden');
    $('vf-cliResultados').innerHTML = '';
    $('vf-prodResultados').innerHTML = '';
    $('vf-msg').textContent = '';
    vfRenderItens();
    mostrarVendasPainel('form');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (!produtos.length) await carregarProdutos();
    if (!clientes.length) await carregarClientes();
  };

  window.vfBuscarCliente = function () {
    const q = $('vf-cliBusca').value.trim().toLowerCase();
    const qd = q.replace(/\D/g, '');
    if (!q) { $('vf-cliResultados').innerHTML = ''; return; }
    const achados = clientes.filter((c) => c.nome.toLowerCase().includes(q) || (qd && String(c.whatsapp || '').includes(qd))).slice(0, 6);
    $('vf-cliResultados').innerHTML = achados.length
      ? achados.map((c) => `<button type="button" onclick="vfEscolherCliente(${c.id})">${esc(c.nome)} <small>${esc(fmtWpp(c.whatsapp) || 'sem WhatsApp')}${c.cidade ? ' · ' + esc(c.cidade) : ''}</small></button>`).join('')
      : '<p class="hint">Nenhuma cliente encontrada. Use "Cadastrar nova cliente".</p>';
  };

  window.vfEscolherCliente = function (id) {
    const c = clientes.find((x) => x.id === id);
    if (!c) return;
    vfCliente = c;
    $('vf-cliSel').innerHTML = `<span><strong>${esc(c.nome)}</strong> <small>${esc(fmtWpp(c.whatsapp) || 'sem WhatsApp')}${c.cidade ? ' · ' + esc(c.cidade) : ''}</small></span><button type="button" class="btn sec sm" onclick="vfTrocarCliente()">Trocar</button>`;
    $('vf-cliSel').classList.remove('hidden');
    $('vf-cliBox').classList.add('hidden');
    $('vf-cliNova').classList.add('hidden');
  };

  window.vfTrocarCliente = function () {
    vfCliente = null;
    $('vf-cliSel').classList.add('hidden');
    $('vf-cliBox').classList.remove('hidden');
  };

  window.vfNovaCliente = function () {
    vfCliente = null;
    $('vf-cliSel').classList.add('hidden');
    $('vf-cliNova').classList.remove('hidden');
    $('vf-cn-nome').focus();
  };

  window.vfBuscarProduto = function () {
    const q = $('vf-prodBusca').value.trim().toLowerCase();
    vfCand = [];
    if (!q) { $('vf-prodResultados').innerHTML = ''; return; }
    const achados = produtos.filter((p) => String(p.nome).toLowerCase().includes(q) || String(p.sku).toLowerCase().includes(q)).slice(0, 8);
    $('vf-prodResultados').innerHTML = achados.length
      ? achados.map((p) => {
          const tag = `${esc(p.nome)}${p.ativo === false ? ' <small>(inativo)</small>' : ''} <small>${brl(p.preco)}</small>`;
          if (!(p.variacoes || []).length) {
            vfCand.push({ p, v: null });
            const est = p.estoque === null || p.estoque === undefined ? 'sem controle' : `estoque ${p.estoque}`;
            return `<button type="button" onclick="vfAdd(${vfCand.length - 1})">${tag} <small>· ${est}</small></button>`;
          }
          return `<div class="hint" style="margin-top:6px;">${tag}</div>` + p.variacoes.map((v) => {
            vfCand.push({ p, v });
            const lab = [v.tamanho, v.cor].filter(Boolean).join(', ');
            const est = v.estoque === null || v.estoque === undefined ? 'sem controle' : `estoque ${v.estoque}`;
            return `<button type="button" onclick="vfAdd(${vfCand.length - 1})">&nbsp;&nbsp;${esc(lab)} <small>· ${est}</small></button>`;
          }).join('');
        }).join('')
      : '<p class="hint">Nenhum produto encontrado.</p>';
  };

  window.vfAdd = function (i) {
    const c = vfCand[i];
    if (!c) return;
    const { p, v } = c;
    const tam = v ? v.tamanho || '' : '';
    const cor = v ? v.cor || '' : '';
    const igual = vfItens.find((x) => x.id === p.id && x.tamanho === tam && x.cor === cor);
    if (igual) igual.qty += 1;
    else vfItens.push({ id: p.id, nome: p.nome, tamanho: tam, cor, qty: 1, preco: String(Number(p.preco)).replace('.', ','), tabela: Number(p.preco) });
    $('vf-prodBusca').value = '';
    $('vf-prodResultados').innerHTML = '';
    vfRenderItens();
  };

  function vfRenderItens() {
    $('vf-itens').innerHTML = vfItens.length
      ? vfItens.map((it, i) => {
          const lab = [it.tamanho, it.cor].filter(Boolean).join(', ');
          return `
          <div class="hist" style="align-items:center;margin-top:8px;">
            <span style="flex:1;min-width:160px;"><strong>${esc(it.nome)}</strong>${lab ? ' <small>(' + esc(lab) + ')</small>' : ''}<br><small id="vf-tab-${i}"></small></span>
            <span style="display:flex;gap:6px;align-items:center;">
              <input type="number" min="1" max="99" value="${it.qty}" style="width:64px;" oninput="vfQty(${i}, this.value)">
              <input value="${esc(it.preco)}" inputmode="decimal" style="width:96px;" oninput="vfPreco(${i}, this.value)">
              <strong id="vf-sub-${i}" style="min-width:84px;text-align:right;"></strong>
              <button type="button" class="btn del sm" onclick="vfRemover(${i})">&#10005;</button>
            </span>
          </div>`;
        }).join('')
      : '<p class="hint" style="margin-top:8px;">Nenhum item. Busque um produto acima.</p>';
    vfTotais();
  }

  window.vfQty = function (i, v) { vfItens[i].qty = Math.min(99, Math.max(1, parseInt(v, 10) || 1)); vfTotais(); };
  window.vfPreco = function (i, v) { vfItens[i].preco = v; vfTotais(); };
  window.vfRemover = function (i) { vfItens.splice(i, 1); vfRenderItens(); };

  window.vfTotais = function () {
    let subtotal = 0;
    vfItens.forEach((it, i) => {
      const p = parseMoney(it.preco);
      const sub = r2(p * it.qty);
      subtotal += sub;
      const el = $(`vf-sub-${i}`);
      if (el) el.textContent = brl(sub);
      const tb = $(`vf-tab-${i}`);
      if (tb) tb.textContent = Math.abs(p - it.tabela) > 0.004 ? `preço de tabela ${brl(it.tabela)}` : '';
    });
    subtotal = r2(subtotal);
    const d = parseMoney($('vf-desc').value);
    const desconto = Math.min(subtotal, r2($('vf-desc-tipo').value === 'p' ? (subtotal * Math.min(d, 100)) / 100 : d));
    const taxa = parseMoney($('vf-taxa').value);
    const total = r2(subtotal - desconto + taxa);
    const entrada = parseMoney($('vf-entrada').value);
    const saldo = r2(total - entrada);
    $('vf-totais').innerHTML = `
      <div><span>Subtotal</span><span>${brl(subtotal)}</span></div>
      ${desconto > 0 ? `<div><span>Desconto</span><span>- ${brl(desconto)}</span></div>` : ''}
      ${taxa > 0 ? `<div><span>Taxa de entrega</span><span>${brl(taxa)}</span></div>` : ''}
      <div class="t"><span>Total</span><span>${brl(total)}</span></div>
      ${entrada > 0 ? `<div><span>Pago agora</span><span>${brl(entrada)}</span></div>` : ''}
      <div class="s"><span>${saldo < 0 ? 'Entrada maior que o total' : 'Saldo restante'}</span><span>${brl(Math.max(saldo, 0))}</span></div>`;
    return { subtotal, desconto, taxa, total, entrada, saldo };
  };

  window.vfSalvar = async function () {
    const msg = $('vf-msg');
    msg.className = 'msg';
    msg.textContent = '';
    const t = vfTotais();
    let cliente = {};
    if (vfCliente) cliente = { cliente_id: vfCliente.id };
    else if (!$('vf-cliNova').classList.contains('hidden') && $('vf-cn-nome').value.trim()) {
      cliente = { cliente: { nome: $('vf-cn-nome').value.trim(), whatsapp: $('vf-cn-wpp').value.trim(), cidade: $('vf-cn-cidade').value.trim(), endereco: $('vf-cn-end').value.trim() } };
    } else { msg.textContent = 'Escolha a cliente ou cadastre uma nova.'; return; }
    if (!vfItens.length) { msg.textContent = 'Adicione pelo menos um item.'; return; }
    if (t.saldo < 0) { msg.textContent = 'A entrada não pode ser maior que o total.'; return; }

    const body = {
      ...cliente,
      itens: vfItens.map((it) => ({ id: it.id, qty: it.qty, tamanho: it.tamanho, cor: it.cor, preco: it.preco })),
      desconto: t.desconto,
      taxa_entrega: t.taxa,
      origem: $('vf-origem').value,
      data_venda: $('vf-data').value,
      vencimento: $('vf-venc').value,
      observacoes: $('vf-obs').value.trim(),
      pagamentos: t.entrada > 0 ? [{ valor: t.entrada, meio: $('vf-meio').value, data: $('vf-data').value }] : [],
    };
    const btn = $('vf-salvar');
    btn.disabled = true;
    try {
      const v = await api('/vendas', { method: 'POST', body: JSON.stringify(body) });
      toast(`Venda #${v.numero} registrada!`);
      carregarProdutos();
      carregarClientes();
      carregarVendas(true);
      vendaAtual = v;
      renderDetalhe();
      mostrarVendasPainel('detalhe');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { msg.textContent = `Erro: ${e.message}`; } finally { btn.disabled = false; }
  };

  /* ── CONFIGURAÇÕES DA LOJA ── */
  const CFG_CAMPOS = ['nome_loja', 'subtitulo', 'documento', 'telefone', 'endereco_loja', 'pix_chave', 'pix_titular', 'mp_link', 'rodape'];
  let cfgLogo = '';

  function cfgPreview() {
    const img = $('cfg-logo-prev');
    img.style.display = cfgLogo ? 'block' : 'none';
    if (cfgLogo) img.src = cfgLogo;
  }

  window.abrirConfig = async function () {
    trocarAba('config');
    try { const u = localStorage.getItem('nimari_ultimo_backup'); $('bkUltimo').textContent = u ? `Último backup baixado neste aparelho: ${new Date(u).toLocaleString('pt-BR')}.` : 'Nenhum backup baixado neste aparelho ainda.'; } catch (_) { /* sem storage */ }
    $('cfgMsg').textContent = '';
    try {
      const c = await api('/configuracoes');
      CFG_CAMPOS.forEach((k) => { $(`cfg-${k}`).value = c[k] || ''; });
      cfgLogo = c.logo_url || '';
      cfgPreview();
    } catch (e) { $('cfgMsg').textContent = `Erro ao carregar: ${e.message}`; }
  };

  window.salvarConfig = async function () {
    const msg = $('cfgMsg');
    msg.className = 'msg';
    const body = { logo_url: cfgLogo };
    CFG_CAMPOS.forEach((k) => { body[k] = $(`cfg-${k}`).value.trim(); });
    try {
      await api('/configuracoes', { method: 'PUT', body: JSON.stringify(body) });
      msg.className = 'msg ok';
      msg.textContent = 'Configurações salvas. O próximo recibo já sai com esses dados.';
      toast('Configurações salvas!');
    } catch (e) { msg.textContent = `Erro: ${e.message}`; }
  };

  window.enviarLogoConfig = async function (input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('pasta', 'marcas');
      const d = await api('/upload', { method: 'POST', body: fd });
      cfgLogo = d.url || '';
      cfgPreview();
      toast('Logo enviada. Clique em Salvar configurações.');
    } catch (e) { toast(e.message, true); }
    input.value = '';
  };

  window.removerLogoConfig = function () {
    cfgLogo = '';
    cfgPreview();
    toast('Logo removida. Clique em Salvar configurações.');
  };



  /* ── PROMOÇÃO POR TEMPO LIMITADO ── */
  let pmEsc = { categorias: new Set(), subcategorias: new Set(), produtos: new Set() };
  const pmLocal = (ms) => { const d = new Date(ms); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
  const pmMs = (v) => { const t = new Date(v).getTime(); return Number.isFinite(t) ? t : NaN; };
  window.pmPct = (n) => { $('pm-pct').value = n; pmResumo(); };
  window.pmAgora = () => { $('pm-ini').value = pmLocal(Date.now()); pmResumo(); };
  window.pmDur = (h, m) => { const ini = pmMs($('pm-ini').value); const base = Number.isFinite(ini) ? ini : Date.now(); if (!Number.isFinite(ini)) $('pm-ini').value = pmLocal(base); $('pm-fim').value = pmLocal(base + (h * 60 + m) * 60000); pmResumo(); };
  window.pmHoje = () => { const d = new Date(); d.setHours(23, 59, 0, 0); if (!$('pm-ini').value) $('pm-ini').value = pmLocal(Date.now()); $('pm-fim').value = pmLocal(d.getTime()); pmResumo(); };
  window.pmModo = () => { const tudo = document.querySelector('input[name=pm-modo]:checked').value === 'tudo'; $('pm-escolher').style.display = tudo ? 'none' : ''; pmResumo(); };

  function pmParticipa(p) {
    const tudo = document.querySelector('input[name=pm-modo]:checked').value === 'tudo';
    const dentro = tudo || pmEsc.categorias.has(p.categoria) || (p.subcategoria && pmEsc.subcategorias.has(p.subcategoria)) || pmEsc.produtos.has(Number(p.id));
    if (!dentro || p.ativo === false) return false;
    if (!$('pm-incl').checked && Number(p.preco_antigo) > Number(p.preco)) return false;
    return Number(p.preco) > 0;
  }
  function pmResumo() {
    const n = produtos.filter(pmParticipa).length;
    const pct = Number(String($('pm-pct').value).replace(',', '.'));
    const ex = produtos.find(pmParticipa);
    $('pm-resumo').textContent = `${n} produto(s) ativo(s) participam.` + (ex && pct > 0 ? ` Exemplo: ${ex.nome} de ${brl(ex.preco)} por ${brl(ex.preco * (1 - pct / 100))}.` : '');
  }
  function pmRenderCats() {
    $('pm-cats').innerHTML = CAT_ORDEM.map((cat) => {
      const subs = (SUBS[cat] || []).map(([v, l]) => `<label style="text-transform:none;letter-spacing:0;font-size:.85rem;display:inline-flex;gap:5px;align-items:center;margin:4px 14px 0 0;font-weight:400;"><input type="checkbox" data-pm-sub="${esc(v)}" ${pmEsc.subcategorias.has(v) ? 'checked' : ''}> ${esc(l)}</label>`).join('');
      return `<div style="margin-bottom:10px;"><label style="text-transform:none;letter-spacing:0;font-size:.95rem;display:flex;gap:6px;align-items:center;margin:0;"><input type="checkbox" data-pm-cat="${cat}" ${pmEsc.categorias.has(cat) ? 'checked' : ''}> <b>${esc(CAT_LABEL[cat])}</b> <span class="hint" style="margin:0;">(categoria inteira)</span></label><div style="margin-left:24px;">${subs}</div></div>`;
    }).join('');
    $('pm-cats').querySelectorAll('[data-pm-cat]').forEach((c) => c.addEventListener('change', () => { c.checked ? pmEsc.categorias.add(c.dataset.pmCat) : pmEsc.categorias.delete(c.dataset.pmCat); pmResumo(); }));
    $('pm-cats').querySelectorAll('[data-pm-sub]').forEach((c) => c.addEventListener('change', () => { c.checked ? pmEsc.subcategorias.add(c.dataset.pmSub) : pmEsc.subcategorias.delete(c.dataset.pmSub); pmResumo(); }));
  }
  function pmRenderChips() {
    $('pm-chips').innerHTML = [...pmEsc.produtos].map((id) => {
      const p = produtos.find((x) => Number(x.id) === id);
      return `<span class="pill" style="text-transform:none;letter-spacing:0;font-size:.78rem;padding:4px 10px;margin:0;">${esc(p ? p.nome : '#' + id)} <a href="#" data-pm-del="${id}" style="color:#fff;margin-left:6px;text-decoration:none;">&times;</a></span>`;
    }).join('');
    $('pm-chips').querySelectorAll('[data-pm-del]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); pmEsc.produtos.delete(Number(a.dataset.pmDel)); pmRenderChips(); pmResumo(); }));
  }
  function pmStatus(vigente, cfg) {
    const el = $('pm-status');
    if (!cfg || !cfg.ativa) { el.className = 'msg'; el.textContent = 'Nenhuma promoção ligada no momento.'; return; }
    const fim = new Date(cfg.fim).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    const ini = new Date(cfg.inicio).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    el.className = 'msg ok';
    el.textContent = vigente ? `No ar agora: ${cfg.percentual}% até ${fim}.` : (Date.now() < Date.parse(cfg.inicio) ? `Agendada: ${cfg.percentual}% de ${ini} até ${fim}.` : `Encerrada em ${fim}.`);
  }
  window.abrirPromo = async function () {
    trocarAba('promo');
    try { if (!produtos.length) await carregarProdutos(); } catch (_e) { /* segue */ }
    let r;
    try { r = await api('/promocao/config'); } catch (e) { toast(e.message, true); return; }
    const c = r.config || {};
    const e = c.escopo || {};
    pmEsc = { categorias: new Set(e.categorias || []), subcategorias: new Set(e.subcategorias || []), produtos: new Set((e.produtos || []).map(Number)) };
    $('pm-pct').value = c.percentual || '';
    $('pm-ini').value = c.inicio ? pmLocal(Date.parse(c.inicio)) : '';
    $('pm-fim').value = c.fim ? pmLocal(Date.parse(c.fim)) : '';
    $('pm-rot').value = c.rotulo || '';
    $('pm-incl').checked = c.incluirPromocionais === true;
    document.querySelector(`input[name=pm-modo][value=${e.tudo === false || !c.escopo ? 'escolher' : 'tudo'}]`).checked = true;
    if (!c.escopo) document.querySelector('input[name=pm-modo][value=tudo]').checked = true;
    pmRenderCats(); pmRenderChips(); pmModo(); pmStatus(r.vigente, c);
    $('pm-enc').classList.toggle('hidden', !c.ativa);
  };
  document.addEventListener('DOMContentLoaded', () => {
    const b = $('pm-busca');
    if (!b) return;
    b.addEventListener('input', () => {
      const q = semAcentoAdm(b.value.trim());
      if (q.length < 2) { $('pm-res').innerHTML = ''; return; }
      const achados = produtos.filter((p) => semAcentoAdm(p.nome).includes(q) && !pmEsc.produtos.has(Number(p.id))).slice(0, 6);
      $('pm-res').innerHTML = achados.map((p) => `<div><a href="#" data-pm-add="${p.id}" style="color:var(--acc2,#d9a);text-decoration:none;">+ ${esc(p.nome)}</a> <span class="hint" style="margin:0;">${brl(p.preco)}</span></div>`).join('') || '<span class="hint">Nenhum produto encontrado.</span>';
      $('pm-res').querySelectorAll('[data-pm-add]').forEach((a) => a.addEventListener('click', (ev) => { ev.preventDefault(); pmEsc.produtos.add(Number(a.dataset.pmAdd)); b.value = ''; $('pm-res').innerHTML = ''; pmRenderChips(); pmResumo(); }));
    });
    ['pm-pct', 'pm-incl'].forEach((id) => $(id).addEventListener('input', pmResumo));
  });
  function pmCorpo(ativa) {
    return {
      ativa,
      percentual: $('pm-pct').value,
      inicio: Number.isFinite(pmMs($('pm-ini').value)) ? new Date(pmMs($('pm-ini').value)).toISOString() : '',
      fim: Number.isFinite(pmMs($('pm-fim').value)) ? new Date(pmMs($('pm-fim').value)).toISOString() : '',
      rotulo: $('pm-rot').value.trim(),
      incluirPromocionais: $('pm-incl').checked,
      escopo: {
        tudo: document.querySelector('input[name=pm-modo]:checked').value === 'tudo',
        categorias: [...pmEsc.categorias], subcategorias: [...pmEsc.subcategorias], produtos: [...pmEsc.produtos],
      },
    };
  }
  window.pmSalvar = async function (ligar) {
    try {
      const r = await api('/promocao/config', { method: 'PUT', body: JSON.stringify(pmCorpo(ligar)) });
      toast(ligar ? 'Promoção salva e ligada.' : 'Promoção salva (desligada).');
      pmStatus(r.vigente, r.config);
      $('pm-enc').classList.toggle('hidden', !r.config.ativa);
    } catch (e) { toast(e.message, true); }
  };
  window.pmEncerrar = async function () {
    if (!window.confirm('Encerrar a promoção agora? Os preços voltam ao normal na hora.')) return;
    try {
      const corpo = pmCorpo(false);
      const r = await api('/promocao/config', { method: 'PUT', body: JSON.stringify(corpo) });
      toast('Promoção encerrada.'); pmStatus(r.vigente, r.config); $('pm-enc').classList.add('hidden');
    } catch (e) { toast(e.message, true); }
  };

  /* ── SUBCATEGORIAS (editáveis) ── */
  async function carregarSubs() {
    try {
      const r = await fetch(`${API}/subcategorias`, { cache: 'no-store' });
      const lista = await r.json();
      if (!Array.isArray(lista) || !lista.length) return;
      Object.keys(SUBS).forEach((k) => { SUBS[k] = []; });
      lista.forEach((x) => { (SUBS[x.categoria] = SUBS[x.categoria] || []).push([x.codigo, x.nome]); });
    } catch (_) { /* mantém a lista padrão */ }
  }
  let scDados = [];
  const CAT_ORDEM = ['cosmeticos', 'confeccao', 'kit'];
  window.abrirCategorias = async function () {
    trocarAba('categorias');
    await renderCategorias();
  };
  async function renderCategorias() {
    try { scDados = await api('/subcategorias-admin'); } catch (e) { $('catLista').innerHTML = `<p class="msg">Erro: ${esc(e.message)}</p>`; return; }
    $('catLista').innerHTML = CAT_ORDEM.map((cat) => {
      const itens = scDados.filter((x) => x.categoria === cat);
      return `<div class="sc-grp"><h4>${esc(CAT_LABEL[cat])}</h4>` +
        (itens.map((x, i) => `<div class="sc-row" id="sc-${x.id}">
          <input value="${esc(x.nome)}" maxlength="60" id="sc-n-${x.id}" onkeydown="if(event.key==='Enter')scSalvar(${x.id})">
          <span class="qt">${x.qtd} produto${x.qtd === 1 ? '' : 's'}</span>
          <button type="button" class="btn sm sec" ${i === 0 ? 'disabled' : ''} onclick="scMover(${x.id},-1)" title="Subir">↑</button>
          <button type="button" class="btn sm sec" ${i === itens.length - 1 ? 'disabled' : ''} onclick="scMover(${x.id},1)" title="Descer">↓</button>
          <button type="button" class="btn sm" onclick="scSalvar(${x.id})">Salvar nome</button>
          <button type="button" class="btn sm sec" onclick="scExcluir(${x.id})">Excluir</button>
        </div>`).join('') || '<p class="hint">Nenhuma subcategoria.</p>') +
        `<div class="sc-add"><input id="sc-novo-${cat}" maxlength="60" placeholder="Nova subcategoria em ${esc(CAT_LABEL[cat])}" onkeydown="if(event.key==='Enter')scCriar('${cat}')"><button type="button" class="btn sm" onclick="scCriar('${cat}')">Adicionar</button></div></div>`;
    }).join('');
  }
  async function scRefresh() { await carregarSubs(); preencherSelects(); await renderCategorias(); }
  window.scCriar = async function (cat) {
    const nome = $(`sc-novo-${cat}`).value.trim();
    if (!nome) return toast('Digite o nome da subcategoria.', true);
    try { await api('/subcategorias-admin', { method: 'POST', body: JSON.stringify({ categoria: cat, nome }) }); toast('Subcategoria criada.'); await scRefresh(); } catch (e) { toast(e.message, true); }
  };
  window.scSalvar = async function (id) {
    const nome = $(`sc-n-${id}`).value.trim();
    try { await api(`/subcategorias-admin/${id}`, { method: 'PUT', body: JSON.stringify({ nome }) }); toast('Nome salvo.'); await scRefresh(); } catch (e) { toast(e.message, true); }
  };
  window.scMover = async function (id, d) {
    const it = scDados.find((x) => x.id === id);
    const grupo = scDados.filter((x) => x.categoria === it.categoria);
    const i = grupo.findIndex((x) => x.id === id), j = i + d;
    if (j < 0 || j >= grupo.length) return;
    [grupo[i], grupo[j]] = [grupo[j], grupo[i]];
    const ids = CAT_ORDEM.flatMap((c) => (c === it.categoria ? grupo : scDados.filter((x) => x.categoria === c)).map((x) => x.id));
    try { await api('/subcategorias-ordem', { method: 'PUT', body: JSON.stringify({ ids }) }); await scRefresh(); } catch (e) { toast(e.message, true); }
  };
  window.scExcluir = async function (id) {
    const it = scDados.find((x) => x.id === id);
    if (!it) return;
    if (it.qtd === 0) {
      if (!confirm(`Excluir a subcategoria "${it.nome}"?`)) return;
      try { await api(`/subcategorias-admin/${id}`, { method: 'DELETE' }); toast('Subcategoria excluída.'); await scRefresh(); } catch (e) { toast(e.message, true); }
      return;
    }
    const opts = scDados.filter((x) => x.id !== id).map((x) => `<option value="${x.id}">${esc(CAT_LABEL[x.categoria])} › ${esc(x.nome)}</option>`).join('') + '<option value="nenhuma">Deixar sem subcategoria</option>';
    $(`sc-${id}`).insertAdjacentHTML('beforeend', `<div class="sc-del">Mover os ${it.qtd} produto(s) para: <select id="sc-d-${id}">${opts}</select>
      <button type="button" class="btn sm" onclick="scConfirmar(${id})">Mover e excluir</button><button type="button" class="btn sm sec" onclick="renderCategoriasPub()">Cancelar</button></div>`);
  };
  window.renderCategoriasPub = renderCategorias;
  window.scConfirmar = async function (id) {
    const dest = $(`sc-d-${id}`).value;
    try { const r = await api(`/subcategorias-admin/${id}?mover=${encodeURIComponent(dest)}`, { method: 'DELETE' }); toast(`Excluída. ${r.movidos} produto(s) movido(s).`); await scRefresh(); carregarProdutos(); } catch (e) { toast(e.message, true); }
  };

  window.addEventListener('DOMContentLoaded', () => {
    carregarSubs().then(() => { preencherSelects(); });
    atualizarTela();
    setInterval(() => { if (getToken()) carregarVendas(true); }, 60000);
  });

  // ---------- Código de barras (câmera + leitor USB) ----------
  function gtinOk(c) {
    if (![8, 12, 13, 14].includes(c.length)) return false;
    const d = c.split('').map(Number); const chk = d.pop(); let t = 0;
    d.reverse().forEach((n, i) => { t += n * (i % 2 === 0 ? 3 : 1); });
    return (10 - (t % 10)) % 10 === chk;
  }
  let scStream = null, scTimer = null, scZx = null, scAtivo = false;

  function scInfo(html, erro) {
    const el = $('f-gtin-info');
    el.innerHTML = html;
    el.style.color = erro ? '#ff8a8a' : '';
  }

  async function tratarGtin(codigo) {
    const g = String(codigo || '').replace(/\D+/g, '');
    $('f-gtin').value = g;
    if (!g) { scInfo('Câmera do celular ou leitor USB (o leitor digita o número e dá Enter).'); return; }
    if (!gtinOk(g)) { scInfo('Código inválido (dígito verificador não confere). Leia de novo ou confira os números.', true); return; }
    try {
      const r = await api(`/produtos-gtin/${g}`);
      if (r.produto && r.produto.id !== editId) {
        scInfo(`Este código já está no produto <b>#${r.produto.id} · ${esc(r.produto.nome)}</b>. <a href="#" id="scAbrir">Abrir esse produto</a> para ajustar o estoque.`, true);
        $('scAbrir').onclick = (e) => { e.preventDefault(); window.editarProduto(r.produto.id); };
        return;
      }
      scInfo('Código lido e válido.');
      if (!$('f-nome').value.trim() && !editId) {
        scInfo('Código lido e válido. Procurando o produto na internet…');
        const s2 = await api(`/gtin-sugestao/${g}`).catch(() => null);
        if (s2 && s2.achou) {
          scInfo(`Encontrado: <b>${esc(s2.nome)}</b>${s2.marca ? ' · ' + esc(s2.marca) : ''} <span style="opacity:.7">(${esc(s2.fonte || '')})</span>. <a href="#" id="scUsar">Usar nome${s2.marca ? ' e marca' : ''}</a>`);
          $('scUsar').onclick = (e) => { e.preventDefault(); $('f-nome').value = s2.nome; if (s2.marca && !$('f-marca').value) $('f-marca').value = s2.marca; scInfo('Nome preenchido. Revise antes de salvar.'); };
        } else {
          scInfo('Código lido e válido. Não encontrei o produto nas bases consultadas; digite o nome.');
          $('f-nome').focus();
        }
      }
    } catch (e) {
      scInfo(`Código lido, mas não consegui conferir duplicidade: ${esc(e.message)}`, true);
    }
  }

  function pararScanner() {
    scAtivo = false;
    if (scTimer) { clearInterval(scTimer); scTimer = null; }
    if (scZx) { try { scZx.reset(); } catch (_e) {} scZx = null; }
    if (scStream) { scStream.getTracks().forEach((t) => t.stop()); scStream = null; }
    const ov = $('scOverlay'); if (ov) ov.style.display = 'none';
  }

  let scDetCls = null;
  async function carregarDetector() {
    if (scDetCls) return scDetCls;
    if (!window.BarcodeDetectionAPI) {
      await new Promise((ok, no) => {
        const sc = document.createElement('script');
        sc.src = '/vendor/barcode-detector.js?v=1';
        sc.onload = ok; sc.onerror = () => no(new Error('Não consegui carregar o leitor. Digite o número do código.'));
        document.head.appendChild(sc);
      });
    }
    window.BarcodeDetectionAPI.setZXingModuleOverrides({ locateFile: (p) => '/vendor/' + p });
    scDetCls = window.BarcodeDetectionAPI.BarcodeDetector;
    return scDetCls;
  }

  async function lerFoto(file) {
    if (!file) return;
    try {
      toast('Lendo a foto…');
      const Det = await carregarDetector();
      const det = new Det({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      const bmp = await createImageBitmap(file);
      const r = await det.detect(bmp);
      const c = r && r[0] ? String(r[0].rawValue).replace(/\D+/g, '') : '';
      if (!c) { toast('Não achei código nessa foto. Tente de perto, com boa luz, ou digite o número.', true); return; }
      pararScanner();
      tratarGtin(c);
    } catch (e) { toast(e.message || 'Falha ao ler a foto.', true); }
  }
  window.fecharScanner = pararScanner;

  window.abrirScanner = async function () {
    let ov = $('scOverlay');
    if (!ov) {
      ov = document.createElement('div'); ov.id = 'scOverlay'; ov.className = 'sc-ov';
      ov.innerHTML = '<div class="sc-box"><div class="sc-frame"><video id="scVideo" playsinline muted></video></div><div class="hint" id="scMsg" style="margin:10px 0;">Aponte para o código de barras da embalagem, bem iluminado e a uns 15 cm.</div><div style="display:flex;gap:8px;"><button type="button" class="btn" style="flex:1;" onclick="fecharScanner()">Cancelar</button><button type="button" class="btn" style="flex:1;" onclick="document.getElementById(\'scFoto\').click()">Tirar foto do código</button></div><input type="file" id="scFoto" accept="image/*" capture="environment" style="display:none"></div>';
      document.body.appendChild(ov);
      ov.addEventListener('click', (e) => { if (e.target === ov) pararScanner(); });
      $('scFoto').addEventListener('change', (e) => { lerFoto(e.target.files[0]); e.target.value = ''; });
    }
    ov.style.display = 'flex';
    const msg = $('scMsg'), video = $('scVideo');
    msg.textContent = 'Abrindo a câmera…';
    scAtivo = true;
    let ultimo = '', repetido = 0;
    const achou = (txt) => {
      const c = String(txt || '').replace(/\D+/g, '');
      if (!scAtivo || !gtinOk(c)) return;
      // exige duas leituras iguais seguidas para evitar leitura errada
      if (c === ultimo) repetido += 1; else { ultimo = c; repetido = 1; }
      if (repetido >= 2) { pararScanner(); if (navigator.vibrate) navigator.vibrate(80); tratarGtin(c); }
    };
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Este navegador não permite usar a câmera aqui.');
      const Det = await carregarDetector();
      scStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      video.srcObject = scStream;
      try { await video.play(); } catch (_e) { /* já está tocando */ }
      try { const tr = scStream.getVideoTracks()[0]; await tr.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (_e) { /* nem toda câmera aceita */ }
      const det = new Det({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      msg.textContent = 'Procurando o código… aponte para as barras, sem reflexo.';
      const inicio = Date.now();
      let ocupado = false;
      scTimer = setInterval(async () => {
        if (ocupado || !scAtivo || video.readyState < 2) return;
        ocupado = true;
        try { const r = await det.detect(video); if (r && r[0]) achou(r[0].rawValue); } catch (_e) { /* quadro ruim */ }
        ocupado = false;
        if (scAtivo && Date.now() - inicio > 15000) msg.textContent = 'Ainda não consegui. Afaste ou aproxime um pouco, ou use "Tirar foto do código" / digite o número.';
      }, 200);
    } catch (e) {
      pararScanner();
      const nome = e && e.name;
      toast(nome === 'NotAllowedError' ? 'Permita o acesso à câmera no navegador e tente de novo.' : (e.message || 'Não foi possível abrir a câmera.'), true);
      $('f-gtin').focus();
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    const g = $('f-gtin');
    if (!g) return;
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); tratarGtin(g.value); } });
    g.addEventListener('change', () => { if (g.value.trim()) tratarGtin(g.value); });
  });

  /* ---- adicionar / excluir item da venda ---- */
  function acharPorCodigo(codigo) {
    const g = String(codigo || '').replace(/\D+/g, '');
    if (!g) return null;
    for (const p of produtos) {
      const vs = Array.isArray(p.variacoes) ? p.variacoes : [];
      const i = vs.findIndex((x) => x.gtin === g);
      if (i >= 0) return { p, v: vs[i], i };
      if (p.gtin === g && !vs.length) return { p, v: null, i: -1 };
    }
    return null;
  }
  async function acharCodigo(codigo) {
    const g = String(codigo || '').replace(/\D+/g, '');
    let r = acharPorCodigo(g);
    if (r) return r;
    try {
      const a = await api(`/bipar/${g}`);
      if (a && a.achou) {
        const idx = produtos.findIndex((x) => x.id === a.produto.id);
        if (idx >= 0) produtos[idx] = a.produto; else produtos.push(a.produto);
        r = acharPorCodigo(g);
      }
    } catch (_e) { /* sem resposta: trata como não achado */ }
    return r;
  }
  const rotuloItem = (c) => `${c.p.nome}${c.v ? ' (' + [c.v.tamanho, c.v.cor].filter(Boolean).join(', ') + ')' : ''}`;

  window.abrirAdicionar = async function () {
    trocaModo = 'add';
    trocaIdx = -1;
    if (!produtos.length) { try { produtos = await api('/produtos?all=1'); } catch (_) {} }
    const box = $('trocaBox');
    box.innerHTML = `<div class="tr-box">
      <strong>Adicionar item ao pedido</strong>
      <div class="grid" style="margin-top:10px;">
        <div class="full"><label for="ad-bipe">Bipar o código de barras</label><div style="display:flex;gap:8px;"><input id="ad-bipe" inputmode="numeric" placeholder="Bipe aqui (ou escolha abaixo)" style="flex:1;"><button type="button" class="btn sec" onclick="camBipe('add')">Câmera</button></div></div>
        <div><label for="tr-busca">Buscar por nome</label><input id="tr-busca" placeholder="Digite parte do nome"></div>
        <div class="full"><label for="tr-prod">Item</label><select id="tr-prod"></select></div>
        <div id="tr-varwrap"><label for="tr-var">Tamanho / cor</label><select id="tr-var"></select></div>
        <div><label for="tr-qe">Quantidade</label><input id="tr-qe" type="number" min="1" max="99" value="1"></div>
        <div><label for="tr-preco">Preço unitário (R$)</label><input id="tr-preco" inputmode="decimal"></div>
      </div>
      <p id="tr-prev" class="hint" style="margin:8px 0;"></p>
      <button type="button" class="btn" onclick="confirmarAdicao()">Adicionar ao pedido</button>
      <button type="button" class="btn sec" onclick="document.getElementById('trocaBox').innerHTML=''">Cancelar</button>
      <div id="tr-msg" class="msg"></div></div>`;
    const preencher = () => {
      const q = semAcentoAdm($('tr-busca').value);
      const atual = $('tr-prod').value;
      const lista = produtos.filter((p) => p.ativo !== false && (!q || semAcentoAdm(p.nome).includes(q)));
      $('tr-prod').innerHTML = lista.map((p) => `<option value="${p.id}">${esc(p.nome)} — ${brl(p.preco)}</option>`).join('') || '<option value="">Nenhum produto encontrado</option>';
      if (lista.some((p) => String(p.id) === atual)) $('tr-prod').value = atual;
      trocaProdChange(false);
    };
    $('tr-busca').addEventListener('input', preencher);
    $('tr-prod').addEventListener('change', () => trocaProdChange(false));
    ['tr-qe', 'tr-preco'].forEach((i) => $(i).addEventListener('input', trocaPreview));
    window.__addBipe = async (codigo) => {
      const c = await acharCodigo(codigo);
      $('ad-bipe').value = '';
      if (!c) { $('tr-msg').textContent = 'Código não encontrado nos produtos.'; return { ok: false, msg: 'Código não encontrado nos produtos.' }; }
      $('tr-msg').textContent = '';
      $('tr-busca').value = '';
      preencher();
      $('tr-prod').value = String(c.p.id);
      trocaProdChange(false);
      if (c.i >= 0) $('tr-var').value = String(c.i);
      $('tr-qe').value = '1';
      trocaPreview();
      $('tr-msg').className = 'msg ok';
      $('tr-msg').textContent = `Selecionado: ${rotuloItem(c)}. Confirme para adicionar.`;
      return { ok: true, msg: `Selecionado: ${rotuloItem(c)}` };
    };
    $('ad-bipe').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); window.__addBipe($('ad-bipe').value); } });
    preencher();
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    $('ad-bipe').focus();
  };

  window.confirmarAdicao = async function () {
    const msg = $('tr-msg');
    msg.className = 'msg';
    const p = produtos.find((x) => String(x.id) === $('tr-prod').value);
    if (!p) { msg.textContent = 'Escolha o item.'; return; }
    const vs = trocaVar();
    const v = vs.length ? vs[Number($('tr-var').value)] : null;
    if (vs.length && !v) { msg.textContent = 'Escolha o tamanho/cor.'; return; }
    const preco = parseMoney($('tr-preco').value);
    const body = { id: p.id, qty: Number($('tr-qe').value), tamanho: v ? v.tamanho || '' : '', cor: v ? v.cor || '' : '', preco: Number.isFinite(preco) && preco >= 0 ? preco : undefined };
    try {
      vendaAtual = await api(`/vendas/${vendaAtual.id}/itens`, { method: 'POST', body: JSON.stringify(body) });
      renderDetalhe();
      carregarProdutos();
      carregarVendas(true);
      toast(`Item adicionado. Novo total: ${brl(vendaAtual.total)}${vendaAtual.saldo > 0 ? '. Saldo a receber: ' + brl(vendaAtual.saldo) : ''}.`);
    } catch (e) { msg.textContent = `Erro: ${e.detail || e.message}`; }
  };

  window.excluirItemVenda = async function (idx) {
    const it = vendaAtual.itens[idx];
    if (!it) return;
    let qty = it.qty;
    if (it.qty > 1) {
      const r = window.prompt(`Quantas unidades de "${it.nome}" excluir do pedido? (1 a ${it.qty})`, String(it.qty));
      if (r === null) return;
      qty = parseInt(r, 10);
      if (!Number.isInteger(qty) || qty < 1 || qty > it.qty) { toast('Quantidade inválida.', true); return; }
    } else if (!window.confirm(`Excluir "${it.nome}${it.variacao ? ' (' + it.variacao + ')' : ''}" do pedido? O item volta ao estoque.`)) return;
    try {
      const r = await api(`/vendas/${vendaAtual.id}/itens/${idx}?qty=${qty}`, { method: 'DELETE' });
      vendaAtual = r;
      renderDetalhe();
      carregarProdutos();
      carregarVendas(true);
      let aviso = `Item excluído e devolvido ao estoque. Novo total: ${brl(r.total)}.`;
      if (r.a_devolver > 0) aviso += ` O cliente pagou ${brl(r.a_devolver)} a mais: devolva esse valor (estorne o pagamento e registre de novo só o valor certo).`;
      toast(aviso);
    } catch (e) { toast(e.message, true); }
  };

  /* ---- código de barras: desenho EAN ---- */
  const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
  const EAN_R = EAN_L.map((c) => c.split('').map((b) => (b === '1' ? '0' : '1')).join(''));
  const EAN_G = EAN_R.map((c) => c.split('').reverse().join(''));
  const EAN_PAR = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
  function eanModulos(code) {
    let c = String(code).replace(/\D+/g, '');
    if (c.length === 12) c = '0' + c;
    if (c.length === 13) {
      const par = EAN_PAR[Number(c[0])];
      let m = '101';
      for (let i = 0; i < 6; i++) m += (par[i] === 'L' ? EAN_L : EAN_G)[Number(c[i + 1])];
      m += '01010';
      for (let i = 7; i < 13; i++) m += EAN_R[Number(c[i])];
      return m + '101';
    }
    if (c.length === 8) {
      let m = '101';
      for (let i = 0; i < 4; i++) m += EAN_L[Number(c[i])];
      m += '01010';
      for (let i = 4; i < 8; i++) m += EAN_R[Number(c[i])];
      return m + '101';
    }
    return null;
  }
  function eanSvg(code, modMm, altMm) {
    const m = eanModulos(code);
    if (!m) return '';
    const Q = 7;
    let rects = '';
    for (let i = 0; i < m.length;) {
      if (m[i] === '1') { let j = i; while (j < m.length && m[j] === '1') j++; rects += `<rect x="${i + Q}" y="0" width="${j - i}" height="1"/>`; i = j; } else i++;
    }
    const w = (m.length + 2 * Q) * modMm;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${m.length + 2 * Q} 1" preserveAspectRatio="none" width="${w}mm" height="${altMm}mm" shape-rendering="crispEdges" fill="#000">${rects}</svg>`;
  }

  /* ---- etiquetas ---- */
  const ETQ_CFG = 'nimari_etq_cfg';
  let etqQtd = {};
  const etqChave = (p, v) => `${p.id}|${v ? v.tamanho || '' : ''}|${v ? v.cor || '' : ''}`;
  window.abrirEtiquetas = async function () {
    if (!produtos.length) { try { produtos = await api('/produtos?all=1'); } catch (_) {} }
    try { const c = JSON.parse(localStorage.getItem(ETQ_CFG) || '{}'); if (c.w) $('etq-w').value = c.w; if (c.h) $('etq-h').value = c.h; if (c.p !== undefined) $('etq-preco').value = c.p; if (c.f) $('etq-fmt').value = c.f; etqFmt(); } catch (_e) { /* padrão */ }
    trocarAba('etiquetas');
    etqRender();
    setTimeout(() => $('ent-cod') && $('ent-cod').focus(), 200);
  };
  window.gerarPendentes = async function () {
    if (!window.confirm('Gerar o código de barras interno de todos os itens que ainda não têm um? Nada é impresso.')) return;
    try {
      const r = await api('/etiquetas/gerar-pendentes', { method: 'POST', body: '{}' });
      toast(r.gerados ? `${r.gerados} código(s) gerado(s) em ${r.produtos} produto(s).` : 'Todos os itens já têm código de barras.');
      await carregarProdutos();
      etqRender();
    } catch (e) { toast(e.message, true); }
  };
  window.etqFmt = function () { const a4 = $('etq-fmt').value === 'a4'; $('etq-pular-box').style.display = a4 ? '' : 'none'; };
  window.etqSalvarCfg = function () { try { localStorage.setItem(ETQ_CFG, JSON.stringify({ w: $('etq-w').value, h: $('etq-h').value, p: $('etq-preco').value, f: $('etq-fmt').value })); } catch (_e) { /* ok */ } };
  function etqLinhas() {
    const q = semAcentoAdm($('etq-busca').value);
    const out = [];
    produtos.filter((p) => p.ativo !== false && (!q || semAcentoAdm(`${p.nome} ${p.marca} ${p.sku} ${p.gtin || ''}`).includes(q))).forEach((p) => {
      const vs = Array.isArray(p.variacoes) ? p.variacoes : [];
      if (vs.length) vs.forEach((v) => out.push({ p, v }));
      else out.push({ p, v: null });
    });
    return out;
  }
  window.etqRender = function () {
    const linhas = etqLinhas();
    $('etq-lista').innerHTML = linhas.map(({ p, v }, i) => {
      const k = etqChave(p, v);
      const lab = v ? [v.tamanho, v.cor].filter(Boolean).join(', ') : '';
      const g = v ? v.gtin : p.gtin;
      const est = (v ? v.estoque : p.estoque);
      return `<div class="etq-row"><span><strong>${esc(p.nome)}</strong>${lab ? ' <small>(' + esc(lab) + ')</small>' : ''}<br><small>estoque: ${est === null || est === undefined || est === '' ? 'sem controle' : esc(est)}</small></span>
        <input type="number" min="0" max="500" value="${esc(etqQtd[k] || 0)}" data-k="${esc(k)}" oninput="etqQtdSet(this)" title="Quantidade de etiquetas">
        <span class="cod"><small>${g ? esc(g) : 'código novo será criado'}</small></span></div>`;
    }).join('') || '<p class="hint">Nenhum produto encontrado.</p>';
    etqResumo();
  };
  window.etqQtdSet = function (el) { etqQtd[el.dataset.k] = Math.max(0, Math.min(500, parseInt(el.value, 10) || 0)); etqResumo(); };
  function etqResumo() {
    const tot = Object.values(etqQtd).reduce((a, n) => a + n, 0);
    const kinds = Object.values(etqQtd).filter((n) => n > 0).length;
    $('etq-resumo').textContent = tot ? `${tot} etiqueta(s) de ${kinds} item(ns) selecionadas.` : 'Nenhuma etiqueta selecionada.';
  }
  window.etqPreencher = function (modo) {
    etqLinhas().forEach(({ p, v }) => {
      const est = v ? v.estoque : p.estoque;
      etqQtd[etqChave(p, v)] = modo === 'zero' ? 0 : modo === 'um' ? 1 : Math.max(0, Math.min(500, Number(est) || 0));
    });
    etqRender();
  };

  function etqHtml(lista, W, H, comPreco, a4, pular) {
    const pad = 1.5;
    const faixaLogo = Math.min(7, H * 0.2);            // faixa da logo (esquerda)
    const faixaPreco = comPreco ? Math.min(7, H * 0.22) : 0; // faixa do preço (direita), fora do código
    const disp = W - 2 * pad - faixaLogo - faixaPreco - (comPreco ? 1 : 0.5);
    const mod = Math.max(0.25, Math.floor((disp / 109) / 0.125) * 0.125); // 109 módulos = barras + margens
    const alt = Math.max(6, Math.min(13, H * 0.36));
    const grande = W >= 48;
    const fNome = grande ? 8 : 6.5, fVar = grande ? 8 : 6.5, fPreco = Math.min(13, faixaPreco * 1.75 || 0), fNum = grande ? 7 : 5.5;
    const logoH = H - 2 * pad;
    const base = location.origin;
    const un = (n) => `${n}mm`;
    const etq = lista.map((e) => {
      const lab = [e.tamanho, e.cor].filter(Boolean).join(' ');
      const svg = eanSvg(e.gtin, mod, alt);
      const um = `<div class="l"><div class="lg"><img src="${base}/img/nimari-logo-etiqueta.png" alt=""></div><div class="m"><div class="n">${esc(e.nome)}</div><div class="v">${esc(lab)}</div><div class="b">${svg || ''}</div><div class="d">${esc(e.gtin)}</div></div>${comPreco ? `<div class="p"><span>${esc(brl(e.preco))}</span></div>` : ''}</div>`;
      return Array(e.qtd).fill(um);
    }).flat();
    let corpo, cssA4 = '';
    if (a4) {
      const M = 8, G = 1.5;
      const cols = Math.max(1, Math.floor((210 - 2 * M + G) / (W + G)));
      const rows = Math.max(1, Math.floor((297 - 2 * M + G) / (H + G)));
      const todas = Array(Math.max(0, pular || 0)).fill('<div class="l vazia"></div>').concat(etq);
      const pgs = [];
      for (let i = 0; i < todas.length; i += cols * rows) pgs.push(`<div class="pg">${todas.slice(i, i + cols * rows).join('')}</div>`);
      corpo = pgs.join('');
      cssA4 = `@page{size:A4;margin:0}.pg{width:210mm;height:297mm;padding:${M}mm;display:grid;grid-template-columns:repeat(${cols},${W}mm);grid-auto-rows:${H}mm;gap:${G}mm;align-content:start;justify-content:start;page-break-after:always;break-after:page;overflow:hidden}.l{page-break-after:auto;break-after:auto;border:.2mm dashed #bbb}.l.vazia{border-color:transparent}@media screen{.pg{background:#fff;margin:0 auto 8px}.l{margin:0!important}}`;
    } else corpo = etq.join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas Nimari</title><style>
      ${a4 ? '' : `@page{size:${un(W)} ${un(H)};margin:0}`}
      *{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}
      .l{width:${un(W)};height:${un(H)};padding:${un(pad)};overflow:hidden;page-break-after:always;break-after:page;font-family:Arial,Helvetica,sans-serif;color:#000;display:flex;align-items:stretch;gap:${un(comPreco ? 0.5 : 0.25)}}
      .lg{flex:0 0 ${un(faixaLogo)};display:flex;align-items:center;justify-content:center}
      .lg img{height:${un(logoH)};width:auto;max-width:${un(faixaLogo)};object-fit:contain;display:block}
      .m{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;align-items:center}
      .n{width:100%;font-size:${fNome}pt;font-weight:700;line-height:1.12;max-height:2.3em;overflow:hidden}
      .v{width:100%;font-size:${fVar}pt;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .b{margin-top:auto;line-height:0}.b svg{display:block}
      .d{font-size:${fNum}pt;letter-spacing:.3mm;line-height:1.1;margin-top:.3mm}
      .p{flex:0 0 ${un(faixaPreco)};display:flex;align-items:center;justify-content:center}
      .p span{writing-mode:vertical-rl;transform:rotate(180deg);font-weight:700;font-size:${fPreco}pt;white-space:nowrap;line-height:1}
      @media screen{body{background:#ddd;padding:8px}.l{background:#fff;margin:0 0 8px;border:1px dashed #999}}
      ${cssA4}
    </style></head><body>${corpo}</body></html>`;
  }
  window.etqImprimir = async function () {
    const msg = $('etq-msg');
    msg.className = 'msg';
    const sel = [];
    produtos.forEach((p) => {
      const vs = Array.isArray(p.variacoes) ? p.variacoes : [];
      if (vs.length) vs.forEach((v) => { const q = etqQtd[etqChave(p, v)] || 0; if (q > 0) sel.push({ id: p.id, tamanho: v.tamanho || '', cor: v.cor || '', qtd: q }); });
      else { const q = etqQtd[etqChave(p, null)] || 0; if (q > 0) sel.push({ id: p.id, qtd: q }); }
    });
    if (!sel.length) { msg.textContent = 'Informe a quantidade de etiquetas de pelo menos um item.'; return; }
    const W = Math.max(20, Number($('etq-w').value) || 40);
    const H = Math.max(15, Number($('etq-h').value) || 25);
    const w = window.open('', '_blank');
    if (!w) { msg.textContent = 'O navegador bloqueou a janela de impressão. Permita pop-ups para este site e tente de novo.'; return; }
    w.document.write('<p style="font-family:sans-serif">Gerando etiquetas…</p>');
    try {
      const r = await api('/etiquetas/codigos', { method: 'POST', body: JSON.stringify({ itens: sel }) });
      const sem = r.etiquetas.filter((e) => !eanModulos(e.gtin));
      const html = etqHtml(r.etiquetas.filter((e) => eanModulos(e.gtin)), W, H, $('etq-preco').value === '1', $('etq-fmt').value === 'a4', Math.max(0, parseInt($('etq-pular').value, 10) || 0));
      w.document.open(); w.document.write(html); w.document.close();
      w.focus();
      const imgs = Array.from(w.document.images);
      Promise.all(imgs.map((i) => (i.complete ? 1 : new Promise((ok) => { i.onload = i.onerror = ok; }))))
        .then(() => setTimeout(() => { try { w.print(); } catch (_e) { /* o usuário imprime pelo menu */ } }, 300));
      const novos = r.etiquetas.filter((e) => e.novo).length;
      msg.className = 'msg ok';
      msg.textContent = `${r.etiquetas.reduce((a, e) => a + e.qtd, 0)} etiqueta(s) enviadas para impressão.${novos ? ` ${novos} código(s) interno(s) novo(s) criado(s).` : ''}${sem.length ? ` Atenção: ${sem.length} item(ns) com código de 14 dígitos não puderam ser desenhados.` : ''}`;
      carregarProdutos().then(etqRender).catch(() => {});
    } catch (e) { w.close(); msg.className = "msg err"; msg.textContent = `Erro: ${e.message}`; toast(e.message, true); }
  };

  /* ---- entrada de estoque por bipe ---- */
  async function processaEntrada(cod) {
    const qty = Math.max(1, parseInt($('ent-qty').value, 10) || 1);
    const log = (txt, erro) => { const d = document.createElement('div'); d.textContent = txt; if (erro) d.style.color = '#ff8a8a'; $('ent-log').prepend(d); };
    try {
      const c = await acharCodigo(cod);
      if (!c) { log(`${cod}: código não encontrado nos produtos.`, true); return { ok: false, msg: `${cod}: não encontrado` }; }
      const r = await api('/estoque/entrada', { method: 'POST', body: JSON.stringify({ id: c.p.id, tamanho: c.v ? c.v.tamanho || '' : '', cor: c.v ? c.v.cor || '' : '', qty }) });
      log(`+${qty} ${rotuloItem(c)} → estoque agora: ${r.estoque}`);
      if (c.v) c.v.estoque = r.estoque; else c.p.estoque = r.estoque;
      return { ok: true, msg: `+${qty} ${rotuloItem(c)} (estoque ${r.estoque})` };
    } catch (e) { log(`${cod}: ${e.message}`, true); return { ok: false, msg: `${cod}: ${e.message}` }; }
  }
  window.entradaBipe = async function () {
    const cod = $('ent-cod').value.trim();
    $('ent-cod').value = '';
    if (!cod) return;
    const r = await processaEntrada(cod);
    if (r.ok && navigator.vibrate) navigator.vibrate(40);
    $('ent-cod').focus();
  };

  /* ---- bipar na lista de produtos e na nova venda ---- */
  async function bipeLista(codigo, viaCamera) {
    const c = await acharCodigo(codigo);
    if (c) { $('busca').value = ''; window.editarProduto(c.p.id); toast(`Aberto: ${rotuloItem(c)}`); return { ok: true, msg: `Aberto: ${rotuloItem(c)}` }; }
    if (window.confirm(`O código ${codigo} ainda não está cadastrado. Cadastrar um produto novo com ele?`)) {
      window.novoProduto();
      $('f-gtin').value = codigo;
      $('f-gtin').dispatchEvent(new Event('change'));
    }
    return { ok: false, msg: `${codigo}: não cadastrado` };
  }
  async function bipeVenda(codigo) {
    const c = await acharCodigo(codigo);
    $('vf-prodBusca').value = '';
    if (!c) { toast(`Código ${codigo} não encontrado nos produtos.`, true); return { ok: false, msg: `${codigo}: não encontrado nos produtos` }; }
    const est = c.v ? c.v.estoque : c.p.estoque;
    if (est !== null && est !== undefined && est !== '' && Number(est) <= 0) { toast(`${rotuloItem(c)}: sem estoque.`, true); return { ok: false, msg: `${rotuloItem(c)}: sem estoque` }; }
    vfCand = [{ p: c.p, v: c.v }];
    window.vfAdd(0);
    toast(`Adicionado: ${rotuloItem(c)}`);
    $('vf-prodBusca').focus();
    return { ok: true, msg: `Adicionado: ${rotuloItem(c)}` };
  }

  /* ---- bipar com a câmera do celular (leitura contínua) ---- */
  let cbStream = null, cbTimer = null, cbAtivo = false;
  function cbParar() {
    cbAtivo = false;
    if (cbTimer) { clearInterval(cbTimer); cbTimer = null; }
    if (cbStream) { cbStream.getTracks().forEach((t) => t.stop()); cbStream = null; }
    const ov = $('cbOverlay'); if (ov) ov.style.display = 'none';
  }
  window.cbFechar = cbParar;
  function cbBip() {
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ac = new AC(); const o = ac.createOscillator(); const g = ac.createGain();
      o.frequency.value = 1100; g.gain.value = 0.08; o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.09);
      setTimeout(() => ac.close(), 300);
    } catch (_e) { /* sem som */ }
  }
  const CB_MODOS = {
    venda: { titulo: 'Bipar itens da venda', continuo: true, tratar: (c) => bipeVenda(c) },
    entrada: { titulo: 'Entrada de estoque', continuo: true, tratar: (c) => processaEntrada(c) },
    add: { titulo: 'Adicionar item ao pedido', continuo: false, tratar: (c) => window.__addBipe(c) },
    lista: { titulo: 'Abrir ou cadastrar produto', continuo: false, tratar: (c) => bipeLista(c, true) },
  };
  window.camBipe = async function (modo) {
    const cfg = CB_MODOS[modo];
    if (!cfg) return;
    let ov = $('cbOverlay');
    if (!ov) {
      ov = document.createElement('div'); ov.id = 'cbOverlay'; ov.className = 'sc-ov';
      ov.innerHTML = '<div class="sc-box"><div id="cbTitulo" style="font-weight:700;margin-bottom:8px;"></div><div class="sc-frame"><video id="cbVideo" playsinline muted></video></div><div id="cbMsg" class="hint" style="margin:10px 0;"></div><div id="cbLog" style="font-size:13px;min-height:54px;"></div><div style="display:flex;gap:8px;margin-top:8px;"><button type="button" class="btn" style="flex:1;" onclick="cbFechar()">Concluir</button></div></div>';
      document.body.appendChild(ov);
    }
    $('cbTitulo').textContent = cfg.titulo;
    $('cbLog').innerHTML = '';
    ov.style.display = 'flex';
    const msg = $('cbMsg'), video = $('cbVideo');
    msg.textContent = 'Abrindo a câmera…';
    cbAtivo = true;
    let ultimoCodigo = '', ultimoVisto = 0, ocupado = false;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Este navegador não permite usar a câmera aqui.');
      const Det = await carregarDetector();
      cbStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      video.srcObject = cbStream;
      try { await video.play(); } catch (_e) { /* já tocando */ }
      try { await cbStream.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch (_e) { /* ok */ }
      const det = new Det({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'] });
      msg.textContent = cfg.continuo ? 'Aponte para cada etiqueta. Tire a peça da frente da câmera antes de bipar a próxima.' : 'Aponte para o código de barras.';
      cbTimer = setInterval(async () => {
        if (ocupado || !cbAtivo || video.readyState < 2) return;
        ocupado = true;
        try {
          const r = await det.detect(video);
          const agora = Date.now();
          const c = r && r[0] ? String(r[0].rawValue).replace(/\D+/g, '') : '';
          if (c && gtinOk(c)) {
            // o mesmo código só vale de novo depois de sair do quadro
            const mesmo = c === ultimoCodigo && agora - ultimoVisto < 900;
            ultimoCodigo = c; ultimoVisto = agora;
            if (!mesmo) {
              cbBip(); if (navigator.vibrate) navigator.vibrate(60);
              const res = await cfg.tratar(c);
              const d = document.createElement('div');
              d.textContent = res && res.msg ? res.msg : c;
              d.style.color = res && res.ok ? '#9fe0bb' : '#ff8a8a';
              $('cbLog').prepend(d);
              while ($('cbLog').children.length > 4) $('cbLog').lastChild.remove();
              if (!cfg.continuo && res && res.ok) { cbParar(); }
              ultimoVisto = Date.now();
            }
          }
        } catch (_e) { /* quadro ruim */ }
        ocupado = false;
      }, 200);
    } catch (e) {
      cbParar();
      toast(e && e.name === 'NotAllowedError' ? 'Permita o acesso à câmera no navegador e tente de novo.' : (e.message || 'Não foi possível abrir a câmera.'), true);
    }
  };
  document.addEventListener('DOMContentLoaded', () => {
    const ehCodigo = (t) => /^\d{8,14}$/.test(String(t).trim());
    const b = $('busca');
    if (b) b.addEventListener('keydown', (e) => { if (e.key === 'Enter' && ehCodigo(b.value)) { e.preventDefault(); bipeLista(b.value.trim()); } });
    const v = $('vf-prodBusca');
    if (v) v.addEventListener('keydown', (e) => { if (e.key === 'Enter' && ehCodigo(v.value)) { e.preventDefault(); bipeVenda(v.value.trim()); } });
  });
})();
