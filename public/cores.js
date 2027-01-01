/* Cores dos produtos: nome da cor -> fundo da bolinha (usado na vitrine e na página do produto) */
(function () {
  const COR_HEX = {
    preto: '#1d1d1f', preta: '#1d1d1f', branco: '#fbfbfa', branca: '#fbfbfa', 'off white': '#f3efe6', 'branco gelo': '#eef3f5',
    nude: '#e0b99e', vermelho: '#c62828', vermelha: '#c62828', vinho: '#6d1a36', bordo: '#6b1e2e', rubi: '#9b1130',
    'azul marinho': '#1f2f5a', 'azul frozen': '#9fd3e6', azul: '#3b6fb6', 'azul bb': '#bfd9f0', 'azul bebe': '#bcd7ef', 'azul petroleo': '#1f5b66',
    rosa: '#f2a0b8', pink: '#ff2d87', 'rosa pink': '#ff4f98', 'rosa danone': '#f77fa8', 'rosa bebe': '#f7d9e0', 'rosa bb': '#f7d9e0', 'rosa romance': '#e9a3bd',
    rose: '#d99a94', marrom: '#6f4a36', chocolate: '#4a2c20', castanho: '#7a5034', telha: '#b8593a', lilas: '#a98bc4', malva: '#b08aa0', lavanda: '#c9b8e6',
    verde: '#3f8a55', 'verde teos': '#3aa38a', 'verde militar': '#556b3b', 'verde pistache': '#b7d3a0',
    amarelo: '#f2c744', amarela: '#f2c744', 'amarelo manteiga': '#f5e39a', 'amarelo bb': '#fbeaa0', 'amarelo bebe': '#fbeaa0',
    harmonia: '#e8c6be', sanremo: '#8cb3c9', odalisca: '#8b2d6c', jaipur: '#d6337c',
    cinza: '#a3a3a8', fucsia: '#d81b82', creme: '#f3e7cf', salmao: '#f29e84', amendoa: '#d9c1a3', perola: '#f1ece6', caqui: '#b3a27a', sandia: '#f0506e',
    'cinza-rosa': 'linear-gradient(135deg,#a3a3a8 50%,#f2a0b8 50%)', 'nude-azul': 'linear-gradient(135deg,#e0b99e 50%,#3b6fb6 50%)',
    'rosa-listras': 'repeating-linear-gradient(45deg,#f2a0b8 0 2px,#fff 2px 4px)',
  };
  const COR_ESTAMPA = 'conic-gradient(#f2a0b8,#c9b8e6,#9fd3e6,#f5e39a,#f2a0b8)';
  window.corFundo = function (nome) {
    const k = String(nome || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
    if (COR_HEX[k]) return COR_HEX[k];
    if (/^(estampa|listra)/.test(k)) return COR_ESTAMPA;
    return '';
  };
})();
