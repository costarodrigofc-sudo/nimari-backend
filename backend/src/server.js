require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const sharp = require('sharp');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');
const { pipeline } = require('stream');
const { S3Client, PutObjectCommand, GetObjectCommand } = require('@aws-sdk/client-s3');

// ==========================================
// CONFIGURAÇÃO
// ==========================================
const PORT = Number(process.env.PORT || 3000);
// Frontend fica em /public (index.html, admin.html, produto.html, app.js, admin.js, styles.css, favicon_io/)
const PUBLIC_ROOT = path.resolve(process.env.PUBLIC_DIR || path.join(__dirname, '..', '..', 'public'));

const DATABASE_URL = process.env.DATABASE_URL || '';
const ADMIN_PASSWORD = String(process.env.ADMIN_PASSWORD || '').trim();
const JWT_SECRET =
  String(process.env.JWT_SECRET || '').trim() ||
  (ADMIN_PASSWORD ? crypto.createHash('sha256').update(`nimari:${ADMIN_PASSWORD}`).digest('hex') : '');

if (!DATABASE_URL) {
  console.error('[erro] DATABASE_URL não definida.');
  process.exit(1);
}
if (!ADMIN_PASSWORD) {
  console.error('[erro] ADMIN_PASSWORD não definida.');
  process.exit(1);
}
if (!process.env.JWT_SECRET) {
  console.warn('[aviso] JWT_SECRET não definido; usando segredo derivado da senha. Defina JWT_SECRET no Railway.');
}

// ==========================================
// POSTGRESQL (RAILWAY)
// ==========================================
const isInternalUrl = /railway\.internal/.test(DATABASE_URL);
const useSsl = process.env.DATABASE_SSL
  ? process.env.DATABASE_SSL === 'true'
  : !isInternalUrl && /rlwy\.net|railway\.app/.test(DATABASE_URL);

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: 10,
});
pool.on('error', (err) => console.error('Erro inesperado no pool do Postgres:', err.message));

// ==========================================
// CLOUDFLARE R2
// ==========================================
const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID || '';
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || '';
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || '';
const R2_BUCKET_NAME = process.env.R2_BUCKET_NAME || '';
const R2_PUBLIC_URL = String(process.env.R2_PUBLIC_URL || '').replace(/\/$/, '');

const r2Client =
  R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY
    ? new S3Client({
        region: 'auto',
        endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
      })
    : null;

// ==========================================
// SCHEMA (cria a tabela e migra o formato antigo automaticamente)
// ==========================================
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS produtos (id SERIAL PRIMARY KEY);

-- Colunas do formato antigo -> formato novo
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('name','nome'), ('price','preco'), ('price_old','preco_antigo'),
      ('img','imagem'), ('cat','categoria'), ('sub','subcategoria')
  ) AS t(old_name, new_name)
  LOOP
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = current_schema() AND table_name = 'produtos' AND column_name = r.old_name)
       AND NOT EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_schema = current_schema() AND table_name = 'produtos' AND column_name = r.new_name)
    THEN
      EXECUTE format('ALTER TABLE produtos RENAME COLUMN %I TO %I', r.old_name, r.new_name);
    END IF;
  END LOOP;
END $$;

ALTER TABLE produtos
  ADD COLUMN IF NOT EXISTS sku TEXT,
  ADD COLUMN IF NOT EXISTS nome TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS descricao TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS categoria TEXT NOT NULL DEFAULT 'cosmeticos',
  ADD COLUMN IF NOT EXISTS subcategoria TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS marca TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS preco NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS preco_antigo NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS badge TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS imagem TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS imagens JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS ativo BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS wpp TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS mp_link TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS estoque INTEGER,
  ADD COLUMN IF NOT EXISTS variacoes JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Colunas legadas (ex.: uid) com NOT NULL sem default não podem travar novos INSERTs
DO $$
DECLARE c RECORD;
BEGIN
  FOR c IN
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'produtos'
      AND is_nullable = 'NO' AND column_default IS NULL AND column_name <> 'id'
  LOOP
    EXECUTE format('ALTER TABLE produtos ALTER COLUMN %I DROP NOT NULL', c.column_name);
  END LOOP;
END $$;

-- SKU = uid antigo (mantém links /produto/UID funcionando)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = 'produtos' AND column_name = 'uid') THEN
    EXECUTE $q$UPDATE produtos SET sku = uid::text
                WHERE (sku IS NULL OR sku = '') AND uid IS NOT NULL AND uid::text <> ''$q$;
  END IF;
END $$;

UPDATE produtos SET sku = 'NIM-' || id WHERE sku IS NULL OR sku = '';
UPDATE produtos p SET sku = p.sku || '-' || p.id
 WHERE p.id IN (SELECT id FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY sku ORDER BY id) AS rn FROM produtos) d WHERE d.rn > 1);
UPDATE produtos SET ativo = TRUE WHERE ativo IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS produtos_sku_uq ON produtos (sku);

CREATE TABLE IF NOT EXISTS pedidos_loja (
  id SERIAL PRIMARY KEY,
  cliente_nome TEXT NOT NULL,
  cliente_endereco TEXT NOT NULL,
  itens JSONB NOT NULL DEFAULT '[]'::jsonb,
  total NUMERIC(10,2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'novo',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pedidos_loja_status_idx ON pedidos_loja (status, id DESC);

CREATE TABLE IF NOT EXISTS clientes_loja (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL,
  whatsapp TEXT NOT NULL DEFAULT '',
  endereco TEXT NOT NULL DEFAULT '',
  cidade TEXT NOT NULL DEFAULT '',
  observacoes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS clientes_loja_whatsapp_uq ON clientes_loja (whatsapp) WHERE whatsapp <> '';

ALTER TABLE pedidos_loja
  ADD COLUMN IF NOT EXISTS cliente_id INTEGER,
  ADD COLUMN IF NOT EXISTS cliente_whatsapp TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS pedidos_loja_cliente_idx ON pedidos_loja (cliente_id);
`;

async function ensureSchema() {
  await pool.query(SCHEMA_SQL);
}

// Converte URLs antigas do R2 (R2_PUBLIC_URL/...) para /media/... (idempotente, roda a cada subida)
async function migrateMediaUrls() {
  if (!R2_PUBLIC_URL) return;
  const prefix = `${R2_PUBLIC_URL}/`;
  const cut = prefix.length + 1;
  try {
    const a = await pool.query(
      `UPDATE produtos SET imagem = '/media/' || substr(imagem, $2::int) WHERE imagem LIKE $1`,
      [`${prefix}%`, cut]
    );
    const b = await pool.query(
      `UPDATE produtos SET imagens = (
         SELECT COALESCE(jsonb_agg(CASE WHEN t.e LIKE $1 THEN '/media/' || substr(t.e, $2::int) ELSE t.e END ORDER BY t.n), '[]'::jsonb)
         FROM jsonb_array_elements_text(produtos.imagens) WITH ORDINALITY AS t(e, n)
       )
       WHERE imagens::text LIKE $3`,
      [`${prefix}%`, cut, `%${R2_PUBLIC_URL}%`]
    );
    if (a.rowCount || b.rowCount) console.log(`[mídia] URLs migradas para /media: imagem=${a.rowCount}, imagens=${b.rowCount}`);
  } catch (err) {
    console.error('[mídia] Falha ao migrar URLs de imagem:', err.message);
  }
}

// ==========================================
// MIDDLEWARES
// ==========================================
const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));

const corsOrigins = String(process.env.CORS_ORIGIN || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
app.use('/api', cors({ origin: corsOrigins.length ? corsOrigins : true }));
app.use(express.json({ limit: '2mb' }));

app.use(
  '/api/',
  rateLimit({ windowMs: 60 * 1000, limit: 180, standardHeaders: true, legacyHeaders: false })
);
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitas tentativas de login. Aguarde alguns minutos.' },
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif)$/i.test(file.mimetype)) return cb(null, true);
    cb(new ValidationError('Envie apenas imagens JPG, PNG, WEBP ou GIF.'));
  },
});

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ==========================================
// AUTENTICAÇÃO ADMIN
// ==========================================
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function signAdminToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', JWT_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(body).digest('base64url');
  if (!sig || !safeEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (data.exp && Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function getSession(req) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  return verifyAdminToken(token);
}

function requireAdmin(req, res, next) {
  const session = getSession(req);
  if (!session) return res.status(401).json({ error: 'Sessão administrativa inválida ou expirada.' });
  req.admin = session;
  next();
}

app.post('/api/auth/login', loginLimiter, (req, res) => {
  const pwd = String(req.body && req.body.password ? req.body.password : '').trim();
  if (!pwd || !safeEqual(pwd, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Senha incorreta.' });
  }
  const token = signAdminToken({ role: 'admin', iat: Date.now(), exp: Date.now() + 12 * 60 * 60 * 1000 });
  res.json({ ok: true, token });
});

// ==========================================
// VALIDAÇÃO / NORMALIZAÇÃO DE PRODUTO
// ==========================================
class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

const SUBCATEGORIAS = {
  cosmeticos: ['pele', 'cabelo', 'perf-fem', 'perf-masc', 'infantil-cosm', 'outros-cosm'],
  confeccao: ['intima-fem', 'moda-fem', 'intima-inf', 'sutia', 'calcinha', 'outros-conf'],
  kit: ['kit-presente'],
};
const BADGES = new Set(['none', 'novo', 'oferta', 'vendido', 'esgotado']);

const text = (v, max) => String(v ?? '').trim().slice(0, max);

function parsePrice(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? Number(val.toFixed(2)) : 0;
  if (val === null || val === undefined) return 0;
  const raw = String(val).trim();
  if (!raw) return 0;
  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(raw)) {
    const n = Number(raw.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
  }
  const cleaned = raw.replace(/,/g, '.').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : 0;
}

function normalizeCategory(cat) {
  const c = String(cat || 'cosmeticos').trim().toLowerCase();
  if (c.includes('confec') || c.includes('intima') || c.includes('moda')) return 'confeccao';
  if (c.includes('kit')) return 'kit';
  return 'cosmeticos';
}

function cleanUrl(v) {
  const u = text(v, 1000);
  if (!u) return '';
  if (/^(javascript|data|vbscript):/i.test(u)) throw new ValidationError('URL de imagem inválida.');
  return u;
}

const randomSku = () =>
  `NIM-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

// SKU determinístico: reimportar a mesma planilha ATUALIZA em vez de duplicar
const deterministicSku = (nome, categoria) =>
  'NIM-' +
  crypto.createHash('sha1').update(`${categoria}|${nome.toLowerCase()}`).digest('hex').slice(0, 10).toUpperCase();

// Lê só os campos que realmente vieram no corpo (aceita nomes novos e antigos)
function readFields(body) {
  const b = body && typeof body === 'object' ? body : {};
  const map = [
    ['sku', ['sku']],
    ['nome', ['nome', 'name']],
    ['descricao', ['descricao']],
    ['categoria', ['categoria']],
    ['subcategoria', ['subcategoria']],
    ['marca', ['marca']],
    ['preco', ['preco', 'price']],
    ['preco_antigo', ['preco_antigo', 'priceOld']],
    ['badge', ['badge']],
    ['imagem', ['imagem']],
    ['imagens', ['imagens']],
    ['ativo', ['ativo']],
    ['wpp', ['wpp']],
    ['mp_link', ['mp_link', 'mpLink']],
    ['estoque', ['estoque', 'quantidade']],
    ['variacoes', ['variacoes']],
  ];
  const out = {};
  for (const [field, keys] of map) {
    for (const k of keys) {
      if (b[k] !== undefined) {
        out[field] = b[k];
        break;
      }
    }
  }
  return out;
}

// ---- Variações (tamanho e cor) ----
const TAMANHOS = ['PP', 'P', 'M', 'G', 'GG', 'Único'];

function normalizeTamanho(v) {
  const raw = String(v ?? '').trim();
  if (!raw) return '';
  const low = raw.toLowerCase();
  if (['unico', 'único', 'u', 'tu', 'tamanho unico', 'tamanho único'].includes(low)) return 'Único';
  const up = raw.toUpperCase();
  if (TAMANHOS.includes(up)) return up;
  throw new ValidationError(`Tamanho inválido: ${raw.slice(0, 20)}. Use PP, P, M, G, GG ou Único.`);
}

function parseEstoque(v) {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).trim().replace(',', '.'));
  if (!Number.isInteger(n) || n < 0 || n > 1000000) {
    throw new ValidationError('Estoque deve ser um número inteiro maior ou igual a zero.');
  }
  return n;
}

function cleanVariacoes(v) {
  if (v === undefined || v === null || v === '') return [];
  if (!Array.isArray(v)) throw new ValidationError('Variações inválidas.');
  if (v.length > 60) throw new ValidationError('Máximo de 60 variações por produto.');
  const seen = new Set();
  const out = [];
  for (const raw of v) {
    const tamanho = normalizeTamanho(raw && raw.tamanho);
    const cor = text(raw && raw.cor, 40);
    if (!tamanho && !cor) throw new ValidationError('Cada variação precisa de tamanho ou cor.');
    const key = `${tamanho}|${cor.toLowerCase()}`;
    if (seen.has(key)) {
      throw new ValidationError(`Variação repetida: ${[tamanho, cor].filter(Boolean).join(', ')}.`);
    }
    seen.add(key);
    out.push({ tamanho, cor, estoque: parseEstoque(raw && raw.estoque) });
  }
  return out;
}

const sameStr = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const findVar = (vars, tamanho, cor) => vars.find((v) => sameStr(v.tamanho, tamanho) && sameStr(v.cor, cor));
const varLabel = (tamanho, cor) => [tamanho, cor].filter(Boolean).join(', ');

// Soma do estoque das variações (null se alguma não controla estoque)
function totalVariacoes(vars) {
  if (!vars.length) return null;
  if (vars.some((v) => v.estoque === null || v.estoque === undefined)) return null;
  return vars.reduce((acc, v) => acc + Number(v.estoque), 0);
}

// Valida um produto COMPLETO e devolve os valores prontos para o banco
function validateProduct(f, opts = {}) {
  const nome = text(f.nome, 200);
  if (!nome) throw new ValidationError('O nome do produto é obrigatório.');

  const categoria = normalizeCategory(f.categoria);
  const sub = text(f.subcategoria, 40);
  const subcategoria = SUBCATEGORIAS[categoria].includes(sub) ? sub : '';

  const preco = parsePrice(f.preco);
  if (preco < 0 || preco > 999999.99) throw new ValidationError('Preço fora do intervalo permitido.');

  const hasOld = f.preco_antigo !== undefined && f.preco_antigo !== null && String(f.preco_antigo).trim() !== '';
  const old = hasOld ? parsePrice(f.preco_antigo) : 0;
  const preco_antigo = old > preco ? old : null;

  const badgeRaw = text(f.badge || 'none', 20).toLowerCase();
  const badge = BADGES.has(badgeRaw) ? badgeRaw : 'none';

  const lista = (Array.isArray(f.imagens) ? f.imagens : []).map(cleanUrl).filter(Boolean);
  const imagem = cleanUrl(f.imagem) || lista[0] || '';
  const imagens = [...new Set(imagem ? [imagem, ...lista] : lista)].slice(0, 10);

  const mp_link = text(f.mp_link, 500);
  if (mp_link && !/^https:\/\//i.test(mp_link)) throw new ValidationError('O link do Mercado Pago deve começar com https://');

  const ativoRaw = f.ativo;
  const ativo = !(ativoRaw === false || ativoRaw === 0 || String(ativoRaw).toLowerCase() === 'false');

  // estoque: vazio = não controlar; 0 = esgotado; N = quantidade disponível
  let estoque = null;
  if (f.estoque !== undefined && f.estoque !== null && String(f.estoque).trim() !== '') {
    const n = Number(String(f.estoque).trim().replace(',', '.'));
    if (!Number.isInteger(n) || n < 0 || n > 1000000) {
      throw new ValidationError('Estoque deve ser um número inteiro maior ou igual a zero.');
    }
    estoque = n;
  }

  // com variações, o estoque do produto é a soma das variações
  const variacoes = cleanVariacoes(f.variacoes);
  if (variacoes.length) estoque = totalVariacoes(variacoes);

  const sku =
    text(f.sku, 64).toUpperCase() ||
    (typeof opts.skuFallback === 'function' ? opts.skuFallback(nome, categoria) : randomSku());

  return {
    sku,
    nome,
    descricao: text(f.descricao, 2000),
    categoria,
    subcategoria,
    marca: text(f.marca, 100),
    preco,
    preco_antigo,
    badge,
    imagem,
    imagens,
    ativo,
    wpp: String(f.wpp ?? '').replace(/\D+/g, '').slice(0, 15),
    mp_link,
    estoque,
    variacoes,
  };
}

function rowToFields(row) {
  return {
    sku: row.sku,
    nome: row.nome,
    descricao: row.descricao || '',
    categoria: row.categoria,
    subcategoria: row.subcategoria || '',
    marca: row.marca || '',
    preco: row.preco,
    preco_antigo: row.preco_antigo,
    badge: row.badge || 'none',
    imagem: row.imagem || '',
    imagens: Array.isArray(row.imagens) ? row.imagens : [],
    ativo: row.ativo !== false,
    wpp: row.wpp || '',
    mp_link: row.mp_link || '',
    estoque: row.estoque,
    variacoes: Array.isArray(row.variacoes) ? row.variacoes : [],
  };
}

// Edição parcial: só altera o que veio no corpo; o resto é preservado
function mergeForUpdate(row, patch) {
  const current = rowToFields(row);
  const merged = { ...current, ...patch };
  if (patch.imagem !== undefined && patch.imagens === undefined) {
    const keep = current.imagens.filter((u) => u !== row.imagem);
    const novo = text(patch.imagem, 1000);
    merged.imagens = novo ? [novo, ...keep.filter((u) => u !== novo)] : keep;
  }
  if (!text(patch.sku, 64)) merged.sku = row.sku; // nunca troca o SKU sem pedido explícito
  return merged;
}

// Mantém compatibilidade com produto.html / app.js (nomes antigos e novos)
function serialize(row) {
  const preco = Number(row.preco) || 0;
  const antigo = row.preco_antigo == null ? null : Number(row.preco_antigo);
  return {
    ...row,
    preco,
    preco_antigo: antigo,
    imagens: Array.isArray(row.imagens) ? row.imagens : [],
    uid: row.sku,
    name: row.nome,
    price: preco,
    price_old: antigo,
    img: row.imagem,
    cat: row.categoria,
    sub: row.subcategoria,
    mpLink: row.mp_link || '',
    esgotado: row.badge === 'esgotado' || (row.estoque !== null && row.estoque !== undefined && Number(row.estoque) <= 0),
  };
}

const INSERT_SQL = `
  INSERT INTO produtos
    (sku, nome, descricao, categoria, subcategoria, marca, preco, preco_antigo, badge, imagem, imagens, ativo, wpp, mp_link, estoque, variacoes)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16::jsonb)`;

const insertValues = (p) => [
  p.sku, p.nome, p.descricao, p.categoria, p.subcategoria, p.marca, p.preco, p.preco_antigo,
  p.badge, p.imagem, JSON.stringify(p.imagens), p.ativo, p.wpp, p.mp_link, p.estoque, JSON.stringify(p.variacoes),
];

// ==========================================
// ROTAS DE PRODUTOS
// ==========================================
app.get('/api/health', (_req, res) => res.json({ ok: true }));

app.get(
  '/api/produtos',
  wrap(async (req, res) => {
    const all = req.query.all === '1';
    if (all && !getSession(req)) {
      return res.status(401).json({ error: 'Sessão administrativa inválida ou expirada.' });
    }
    const sql = all
      ? 'SELECT * FROM produtos ORDER BY id DESC'
      : 'SELECT * FROM produtos WHERE ativo = TRUE ORDER BY id DESC';
    const { rows } = await pool.query(sql);
    res.json(rows.map(serialize));
  })
);

app.post(
  '/api/produtos',
  requireAdmin,
  wrap(async (req, res) => {
    const p = validateProduct(readFields(req.body));
    const { rows } = await pool.query(`${INSERT_SQL} RETURNING *`, insertValues(p));
    res.status(201).json(serialize(rows[0]));
  })
);

// Importação em lote (upsert por SKU; sem SKU, usa nome+categoria)
app.post(
  '/api/produtos/batch',
  requireAdmin,
  wrap(async (req, res) => {
    const list = req.body && Array.isArray(req.body.produtos) ? req.body.produtos : [];
    if (list.length === 0) {
      return res.status(400).json({ error: 'Envie uma lista em "produtos" para importar em lote.' });
    }
    if (list.length > 500) {
      return res.status(400).json({ error: 'Máximo de 500 produtos por importação.' });
    }

    const prepared = [];
    const errors = [];
    list.forEach((item, i) => {
      try {
        const campos = readFields(item);
        const p = validateProduct(campos, { skuFallback: deterministicSku });
        p.skuInformado = Boolean(text(campos.sku, 64));
        // só altera ativo/inativo de produto existente se a planilha trouxe a coluna preenchida
        p.ativoInformado = Boolean(item) && item.ativo !== undefined && item.ativo !== null && item.ativo !== '';
        prepared.push(p);
      } catch (e) {
        errors.push(`Linha ${i + 2}: ${e.message}`);
      }
    });
    if (errors.length) {
      return res.status(400).json({
        error: 'Há linhas inválidas na planilha. Nada foi importado.',
        detail: errors.slice(0, 10).join(' | '),
        errors,
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = [];
      let criados = 0;
      for (const p of prepared) {
        // sem código na planilha: reaproveita o produto existente de mesmo nome e categoria (evita duplicar)
        if (!p.skuInformado) {
          const ex = await client.query(
            'SELECT sku FROM produtos WHERE lower(nome) = lower($1) AND categoria = $2 ORDER BY id LIMIT 1',
            [p.nome, p.categoria]
          );
          if (ex.rowCount) p.sku = ex.rows[0].sku;
        }
        const r = await client.query(
          `${INSERT_SQL}
           ON CONFLICT (sku) DO UPDATE SET
             nome = EXCLUDED.nome,
             descricao = CASE WHEN EXCLUDED.descricao <> '' THEN EXCLUDED.descricao ELSE produtos.descricao END,
             categoria = EXCLUDED.categoria,
             subcategoria = CASE WHEN EXCLUDED.subcategoria <> '' THEN EXCLUDED.subcategoria ELSE produtos.subcategoria END,
             marca = CASE WHEN EXCLUDED.marca <> '' THEN EXCLUDED.marca ELSE produtos.marca END,
             preco = EXCLUDED.preco,
             preco_antigo = COALESCE(EXCLUDED.preco_antigo, produtos.preco_antigo),
             badge = CASE WHEN EXCLUDED.badge <> 'none' THEN EXCLUDED.badge ELSE produtos.badge END,
             imagem = CASE WHEN EXCLUDED.imagem <> '' THEN EXCLUDED.imagem ELSE produtos.imagem END,
             imagens = CASE WHEN jsonb_array_length(EXCLUDED.imagens) > 0 THEN EXCLUDED.imagens ELSE produtos.imagens END,
             variacoes = CASE WHEN jsonb_array_length(EXCLUDED.variacoes) > 0 THEN EXCLUDED.variacoes ELSE produtos.variacoes END,
             estoque = CASE
               WHEN jsonb_array_length(EXCLUDED.variacoes) > 0 THEN EXCLUDED.estoque
               WHEN jsonb_array_length(produtos.variacoes) > 0 THEN produtos.estoque
               ELSE COALESCE(EXCLUDED.estoque, produtos.estoque) END,
             ativo = CASE WHEN $17::boolean THEN EXCLUDED.ativo ELSE produtos.ativo END,
             updated_at = NOW()
           RETURNING *, (xmax = 0) AS inserted`,
          [...insertValues(p), p.ativoInformado]
        );
        const { inserted, ...row } = r.rows[0];
        if (inserted) criados += 1;
        out.push(serialize(row));
      }
      await client.query('COMMIT');
      res.status(201).json({
        ok: true,
        count: out.length,
        criados,
        atualizados: out.length - criados,
        produtos: out,
      });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

const updateProduct = wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });

  const patch = readFields(req.body);
  if (Object.keys(patch).length === 0) {
    return res.status(400).json({ error: 'Nenhum campo para atualizar.' });
  }

  const cur = await pool.query('SELECT * FROM produtos WHERE id = $1', [id]);
  if (cur.rowCount === 0) return res.status(404).json({ error: 'Produto não encontrado.' });

  const p = validateProduct(mergeForUpdate(cur.rows[0], patch));
  const { rows } = await pool.query(
    `UPDATE produtos SET
       sku = $1, nome = $2, descricao = $3, categoria = $4, subcategoria = $5, marca = $6,
       preco = $7, preco_antigo = $8, badge = $9, imagem = $10, imagens = $11::jsonb,
       ativo = $12, wpp = $13, mp_link = $14, estoque = $15, variacoes = $16::jsonb, updated_at = NOW()
     WHERE id = $17
     RETURNING *`,
    [...insertValues(p), id]
  );
  res.json(serialize(rows[0]));
});

app.put('/api/produtos/:id', requireAdmin, updateProduct);
app.patch('/api/produtos/:id', requireAdmin, updateProduct);

app.delete(
  '/api/produtos/:id',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const r = await pool.query('DELETE FROM produtos WHERE id = $1 RETURNING id', [id]);
    if (r.rowCount === 0) return res.status(404).json({ error: 'Produto não encontrado.' });
    res.json({ ok: true, deletedId: id });
  })
);

// ==========================================
// PEDIDOS (cliente cria; admin acompanha)
// ==========================================
const STATUS_PEDIDO = ['novo', 'separado', 'entregue', 'cancelado'];

const pedidoLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitos pedidos em pouco tempo. Aguarde alguns minutos.' },
});

const serializePedido = (r) => ({
  id: r.id,
  numero: String(r.id).padStart(4, '0'),
  cliente_nome: r.cliente_nome,
  cliente_endereco: r.cliente_endereco,
  cliente_id: r.cliente_id || null,
  cliente_whatsapp: r.cliente_whatsapp || '',
  itens: Array.isArray(r.itens) ? r.itens : [],
  total: Number(r.total),
  status: r.status,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

const lerProdutoLock = (r) => ({
  ...r,
  estoque: r.estoque === null || r.estoque === undefined ? null : Number(r.estoque),
  variacoes: Array.isArray(r.variacoes) ? r.variacoes.map((v) => ({ ...v })) : [],
});

// Cria o pedido: preço e estoque vêm SEMPRE do banco (nunca do navegador) e o estoque baixa na hora
app.post(
  '/api/pedidos',
  pedidoLimiter,
  wrap(async (req, res) => {
    const b = req.body || {};
    const nome = text(b.nome, 80);
    const endereco = text(b.endereco, 200);
    if (nome.length < 2) throw new ValidationError('Informe seu nome.');
    if (endereco.length < 5) throw new ValidationError('Informe seu endereço completo.');
    const whatsapp = normalizeWhatsapp(b.whatsapp, true);

    const brutos = Array.isArray(b.itens) ? b.itens : [];
    if (!brutos.length) throw new ValidationError('O carrinho está vazio.');
    if (brutos.length > 30) throw new ValidationError('Itens demais no pedido.');

    // junta linhas repetidas do mesmo produto + tamanho + cor
    const pedidos = new Map();
    for (const it of brutos) {
      const id = Number(it && it.id);
      const qty = Number(it && it.qty);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty < 1 || qty > 99) {
        throw new ValidationError('Item inválido no carrinho.');
      }
      const tamanho = text(it.tamanho, 10);
      const cor = text(it.cor, 40);
      const chave = `${id}|${tamanho.toLowerCase()}|${cor.toLowerCase()}`;
      const atual = pedidos.get(chave);
      if (atual) atual.qty += qty;
      else pedidos.set(chave, { id, qty, tamanho, cor });
    }
    const lista = [...pedidos.values()].sort((a, c) => a.id - c.id); // ordem fixa evita travas entre pedidos simultâneos
    const ids = [...new Set(lista.map((i) => i.id))];

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        'SELECT id, sku, nome, preco, estoque, ativo, badge, variacoes FROM produtos WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
        [ids]
      );
      const prods = new Map(rows.map((r) => [r.id, lerProdutoLock(r)]));

      const problemas = [];
      const itens = [];
      const alterados = new Set();
      let total = 0;

      for (const it of lista) {
        const p = prods.get(it.id);
        const base = { id: it.id, nome: p ? p.nome : 'Produto', tamanho: it.tamanho, cor: it.cor };
        if (!p || !p.ativo) {
          problemas.push({ ...base, motivo: 'indisponivel', disponivel: 0 });
          continue;
        }

        let v = null;
        let disp;
        if (p.variacoes.length) {
          v = findVar(p.variacoes, it.tamanho, it.cor);
          if (!v) {
            problemas.push({ ...base, motivo: 'indisponivel', disponivel: 0 });
            continue;
          }
          disp = v.estoque === null || v.estoque === undefined ? null : Number(v.estoque);
        } else {
          disp = p.estoque;
        }

        if (p.badge === 'esgotado' || (disp !== null && disp <= 0)) {
          problemas.push({ ...base, motivo: 'esgotado', disponivel: 0 });
          continue;
        }
        if (disp !== null && it.qty > disp) {
          problemas.push({ ...base, motivo: 'insuficiente', disponivel: disp });
          continue;
        }

        const preco = Number(p.preco);
        const subtotal = Number((preco * it.qty).toFixed(2));
        const tam = v ? v.tamanho || '' : '';
        const cor = v ? v.cor || '' : '';
        itens.push({
          produto_id: it.id, sku: p.sku, nome: p.nome, tamanho: tam, cor, variacao: varLabel(tam, cor),
          preco, qty: it.qty, subtotal,
        });
        total += subtotal;

        if (disp !== null) {
          if (v) v.estoque = disp - it.qty;
          else p.estoque = disp - it.qty;
          alterados.add(it.id);
        }
      }

      if (problemas.length) {
        await client.query('ROLLBACK');
        const detail = problemas
          .map((p) => {
            const lab = varLabel(p.tamanho, p.cor);
            const nomeP = lab ? `${p.nome} (${lab})` : p.nome;
            if (p.motivo === 'insuficiente') return `${nomeP}: restam apenas ${p.disponivel}`;
            return `${nomeP}: ${p.motivo === 'esgotado' ? 'esgotado' : 'indisponível'}`;
          })
          .join(' | ');
        return res.status(409).json({ error: 'Alguns itens mudaram de disponibilidade.', detail, problemas });
      }

      for (const id of alterados) {
        const p = prods.get(id);
        const novoEstoque = p.variacoes.length ? totalVariacoes(p.variacoes) : p.estoque;
        await client.query(
          'UPDATE produtos SET estoque = $1, variacoes = $2::jsonb, updated_at = NOW() WHERE id = $3',
          [novoEstoque, JSON.stringify(p.variacoes), id]
        );
      }

      // cria a cliente (ou reaproveita pelo WhatsApp) na mesma transação do pedido
      const cli = await client.query(
        `INSERT INTO clientes_loja (nome, whatsapp, endereco) VALUES ($1, $2, $3)
         ON CONFLICT (whatsapp) WHERE whatsapp <> '' DO UPDATE SET
           endereco = CASE WHEN clientes_loja.endereco = '' THEN EXCLUDED.endereco ELSE clientes_loja.endereco END,
           updated_at = NOW()
         RETURNING id`,
        [nome, whatsapp, endereco]
      );
      const ins = await client.query(
        `INSERT INTO pedidos_loja (cliente_nome, cliente_endereco, itens, total, cliente_id, cliente_whatsapp)
         VALUES ($1, $2, $3::jsonb, $4, $5, $6) RETURNING *`,
        [nome, endereco, JSON.stringify(itens), Number(total.toFixed(2)), cli.rows[0].id, whatsapp]
      );
      await client.query('COMMIT');
      res.status(201).json(serializePedido(ins.rows[0]));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

app.get(
  '/api/pedidos',
  requireAdmin,
  wrap(async (_req, res) => {
    const { rows } = await pool.query('SELECT * FROM pedidos_loja ORDER BY id DESC LIMIT 300');
    res.json(rows.map(serializePedido));
  })
);

// Muda o status. Cancelar devolve o estoque (por variação, quando houver); cancelado não reabre.
app.patch(
  '/api/pedidos/:id',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const status = text(req.body && req.body.status, 20).toLowerCase();
    if (!STATUS_PEDIDO.includes(status)) throw new ValidationError('Status inválido.');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query('SELECT * FROM pedidos_loja WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Pedido não encontrado.' });
      }
      const ped = cur.rows[0];
      if (ped.status === status) {
        await client.query('ROLLBACK');
        return res.json(serializePedido(ped));
      }
      if (ped.status === 'cancelado') {
        throw new ValidationError('Pedido cancelado não pode ser reaberto. Peça à cliente para fazer um novo pedido.');
      }

      if (status === 'cancelado') {
        const itens = Array.isArray(ped.itens) ? ped.itens : [];
        const ids = [...new Set(itens.map((i) => Number(i.produto_id)).filter((n) => Number.isInteger(n) && n > 0))].sort((a, c) => a - c);
        if (ids.length) {
          const { rows } = await client.query(
            'SELECT id, estoque, variacoes FROM produtos WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
            [ids]
          );
          const prods = new Map(rows.map((r) => [r.id, lerProdutoLock(r)]));
          const alterados = new Set();
          for (const it of itens) {
            const pid = Number(it.produto_id);
            const p = prods.get(pid);
            const qty = Number(it.qty) || 0;
            if (!p || qty <= 0) continue;
            if (it.tamanho || it.cor) {
              const v = findVar(p.variacoes, it.tamanho, it.cor);
              if (v && v.estoque !== null && v.estoque !== undefined) {
                v.estoque = Number(v.estoque) + qty;
                alterados.add(pid);
              }
            } else if (p.estoque !== null && !p.variacoes.length) {
              p.estoque += qty;
              alterados.add(pid);
            }
          }
          for (const pid of alterados) {
            const p = prods.get(pid);
            const novo = p.variacoes.length ? totalVariacoes(p.variacoes) : p.estoque;
            await client.query(
              'UPDATE produtos SET estoque = $1, variacoes = $2::jsonb, updated_at = NOW() WHERE id = $3',
              [novo, JSON.stringify(p.variacoes), pid]
            );
          }
        }
      }

      const up = await client.query('UPDATE pedidos_loja SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *', [status, id]);
      await client.query('COMMIT');
      res.json(serializePedido(up.rows[0]));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// ==========================================
// CLIENTES (criadas pelos pedidos do site ou cadastradas pelo admin)
// ==========================================
function normalizeWhatsapp(v, obrigatorio) {
  let d = String(v ?? '').replace(/\D+/g, '');
  if (!d) {
    if (obrigatorio) throw new ValidationError('Informe seu WhatsApp com DDD.');
    return '';
  }
  if (d.length === 10 || d.length === 11) d = `55${d}`;
  if (d.length < 12 || d.length > 15) {
    throw new ValidationError('WhatsApp inválido. Use o DDD e o número (ex.: 98 98563-1126).');
  }
  return d;
}

const serializeCliente = (r) => ({
  id: r.id,
  nome: r.nome,
  whatsapp: r.whatsapp,
  endereco: r.endereco,
  cidade: r.cidade,
  observacoes: r.observacoes,
  created_at: r.created_at,
  updated_at: r.updated_at,
  pedidos: Number(r.pedidos || 0),
  total_gasto: Number(r.total_gasto || 0),
  ultimo_pedido: r.ultimo_pedido || null,
});

const CLIENTE_SELECT = `
  SELECT c.*, COALESCE(s.qtd, 0)::int AS pedidos, COALESCE(s.total, 0) AS total_gasto, s.ultimo AS ultimo_pedido
  FROM clientes_loja c
  LEFT JOIN (
    SELECT cliente_id,
           COUNT(*) FILTER (WHERE status <> 'cancelado') AS qtd,
           SUM(total) FILTER (WHERE status <> 'cancelado') AS total,
           MAX(created_at) AS ultimo
    FROM pedidos_loja WHERE cliente_id IS NOT NULL GROUP BY cliente_id
  ) s ON s.cliente_id = c.id`;

function validateCliente(b) {
  const nome = text(b.nome, 80);
  if (nome.length < 2) throw new ValidationError('Informe o nome da cliente.');
  return {
    nome,
    whatsapp: normalizeWhatsapp(b.whatsapp, false),
    endereco: text(b.endereco, 200),
    cidade: text(b.cidade, 80),
    observacoes: text(b.observacoes, 500),
  };
}

const idParam = (req) => {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
};

app.get(
  '/api/clientes',
  requireAdmin,
  wrap(async (_req, res) => {
    const { rows } = await pool.query(`${CLIENTE_SELECT} ORDER BY lower(c.nome) ASC LIMIT 1000`);
    res.json(rows.map(serializeCliente));
  })
);

app.get(
  '/api/clientes/:id',
  requireAdmin,
  wrap(async (req, res) => {
    const id = idParam(req);
    if (!id) return res.status(400).json({ error: 'ID inválido.' });
    const { rows } = await pool.query(`${CLIENTE_SELECT} WHERE c.id = $1`, [id]);
    if (!rows.length) return res.status(404).json({ error: 'Cliente não encontrada.' });
    const ped = await pool.query('SELECT * FROM pedidos_loja WHERE cliente_id = $1 ORDER BY id DESC LIMIT 100', [id]);
    res.json({ ...serializeCliente(rows[0]), historico: ped.rows.map(serializePedido) });
  })
);

app.post(
  '/api/clientes',
  requireAdmin,
  wrap(async (req, res) => {
    const c = validateCliente(req.body || {});
    try {
      const { rows } = await pool.query(
        'INSERT INTO clientes_loja (nome, whatsapp, endereco, cidade, observacoes) VALUES ($1, $2, $3, $4, $5) RETURNING *',
        [c.nome, c.whatsapp, c.endereco, c.cidade, c.observacoes]
      );
      res.status(201).json(serializeCliente(rows[0]));
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Já existe uma cliente com esse WhatsApp.' });
      throw err;
    }
  })
);

app.put(
  '/api/clientes/:id',
  requireAdmin,
  wrap(async (req, res) => {
    const id = idParam(req);
    if (!id) return res.status(400).json({ error: 'ID inválido.' });
    const c = validateCliente(req.body || {});
    try {
      const { rows } = await pool.query(
        `UPDATE clientes_loja SET nome = $1, whatsapp = $2, endereco = $3, cidade = $4, observacoes = $5, updated_at = NOW()
         WHERE id = $6 RETURNING *`,
        [c.nome, c.whatsapp, c.endereco, c.cidade, c.observacoes, id]
      );
      if (!rows.length) return res.status(404).json({ error: 'Cliente não encontrada.' });
      res.json(serializeCliente(rows[0]));
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Já existe outra cliente com esse WhatsApp.' });
      throw err;
    }
  })
);

app.delete(
  '/api/clientes/:id',
  requireAdmin,
  wrap(async (req, res) => {
    const id = idParam(req);
    if (!id) return res.status(400).json({ error: 'ID inválido.' });
    const tem = await pool.query('SELECT 1 FROM pedidos_loja WHERE cliente_id = $1 LIMIT 1', [id]);
    if (tem.rowCount) {
      return res.status(409).json({ error: 'Esta cliente tem pedidos e não pode ser excluída. Edite os dados dela se precisar.' });
    }
    const r = await pool.query('DELETE FROM clientes_loja WHERE id = $1 RETURNING id', [id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Cliente não encontrada.' });
    res.json({ ok: true, deletedId: id });
  })
);

// ==========================================
// UPLOAD DE IMAGEM -> WEBP NO CLOUDFLARE R2
// ==========================================
const PASTAS = new Set(['produtos', 'sobre', 'marcas']);

app.post(
  '/api/upload',
  requireAdmin,
  upload.single('file'),
  wrap(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
    if (!r2Client || !R2_BUCKET_NAME) {
      return res.status(503).json({ error: 'Cloudflare R2 não configurado nas variáveis de ambiente.' });
    }

    const pastaReq = String(req.body && req.body.pasta ? req.body.pasta : 'produtos').toLowerCase();
    const pasta = PASTAS.has(pastaReq) ? pastaReq : 'produtos';
    const key = `${pasta}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}.webp`;

    let webpBuffer;
    try {
      webpBuffer = await sharp(req.file.buffer)
        .rotate()
        .resize({ width: 1200, withoutEnlargement: true })
        .webp({ quality: 84 })
        .toBuffer();
    } catch {
      return res.status(400).json({ error: 'Arquivo de imagem inválido ou corrompido.' });
    }

    await r2Client.send(
      new PutObjectCommand({
        Bucket: R2_BUCKET_NAME,
        Key: key,
        Body: webpBuffer,
        ContentType: 'image/webp',
        CacheControl: 'public, max-age=31536000, immutable',
      })
    );

    // A imagem é servida pelo próprio site (rota /media), sem depender de domínio do R2
    res.json({ ok: true, key, url: `/media/${key}` });
  })
);

// ==========================================
// MÍDIA: serve as imagens do R2 pelo próprio domínio (/media/pasta/arquivo.webp)
// ==========================================
app.get(
  '/media/:pasta/:file',
  wrap(async (req, res) => {
    const { pasta, file } = req.params;
    if (!PASTAS.has(pasta) || !/^[A-Za-z0-9._-]+\.webp$/.test(file)) return res.status(404).end();
    if (!r2Client || !R2_BUCKET_NAME) return res.status(503).end();

    let obj;
    try {
      obj = await r2Client.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: `${pasta}/${file}` }));
    } catch (err) {
      if (err.name === 'NoSuchKey' || (err.$metadata && err.$metadata.httpStatusCode === 404)) {
        return res.status(404).end();
      }
      console.error('Erro ao ler imagem do R2:', err.name, err.message);
      return res.status(502).end();
    }

    res.set({
      'Content-Type': 'image/webp',
      'Cache-Control': 'public, max-age=31536000, immutable',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    if (obj.ContentLength) res.set('Content-Length', String(obj.ContentLength));
    pipeline(obj.Body, res, (err) => {
      if (err && !res.headersSent) res.status(502).end();
    });
  })
);

// ==========================================
// CONFIG & DEPOIMENTOS (fallback)
// ==========================================
app.get('/api/config', (_req, res) => {
  res.json({
    wppNumber: process.env.WPP_NUMBER || '5598985631126',
    aboutImage: '',
    hiddenCategories: [],
    brands: [],
  });
});

app.get('/api/depoimentos', (_req, res) => res.json([]));

app.use('/api', (_req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

// ==========================================
// ARQUIVOS ESTÁTICOS E PÁGINAS
// ==========================================
app.use(
  express.static(PUBLIC_ROOT, {
    dotfiles: 'ignore',
    maxAge: '5m',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);

app.get('/admin', (_req, res) => res.sendFile(path.join(PUBLIC_ROOT, 'admin.html')));
app.get('/produto/:uid', (_req, res) => res.sendFile(path.join(PUBLIC_ROOT, 'produto.html')));

// Fallback: só devolve a home para URLs sem extensão; arquivos inexistentes dão 404 de verdade
app.use((req, res) => {
  if (req.method === 'GET' && !path.extname(req.path)) {
    return res.sendFile(path.join(PUBLIC_ROOT, 'index.html'));
  }
  res.status(404).send('Não encontrado.');
});

// ==========================================
// TRATAMENTO DE ERROS
// ==========================================
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'Imagem maior que 8 MB.' : 'Falha no envio do arquivo.';
    return res.status(400).json({ error: msg });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'JSON inválido.' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Requisição grande demais.' });
  }
  if (err instanceof ValidationError) {
    return res.status(400).json({ error: err.message, detail: err.message });
  }
  console.error('Erro não tratado:', err);
  res.status(500).json({ error: 'Erro interno do servidor.' });
});

// ==========================================
// START
// ==========================================
ensureSchema()
  .then(migrateMediaUrls)
  .then(() => {
    app.listen(PORT, () => console.log(`NIMARI server rodando na porta ${PORT} (frontend: ${PUBLIC_ROOT})`));
  })
  .catch((err) => {
    console.error('Falha ao preparar o banco de dados:', err);
    process.exit(1);
  });
