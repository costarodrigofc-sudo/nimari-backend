require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const sharp = require('sharp');
const crypto = require('crypto');
const path = require('path');
const fsp = require('fs/promises');
const { Pool, types } = require('pg');
const PDFDocument = require('pdfkit');

// DATE do Postgres volta como texto 'AAAA-MM-DD' (sem fuso)
types.setTypeParser(1082, (v) => v);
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
  ADD COLUMN IF NOT EXISTS gtin TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS nome TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS descricao TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS categoria TEXT NOT NULL DEFAULT 'cosmeticos',
  ADD COLUMN IF NOT EXISTS subcategoria TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS marca TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS preco NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS preco_antigo NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS custo NUMERIC(10,2),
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
CREATE UNIQUE INDEX IF NOT EXISTS produtos_gtin_uq ON produtos (gtin) WHERE gtin <> '';
CREATE SEQUENCE IF NOT EXISTS gtin_interno_seq START 1;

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

-- Vendas: o pedido do site é uma venda com origem 'site'
ALTER TABLE pedidos_loja
  ADD COLUMN IF NOT EXISTS origem TEXT NOT NULL DEFAULT 'site',
  ADD COLUMN IF NOT EXISTS data_venda DATE,
  ADD COLUMN IF NOT EXISTS subtotal NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS desconto NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS taxa_entrega NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS vencimento DATE,
  ADD COLUMN IF NOT EXISTS observacoes TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS cobrado_em TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trocas JSONB NOT NULL DEFAULT '[]'::jsonb;
UPDATE pedidos_loja SET data_venda = (created_at AT TIME ZONE 'America/Fortaleza')::date WHERE data_venda IS NULL;
UPDATE pedidos_loja SET subtotal = total WHERE subtotal IS NULL;
ALTER TABLE pedidos_loja ALTER COLUMN data_venda SET DEFAULT ((NOW() AT TIME ZONE 'America/Fortaleza')::date);
ALTER TABLE pedidos_loja ALTER COLUMN data_venda SET NOT NULL;
CREATE INDEX IF NOT EXISTS pedidos_loja_data_idx ON pedidos_loja (data_venda DESC);

CREATE TABLE IF NOT EXISTS pagamentos_loja (
  id SERIAL PRIMARY KEY,
  venda_id INTEGER NOT NULL,
  data DATE NOT NULL DEFAULT ((NOW() AT TIME ZONE 'America/Fortaleza')::date),
  meio TEXT NOT NULL,
  valor NUMERIC(10,2) NOT NULL CHECK (valor > 0),
  observacao TEXT NOT NULL DEFAULT '',
  estornado BOOLEAN NOT NULL DEFAULT FALSE,
  estornado_em TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pagamentos_loja_venda_idx ON pagamentos_loja (venda_id);

CREATE TABLE IF NOT EXISTS config_loja (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  dados JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO config_loja (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS promocao_loja (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  dados JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO promocao_loja (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
`;

async function ensureSchema() {
  await pool.query(SCHEMA_SQL);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS subcategorias_loja (
      id SERIAL PRIMARY KEY,
      categoria TEXT NOT NULL,
      codigo TEXT NOT NULL UNIQUE,
      nome TEXT NOT NULL,
      ordem INTEGER NOT NULL DEFAULT 0
    )`);
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM subcategorias_loja');
  if (!rows[0].n) {
    for (let i = 0; i < SUBCAT_PADRAO.length; i++) {
      const [cat, cod, nome] = SUBCAT_PADRAO[i];
      await pool.query('INSERT INTO subcategorias_loja (categoria, codigo, nome, ordem) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [cat, cod, nome, i]);
    }
  }
  await carregarSubcats();
}

// ==========================================
// SUBCATEGORIAS (editáveis no admin; as 3 categorias são fixas)
// ==========================================
const CATEGORIAS_FIXAS = ['cosmeticos', 'confeccao', 'kit'];
const SUBCAT_PADRAO = [
  ['cosmeticos', 'pele', 'Cuidados com a Pele'], ['cosmeticos', 'cabelo', 'Cuidados com o Cabelo'],
  ['cosmeticos', 'perf-fem', 'Perfumaria Feminina'], ['cosmeticos', 'perf-masc', 'Perfumaria Masculina'],
  ['cosmeticos', 'infantil-cosm', 'Infantil'], ['cosmeticos', 'outros-cosm', 'Outros'],
  ['confeccao', 'intima-fem', 'Moda Íntima Feminina'], ['confeccao', 'moda-fem', 'Moda Feminina'],
  ['confeccao', 'intima-inf', 'Moda Íntima Infantil'], ['confeccao', 'sutia', 'Sutiã'],
  ['confeccao', 'calcinha', 'Calcinha'], ['confeccao', 'outros-conf', 'Outros'],
  ['kit', 'kit-presente', 'Kit Presente'],
];
let SUBCATS = [];
async function carregarSubcats() {
  const { rows } = await pool.query('SELECT id, categoria, codigo, nome, ordem FROM subcategorias_loja ORDER BY ordem, id');
  SUBCATS = rows;
}
const semAcento = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
// aceita o código ("sutia") ou o nome ("Sutiã") — útil na importação por planilha
function resolverSub(categoria, sub) {
  if (!sub) return '';
  const n = semAcento(sub);
  const it = SUBCATS.find((x) => x.categoria === categoria && (x.codigo === sub || semAcento(x.nome) === n));
  return it ? it.codigo : '';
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

// Dígito verificador GS1 (EAN-8, UPC-A, EAN-13, GTIN-14)
function gtinValido(c) {
  const d = String(c).split('').map(Number);
  const chk = d.pop();
  let soma = 0;
  d.reverse().forEach((n, i) => { soma += n * (i % 2 === 0 ? 3 : 1); });
  return (10 - (soma % 10)) % 10 === chk;
}

// Lê só os campos que realmente vieram no corpo (aceita nomes novos e antigos)
function readFields(body) {
  const b = body && typeof body === 'object' ? body : {};
  const map = [
    ['sku', ['sku']],
    ['gtin', ['gtin', 'ean', 'codigo_barras']],
    ['nome', ['nome', 'name']],
    ['descricao', ['descricao']],
    ['categoria', ['categoria']],
    ['subcategoria', ['subcategoria']],
    ['marca', ['marca']],
    ['preco', ['preco', 'price']],
    ['preco_antigo', ['preco_antigo', 'priceOld']],
    ['custo', ['custo', 'cost']],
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
    const gv = String((raw && raw.gtin) ?? '').replace(/\D+/g, '');
    if (gv && (![8, 12, 13, 14].includes(gv.length) || !gtinValido(gv))) {
      throw new ValidationError(`Código de barras inválido na variação ${[tamanho, cor].filter(Boolean).join(', ')}.`);
    }
    if (gv && out.some((o) => o.gtin === gv)) throw new ValidationError('Duas variações do mesmo produto não podem ter o mesmo código de barras.');
    out.push({ tamanho, cor, estoque: parseEstoque(raw && raw.estoque), gtin: gv });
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
  const sub = text(f.subcategoria, 80);
  const subcategoria = resolverSub(categoria, sub);

  const preco = parsePrice(f.preco);
  if (preco < 0 || preco > 999999.99) throw new ValidationError('Preço fora do intervalo permitido.');

  const hasOld = f.preco_antigo !== undefined && f.preco_antigo !== null && String(f.preco_antigo).trim() !== '';
  const old = hasOld ? parsePrice(f.preco_antigo) : 0;
  const preco_antigo = old > preco ? old : null;

  const temCusto = f.custo !== undefined && f.custo !== null && String(f.custo).trim() !== '';
  const custo = temCusto ? parsePrice(f.custo) : null;
  if (custo !== null && (custo < 0 || custo > 999999.99)) throw new ValidationError('Custo fora do intervalo permitido.');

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

  const gtin = String(f.gtin ?? '').replace(/\D+/g, '');
  if (gtin && ![8, 12, 13, 14].includes(gtin.length)) {
    throw new ValidationError('Código de barras inválido: deve ter 8, 12, 13 ou 14 dígitos (EAN/UPC).');
  }
  if (gtin && !gtinValido(gtin)) {
    throw new ValidationError('Código de barras com dígito verificador inválido. Confira a leitura ou digite de novo.');
  }

  const sku =
    text(f.sku, 64).toUpperCase() ||
    (typeof opts.skuFallback === 'function' ? opts.skuFallback(nome, categoria) : randomSku());

  return {
    sku,
    gtin,
    nome,
    descricao: text(f.descricao, 2000),
    categoria,
    subcategoria,
    marca: text(f.marca, 100),
    preco,
    preco_antigo,
    custo,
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
    gtin: row.gtin || '',
    nome: row.nome,
    descricao: row.descricao || '',
    categoria: row.categoria,
    subcategoria: row.subcategoria || '',
    marca: row.marca || '',
    preco: row.preco,
    preco_antigo: row.preco_antigo,
    custo: row.custo,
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
function serialize(row, admin = false) {
  const { custo, ...pub } = row; // custo nunca vai para a vitrine
  const preco = Number(row.preco) || 0;
  const antigo = row.preco_antigo == null ? null : Number(row.preco_antigo);
  return {
    ...pub,
    ...(admin ? { custo: custo == null ? null : Number(custo) } : {}),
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
    (sku, nome, descricao, categoria, subcategoria, marca, preco, preco_antigo, badge, imagem, imagens, ativo, wpp, mp_link, estoque, variacoes, custo, gtin)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16::jsonb,$17,$18)`;

const insertValues = (p) => [
  p.sku, p.nome, p.descricao, p.categoria, p.subcategoria, p.marca, p.preco, p.preco_antigo,
  p.badge, p.imagem, JSON.stringify(p.imagens), p.ativo, p.wpp, p.mp_link, p.estoque, JSON.stringify(p.variacoes), p.custo, p.gtin,
];

// ==========================================
// ROTAS DE PRODUTOS
// ==========================================
// Quem usa o código: um produto (campo gtin) ou uma variação dele
async function gtinEmUso(db, gtin, idIgnorar = 0) {
  const r = await db.query(
    "SELECT id, nome, gtin, variacoes FROM produtos WHERE id <> $2 AND (gtin = $1 OR variacoes @> jsonb_build_array(jsonb_build_object('gtin', $1::text))) LIMIT 1",
    [gtin, idIgnorar]
  );
  return r.rowCount ? r.rows[0] : null;
}

async function checarGtinLivre(gtin, idAtual) {
  if (!gtin) return;
  const u = await gtinEmUso(pool, gtin, idAtual);
  if (u) throw new ValidationError(`Este código de barras já está no produto #${u.id} (${u.nome}).`);
}

// Confere o código do produto e o de cada variação (contra outros produtos e entre si)
async function checarGtinsProduto(p, idAtual) {
  const todos = [p.gtin, ...(p.variacoes || []).map((v) => v.gtin)].filter(Boolean);
  if (new Set(todos).size !== todos.length) throw new ValidationError('Há códigos de barras repetidos neste produto.');
  for (const g of todos) await checarGtinLivre(g, idAtual);
}

// Procura produto pelo código de barras (admin): evita cadastro duplicado
app.get(
  '/api/produtos-gtin/:codigo',
  requireAdmin,
  wrap(async (req, res) => {
    const g = String(req.params.codigo || '').replace(/\D+/g, '');
    if (!g) return res.status(400).json({ error: 'Código inválido.' });
    const u = await gtinEmUso(pool, g, 0);
    let produto = null;
    if (u) { const r = await pool.query('SELECT * FROM produtos WHERE id = $1', [u.id]); produto = serialize(r.rows[0], true); }
    res.json({ gtin: g, valido: [8, 12, 13, 14].includes(g.length) && gtinValido(g), produto });
  })
);

// Sugestão de nome/marca pelo código de barras. Ordem: cache -> Cosmos (COSMOS_TOKEN) -> bases abertas -> IA com busca na web (ANTHROPIC_API_KEY)
async function buscaCosmos(g) {
  const tk = process.env.COSMOS_TOKEN;
  if (!tk) return null;
  try {
    const r = await fetch(`https://api.cosmos.bluesoft.com.br/gtins/${g}.json`, {
      headers: { 'X-Cosmos-Token': tk, 'User-Agent': 'Cosmos-API-Request', 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) { if (r.status !== 404) console.error('[gtin] cosmos', r.status); return null; }
    const j = await r.json();
    if (!j || !j.description) return null;
    return { nome: String(j.description), marca: j.brand && j.brand.name ? String(j.brand.name) : '', fonte: 'Cosmos (base brasileira de produtos)' };
  } catch (e) { console.error('[gtin] cosmos falhou:', e.message); return null; }
}

async function buscaBasesAbertas(g) {
  for (const base of ['openbeautyfacts', 'openfoodfacts']) {
    try {
      const r = await fetch(`https://world.${base}.org/api/v2/product/${g}.json?fields=product_name,brands,quantity`, {
        signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'NIMARI-admin/1.0' },
      });
      if (!r.ok) continue;
      const j = await r.json();
      if (j && j.status === 1 && j.product && j.product.product_name) {
        return { nome: j.product.product_name, marca: String(j.product.brands || '').split(',')[0].trim(), fonte: base === 'openbeautyfacts' ? 'Open Beauty Facts' : 'Open Food Facts' };
      }
    } catch (_e) { /* próxima */ }
  }
  return null;
}

async function buscaIAWeb(g) {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  try {
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 600,
        system: 'Você identifica produtos vendidos no Brasil pelo código de barras (EAN/GTIN). Pesquise na web o código exato. Só responda com um produto se alguma página encontrada citar ESSE número como código de barras/EAN/GTIN do produto. Se não tiver certeza, diga que não achou. Nunca invente. Responda SOMENTE um JSON: {"achou":true|false,"nome":"nome completo com volume/peso, como no rótulo","marca":"marca"}.',
        messages: [{ role: 'user', content: `Qual é o produto com o código de barras ${g}? Pesquise.` }],
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 3 }],
      }),
      signal: AbortSignal.timeout(40000),
    });
    if (!resp.ok) { console.error('[gtin] IA', resp.status, (await resp.text().catch(() => '')).slice(0, 200)); return null; }
    const data = await resp.json();
    const bruto = (Array.isArray(data.content) ? data.content : []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    const i = bruto.indexOf('{'); const j = bruto.lastIndexOf('}');
    if (i < 0 || j < i) return null;
    const o = JSON.parse(bruto.slice(i, j + 1));
    if (!o || o.achou !== true || !o.nome) return null;
    return { nome: text(o.nome, 200), marca: text(o.marca, 100), fonte: 'pesquisa na internet (IA) — confira com a embalagem', ia: true };
  } catch (e) { console.error('[gtin] IA falhou:', e.message); return null; }
}

app.get(
  '/api/gtin-sugestao/:codigo',
  requireAdmin,
  wrap(async (req, res) => {
    const g = String(req.params.codigo || '').replace(/\D+/g, '');
    if (!g || !gtinValido(g)) return res.status(400).json({ error: 'Código inválido.' });
    await pool.query("CREATE TABLE IF NOT EXISTS gtin_cache (gtin TEXT PRIMARY KEY, nome TEXT NOT NULL, marca TEXT NOT NULL DEFAULT '', fonte TEXT NOT NULL DEFAULT '', criado TIMESTAMPTZ NOT NULL DEFAULT NOW())");
    const c = await pool.query('SELECT nome, marca, fonte FROM gtin_cache WHERE gtin = $1', [g]);
    if (c.rowCount) return res.json({ achou: true, ...c.rows[0] });
    const r = (await buscaCosmos(g)) || (await buscaBasesAbertas(g)) || (await buscaIAWeb(g));
    if (!r) {
      return res.json({ achou: false, fontes: { cosmos: Boolean(process.env.COSMOS_TOKEN), ia: Boolean(process.env.ANTHROPIC_API_KEY) } });
    }
    await pool.query('INSERT INTO gtin_cache (gtin, nome, marca, fonte) VALUES ($1,$2,$3,$4) ON CONFLICT (gtin) DO NOTHING', [g, r.nome, r.marca || '', r.fonte]).catch(() => {});
    res.json({ achou: true, nome: r.nome, marca: r.marca || '', fonte: r.fonte });
  })
);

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
    const admin = Boolean(getSession(req));
    const promo = admin ? null : await promoVigente();
    res.json(rows.map((r) => {
      const a = aplicarPromo(r, promo);
      const o = serialize(a.row, admin);
      if (a.pct) o.promoPct = a.pct;
      return o;
    }));
  })
);

app.post(
  '/api/produtos',
  requireAdmin,
  wrap(async (req, res) => {
    const p = validateProduct(readFields(req.body));
    await checarGtinsProduto(p, 0);
    const { rows } = await pool.query(`${INSERT_SQL} RETURNING *`, insertValues(p));
    res.status(201).json(serialize(rows[0], true));
  })
);

// ==========================================
// GERADOR DE DESCRIÇÃO COM IA (Anthropic)
// Precisa da variável ANTHROPIC_API_KEY. Modelo opcional em ANTHROPIC_MODEL.
// ==========================================
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
const iaLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitas gerações em pouco tempo. Aguarde alguns minutos e tente de novo.' },
});

const IA_SISTEMA = `Você escreve descrições de produtos para a NIMARI, loja online de cosméticos e moda íntima e feminina no Maranhão.
Tom: elegante, acolhedor e claro, em português do Brasil. Sem emojis, sem gírias e sem exageros.

REGRAS OBRIGATÓRIAS
1. Use SOMENTE fatos visíveis na foto ou escritos nos dados do lojista. Nunca invente composição do tecido, medidas, tabela de tamanhos, marca, origem, certificações, ingredientes, modo de uso, validade, garantia ou benefícios. Se faltar uma informação importante, não escreva sobre ela e liste em "confirmar".
2. Cosméticos: não prometa efeito terapêutico, médico ou estético (clarear, tratar, curar, rejuvenescer, emagrecer, eliminar etc.) e não cite doenças. Descreva apenas o que foi informado ou é visível (embalagem, textura, fragrância, finalidade geral).
3. Estrutura: a primeira frase traz o nome do produto e seu principal atributo (ajuda na busca do Google). Depois, 1 ou 2 parágrafos curtos sobre aparência e uso, e sugestões de como combinar quando fizer sentido (sem afirmar fatos). Se houver cores ou tamanhos informados, feche com uma linha curta com eles.
4. No máximo 650 caracteres. Não mencione preço, frete, promoções nem a palavra "NIMARI" mais de uma vez.
5. Se existir uma descrição atual, reescreva e melhore mantendo os fatos dela.
6. Responda APENAS com JSON válido, sem texto antes ou depois, neste formato:
{"descricao":"...","confirmar":["..."]}
"confirmar" é uma lista com no máximo 4 itens curtos do que o lojista deveria conferir ou acrescentar (por exemplo: composição do tecido, medidas). Se não houver, use [].`;

async function imagemParaIA(url) {
  const m = String(url || '').match(/^\/media\/([A-Za-z0-9_-]+)\/([A-Za-z0-9._-]+\.webp)$/);
  if (!m || !PASTAS.has(m[1]) || !r2Client || !R2_BUCKET_NAME) return null;
  try {
    const obj = await r2Client.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: `${m[1]}/${m[2]}` }));
    const buf = Buffer.from(await obj.Body.transformToByteArray());
    const jpg = await sharp(buf).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    return jpg.toString('base64');
  } catch (err) {
    console.warn('[ia] foto indisponível:', err.message);
    return null;
  }
}

app.post(
  '/api/produtos/gerar-descricao',
  requireAdmin,
  iaLimiter,
  wrap(async (req, res) => {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: 'O gerador ainda não está ativado. Falta a variável ANTHROPIC_API_KEY na Railway.' });
    }
    const b = req.body || {};
    const nome = text(b.nome, 200);
    if (!nome) return res.status(400).json({ error: 'Preencha o nome do produto antes de gerar a descrição.' });

    const linhas = [
      `Produto: ${nome}`,
      b.categoria ? `Categoria: ${text(b.categoria, 60)}` : '',
      b.subcategoria ? `Subcategoria: ${text(b.subcategoria, 60)}` : '',
      b.marca ? `Marca: ${text(b.marca, 100)}` : '',
      b.tamanhos ? `Tamanhos disponíveis: ${text(b.tamanhos, 120)}` : '',
      b.cores ? `Cores disponíveis: ${text(b.cores, 200)}` : '',
      b.dicas ? `Informações dadas pelo lojista: ${text(b.dicas, 600)}` : '',
      b.descricaoAtual ? `Descrição atual: ${text(b.descricaoAtual, 1200)}` : '',
    ].filter(Boolean);

    const foto = await imagemParaIA(b.imagem);
    const conteudo = [];
    if (foto) conteudo.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: foto } });
    conteudo.push({ type: 'text', text: linhas.join('\n') });

    let resp;
    try {
      resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({
          model: ANTHROPIC_MODEL,
          max_tokens: 900,
          system: IA_SISTEMA,
          messages: [{ role: 'user', content: conteudo }],
        }),
        signal: AbortSignal.timeout(45000),
      });
    } catch (err) {
      console.error('[ia] falha de rede:', err.message);
      return res.status(504).json({ error: 'O serviço de IA demorou a responder. Tente de novo em instantes.' });
    }
    if (!resp.ok) {
      const corpo = await resp.text().catch(() => '');
      console.error('[ia] erro da API', resp.status, corpo.slice(0, 300));
      const msg =
        resp.status === 401 ? 'Chave de IA inválida. Confira a variável ANTHROPIC_API_KEY na Railway.'
        : resp.status === 402 || /credit|billing/i.test(corpo) ? 'Sem crédito na conta da Anthropic. Adicione créditos no console.'
        : resp.status === 429 || resp.status === 529 ? 'O serviço de IA está ocupado. Tente de novo em um minuto.'
        : 'Não foi possível gerar a descrição agora.';
      return res.status(502).json({ error: msg });
    }
    const data = await resp.json();
    const bruto = (Array.isArray(data.content) ? data.content : []).filter((c) => c.type === 'text').map((c) => c.text).join('');
    let saida = null;
    try {
      const i = bruto.indexOf('{');
      const j = bruto.lastIndexOf('}');
      saida = JSON.parse(bruto.slice(i, j + 1));
    } catch (_) { /* cai no erro abaixo */ }
    const descricao = saida && typeof saida.descricao === 'string' ? saida.descricao.trim().slice(0, 2000) : '';
    if (!descricao) return res.status(502).json({ error: 'A IA devolveu uma resposta inesperada. Tente gerar de novo.' });
    const confirmar = Array.isArray(saida.confirmar) ? saida.confirmar.map((x) => text(x, 160)).filter(Boolean).slice(0, 4) : [];
    if (!foto && b.imagem) confirmar.unshift('Não consegui ver a foto; o texto usou só o que você informou.');
    res.json({ descricao, confirmar });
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
        if (p.variacoes.length) {
          const exv = await client.query('SELECT variacoes FROM produtos WHERE sku = $1', [p.sku]);
          const antigas = exv.rowCount && Array.isArray(exv.rows[0].variacoes) ? exv.rows[0].variacoes : [];
          p.variacoes.forEach((v) => { if (!v.gtin) { const ant = findVar(antigas, v.tamanho, v.cor); if (ant && ant.gtin) v.gtin = ant.gtin; } });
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
             custo = COALESCE(EXCLUDED.custo, produtos.custo),
             gtin = CASE WHEN EXCLUDED.gtin <> '' THEN EXCLUDED.gtin ELSE produtos.gtin END,
             badge = CASE WHEN EXCLUDED.badge <> 'none' THEN EXCLUDED.badge ELSE produtos.badge END,
             imagem = CASE WHEN EXCLUDED.imagem <> '' THEN EXCLUDED.imagem ELSE produtos.imagem END,
             imagens = CASE WHEN jsonb_array_length(EXCLUDED.imagens) > 0 THEN EXCLUDED.imagens ELSE produtos.imagens END,
             variacoes = CASE WHEN jsonb_array_length(EXCLUDED.variacoes) > 0 THEN EXCLUDED.variacoes ELSE produtos.variacoes END,
             estoque = CASE
               WHEN jsonb_array_length(EXCLUDED.variacoes) > 0 THEN EXCLUDED.estoque
               WHEN jsonb_array_length(produtos.variacoes) > 0 THEN produtos.estoque
               ELSE COALESCE(EXCLUDED.estoque, produtos.estoque) END,
             ativo = CASE WHEN $19::boolean THEN EXCLUDED.ativo ELSE produtos.ativo END,
             updated_at = NOW()
           RETURNING *, (xmax = 0) AS inserted`,
          [...insertValues(p), p.ativoInformado]
        );
        const { inserted, ...row } = r.rows[0];
        if (inserted) criados += 1;
        out.push(serialize(row, true));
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
  // quem edita variações sem informar o código (API/planilha) não apaga os códigos já gerados
  if (Array.isArray(patch.variacoes)) {
    const antigas = Array.isArray(cur.rows[0].variacoes) ? cur.rows[0].variacoes : [];
    p.variacoes.forEach((v, i) => {
      const bruto = patch.variacoes[i];
      if (!v.gtin && !(bruto && Object.prototype.hasOwnProperty.call(bruto, 'gtin'))) {
        const ant = findVar(antigas, v.tamanho, v.cor);
        if (ant && ant.gtin) v.gtin = ant.gtin;
      }
    });
  }
  await checarGtinsProduto(p, id);
  const { rows } = await pool.query(
    `UPDATE produtos SET
       sku = $1, nome = $2, descricao = $3, categoria = $4, subcategoria = $5, marca = $6,
       preco = $7, preco_antigo = $8, badge = $9, imagem = $10, imagens = $11::jsonb,
       ativo = $12, wpp = $13, mp_link = $14, estoque = $15, variacoes = $16::jsonb, custo = $17, gtin = $18, updated_at = NOW()
     WHERE id = $19
     RETURNING *`,
    [...insertValues(p), id]
  );
  res.json(serialize(rows[0], true));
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
// PEDIDOS E VENDAS
// (um pedido do site é uma venda com origem "site"; vendas manuais usam a mesma tabela)
// ==========================================
const STATUS_PEDIDO = ['novo', 'separado', 'entregue', 'cancelado'];
const ORIGENS = ['site', 'whatsapp', 'instagram', 'presencial', 'outro'];
const MEIOS_PAGAMENTO = ['Pix', 'Mercado Pago', 'Dinheiro', 'Cartão de débito', 'Cartão de crédito', 'Transferência', 'Outro'];

const pedidoLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 8,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Muitos pedidos em pouco tempo. Aguarde alguns minutos.' },
});

const hojeLocal = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Fortaleza' });
const arred = (n) => Number(Number(n).toFixed(2));
const fmtBRL = (n) => `R$ ${Number(n).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
const fmtDataBR = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('/') : '');

function parseData(v, padrao) {
  const s = String(v ?? '').trim();
  if (!s) return padrao;
  const d = new Date(`${s}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw new ValidationError('Data inválida. Use o formato AAAA-MM-DD.');
  }
  return s;
}

function parseMoeda(v, rotulo) {
  if (v === undefined || v === null || String(v).trim() === '') return 0;
  const n = parsePrice(v);
  if (n < 0 || n > 999999.99) throw new ValidationError(`${rotulo} fora do intervalo permitido.`);
  return n;
}

function normalizarMeio(v) {
  const m = MEIOS_PAGAMENTO.find((x) => x.toLowerCase() === String(v ?? '').trim().toLowerCase());
  if (!m) throw new ValidationError('Meio de pagamento inválido.');
  return m;
}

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
  origem: r.origem || 'site',
  data_venda: r.data_venda || null,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

const serializePagamento = (p) => ({
  id: p.id,
  data: p.data,
  meio: p.meio,
  valor: Number(p.valor),
  observacao: p.observacao || '',
  estornado: Boolean(p.estornado),
  estornado_em: p.estornado_em || null,
});

function serializeVenda(r, pagamentos) {
  const total = Number(r.total);
  const pago = arred(r.pago || 0);
  const saldo = Math.max(arred(total - pago), 0);
  let situacao = 'pendente';
  if (r.status === 'cancelado') situacao = 'cancelada';
  else if (saldo <= 0) situacao = 'paga';
  else if (pago > 0) situacao = 'parcial';
  const venc = r.vencimento || null;
  return {
    ...serializePedido(r),
    subtotal: Number(r.subtotal ?? r.total),
    desconto: Number(r.desconto || 0),
    taxa_entrega: Number(r.taxa_entrega || 0),
    vencimento: venc,
    cobrado_em: r.cobrado_em || null,
    trocas: Array.isArray(r.trocas) ? r.trocas : [],
    observacoes: r.observacoes || '',
    pago,
    saldo,
    situacao,
    vencida: Boolean(venc) && (situacao === 'pendente' || situacao === 'parcial') && venc < hojeLocal(),
    ...(pagamentos ? { pagamentos: pagamentos.map(serializePagamento) } : {}),
  };
}

const VENDA_SELECT = `
  SELECT v.*, COALESCE(p.pago, 0) AS pago
    FROM pedidos_loja v
    LEFT JOIN (SELECT venda_id, SUM(valor) AS pago FROM pagamentos_loja WHERE NOT estornado GROUP BY venda_id) p
           ON p.venda_id = v.id`;

async function carregarVenda(db, id) {
  const { rows } = await db.query(`${VENDA_SELECT} WHERE v.id = $1`, [id]);
  if (!rows.length) return null;
  const pg = await db.query('SELECT * FROM pagamentos_loja WHERE venda_id = $1 ORDER BY data, id', [id]);
  return serializeVenda(rows[0], pg.rows);
}

const lerProdutoLock = (r) => ({
  ...r,
  estoque: r.estoque === null || r.estoque === undefined ? null : Number(r.estoque),
  variacoes: Array.isArray(r.variacoes) ? r.variacoes.map((v) => ({ ...v })) : [],
});

function detalheProblemas(problemas) {
  return problemas
    .map((p) => {
      const lab = varLabel(p.tamanho, p.cor);
      const nomeP = lab ? `${p.nome} (${lab})` : p.nome;
      if (p.motivo === 'insuficiente') return `${nomeP}: restam apenas ${p.disponivel}`;
      return `${nomeP}: ${p.motivo === 'esgotado' ? 'esgotado' : 'indisponível'}`;
    })
    .join(' | ');
}

// Valida os itens e RESERVA o estoque (dentro da transação do chamador).
// Preço e estoque vêm sempre do banco. Só o admin pode informar preço livre e vender produto inativo.
async function reservarItens(client, brutos, { admin = false } = {}) {
  if (!Array.isArray(brutos) || !brutos.length) {
    throw new ValidationError(admin ? 'Adicione pelo menos um item à venda.' : 'O carrinho está vazio.');
  }
  if (brutos.length > 60) throw new ValidationError('Itens demais no pedido.');

  const mapa = new Map();
  for (const it of brutos) {
    const id = Number(it && it.id);
    const qty = Number(it && it.qty);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(qty) || qty < 1 || qty > 99) {
      throw new ValidationError('Item inválido.');
    }
    const tamanho = text(it.tamanho, 10);
    const cor = text(it.cor, 40);
    let precoLivre = null;
    if (admin && it.preco !== undefined && it.preco !== null && String(it.preco).trim() !== '') {
      precoLivre = parsePrice(it.preco);
      if (precoLivre < 0 || precoLivre > 999999.99) throw new ValidationError('Preço inválido em um dos itens.');
    }
    const chave = `${id}|${tamanho.toLowerCase()}|${cor.toLowerCase()}|${precoLivre === null ? '' : precoLivre}`;
    const atual = mapa.get(chave);
    if (atual) atual.qty += qty;
    else mapa.set(chave, { id, qty, tamanho, cor, precoLivre });
  }
  const lista = [...mapa.values()].sort((a, c) => a.id - c.id); // ordem fixa evita travas entre pedidos simultâneos
  const ids = [...new Set(lista.map((i) => i.id))];

  const { rows } = await client.query(
    'SELECT id, sku, nome, preco, preco_antigo, categoria, subcategoria, estoque, ativo, badge, variacoes FROM produtos WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE',
    [ids]
  );
  const prods = new Map(rows.map((r) => [r.id, lerProdutoLock(r)]));
  const promo = admin ? null : await promoVigente();

  const problemas = [];
  const itens = [];
  const alterados = new Set();
  let subtotal = 0;

  for (const it of lista) {
    const p = prods.get(it.id);
    const base = { id: it.id, nome: p ? p.nome : 'Produto', tamanho: it.tamanho, cor: it.cor };
    if (!p || (!admin && !p.ativo)) {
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

    if ((!admin && p.badge === 'esgotado') || (disp !== null && disp <= 0)) {
      problemas.push({ ...base, motivo: 'esgotado', disponivel: 0 });
      continue;
    }
    if (disp !== null && it.qty > disp) {
      problemas.push({ ...base, motivo: 'insuficiente', disponivel: disp });
      continue;
    }

    const precoTabela = Number(p.preco);
    const ap = it.precoLivre === null ? aplicarPromo(p, promo) : { row: p, pct: 0 };
    const preco = it.precoLivre === null ? Number(ap.row.preco) : it.precoLivre;
    const sub = arred(preco * it.qty);
    const tam = v ? v.tamanho || '' : '';
    const cor = v ? v.cor || '' : '';
    itens.push({
      produto_id: it.id, sku: p.sku, nome: p.nome, tamanho: tam, cor, variacao: varLabel(tam, cor),
      preco, preco_tabela: precoTabela, qty: it.qty, subtotal: sub,
      ...(ap.pct ? { promo_pct: ap.pct } : {}),
      ...(p.custo !== null && p.custo !== undefined ? { custo: Number(p.custo) } : {}),
    });
    subtotal += sub;

    if (disp !== null) {
      if (v) v.estoque = disp - it.qty;
      else p.estoque = disp - it.qty;
      alterados.add(it.id);
    }
  }

  if (problemas.length) return { problemas, itens: [], subtotal: 0 };

  for (const id of alterados) {
    const p = prods.get(id);
    const novoEstoque = p.variacoes.length ? totalVariacoes(p.variacoes) : p.estoque;
    await client.query(
      'UPDATE produtos SET estoque = $1, variacoes = $2::jsonb, updated_at = NOW() WHERE id = $3',
      [novoEstoque, JSON.stringify(p.variacoes), id]
    );
  }
  return { problemas: [], itens, subtotal: arred(subtotal) };
}

// Pedido feito pela cliente no site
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
    if (brutos.length > 30) throw new ValidationError('Itens demais no pedido.');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await reservarItens(client, brutos);
      if (r.problemas.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Alguns itens mudaram de disponibilidade.',
          detail: detalheProblemas(r.problemas),
          problemas: r.problemas,
        });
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
        `INSERT INTO pedidos_loja (cliente_nome, cliente_endereco, itens, total, subtotal, cliente_id, cliente_whatsapp, origem)
         VALUES ($1, $2, $3::jsonb, $4, $4, $5, $6, 'site') RETURNING *`,
        [nome, endereco, JSON.stringify(r.itens), r.subtotal, cli.rows[0].id, whatsapp]
      );
      await client.query('COMMIT');
      const resp = serializePedido(ins.rows[0]);
      resp.itens = resp.itens.map(({ custo, ...resto }) => resto); // o cliente não vê o custo
      res.status(201).json(resp);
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
// Venda com pagamento ativo só cancela depois de estornar os pagamentos.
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
        return res.status(404).json({ error: 'Venda não encontrada.' });
      }
      const ped = cur.rows[0];
      if (ped.status === status) {
        await client.query('ROLLBACK');
        return res.json(await carregarVenda(pool, id));
      }
      if (ped.status === 'cancelado') {
        throw new ValidationError('Venda cancelada não pode ser reaberta. Faça uma nova venda.');
      }

      if (status === 'cancelado') {
        const pg = await client.query(
          'SELECT COALESCE(SUM(valor), 0) AS pago FROM pagamentos_loja WHERE venda_id = $1 AND NOT estornado',
          [id]
        );
        if (Number(pg.rows[0].pago) > 0) {
          throw new ValidationError('Esta venda tem pagamentos registrados. Estorne os pagamentos antes de cancelar.');
        }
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

      await client.query('UPDATE pedidos_loja SET status = $1, updated_at = NOW() WHERE id = $2', [status, id]);
      await client.query('COMMIT');
      res.json(await carregarVenda(pool, id));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// ---------- VENDAS (admin) ----------
app.get(
  '/api/vendas',
  requireAdmin,
  wrap(async (_req, res) => {
    const hoje = hojeLocal();
    const inicioMes = `${hoje.slice(0, 7)}-01`;
    const { rows } = await pool.query(`${VENDA_SELECT} ORDER BY v.data_venda DESC, v.id DESC LIMIT 500`);
    const rs = (
      await pool.query(
        `WITH v AS (
           SELECT v.status, v.total, v.data_venda, v.vencimento, COALESCE(p.pago, 0) AS pago
             FROM pedidos_loja v
             LEFT JOIN (SELECT venda_id, SUM(valor) AS pago FROM pagamentos_loja WHERE NOT estornado GROUP BY venda_id) p
                    ON p.venda_id = v.id)
         SELECT
           COUNT(*) FILTER (WHERE status <> 'cancelado' AND data_venda >= $1::date) AS vendas_mes_qtd,
           COALESCE(SUM(total) FILTER (WHERE status <> 'cancelado' AND data_venda >= $1::date), 0) AS vendas_mes_total,
           COALESCE(SUM(total - pago) FILTER (WHERE status <> 'cancelado' AND total - pago > 0), 0) AS a_receber,
           COUNT(*) FILTER (WHERE status <> 'cancelado' AND total - pago > 0 AND vencimento < $2::date) AS vencidas_qtd,
           COALESCE(SUM(total - pago) FILTER (WHERE status <> 'cancelado' AND total - pago > 0 AND vencimento < $2::date), 0) AS vencidas_valor,
           COUNT(*) FILTER (WHERE status = 'novo') AS novas
         FROM v`,
        [inicioMes, hoje]
      )
    ).rows[0];
    const rec = (
      await pool.query('SELECT COALESCE(SUM(valor), 0) AS recebido FROM pagamentos_loja WHERE NOT estornado AND data >= $1::date', [inicioMes])
    ).rows[0];
    res.json({
      resumo: {
        vendas_mes_qtd: Number(rs.vendas_mes_qtd),
        vendas_mes_total: Number(rs.vendas_mes_total),
        recebido_mes: Number(rec.recebido),
        a_receber: Number(rs.a_receber),
        vencidas_qtd: Number(rs.vencidas_qtd),
        vencidas_valor: Number(rs.vencidas_valor),
        novas: Number(rs.novas),
      },
      vendas: rows.map((r) => serializeVenda(r)),
    });
  })
);

app.get(
  '/api/vendas/:id',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const v = await carregarVenda(pool, id);
    if (!v) return res.status(404).json({ error: 'Venda não encontrada.' });
    res.json(v);
  })
);

// ---------- RELATÓRIOS (admin) ----------
const dataValida = (t) => /^\d{4}-\d{2}-\d{2}$/.test(String(t || '')) && !Number.isNaN(Date.parse(`${t}T12:00:00Z`));
app.get(
  '/api/relatorios',
  requireAdmin,
  wrap(async (req, res) => {
    const hoje = hojeLocal();
    let de = dataValida(req.query.de) ? req.query.de : `${hoje.slice(0, 7)}-01`;
    let ate = dataValida(req.query.ate) ? req.query.ate : hoje;
    if (de > ate) [de, ate] = [ate, de];
    if ((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86400000 > 800) {
      return res.status(400).json({ error: 'Período muito longo (máximo de cerca de 2 anos).' });
    }

    // itens das vendas do período, com o custo guardado na venda (ou o atual do produto, para vendas antigas)
    const ITENS = `
      WITH it AS (
        SELECT v.id AS venda_id, v.cliente_id, v.cliente_nome, v.data_venda, v.origem,
               (i->>'produto_id') AS pid, i->>'nome' AS nome, i->>'variacao' AS variacao,
               COALESCE((i->>'qty')::numeric, 0) AS qty,
               COALESCE((i->>'subtotal')::numeric, 0) AS receita,
               COALESCE((i->>'custo')::numeric, pr.custo) AS custo_un,
               pr.categoria AS categoria
          FROM pedidos_loja v
          CROSS JOIN LATERAL jsonb_array_elements(v.itens) i
          LEFT JOIN produtos pr ON pr.id = NULLIF(i->>'produto_id', '')::int
         WHERE v.status <> 'cancelado' AND v.data_venda >= $1::date AND v.data_venda <= $2::date)`;

    const [resumo, itensResumo, meses, produtos, clientes, categorias, origens, meios, parados] = await Promise.all([
      pool.query(
        `SELECT COUNT(*) AS qtd, COALESCE(SUM(total), 0) AS total, COALESCE(SUM(desconto), 0) AS descontos,
                COALESCE(SUM(taxa_entrega), 0) AS entregas
           FROM pedidos_loja WHERE status <> 'cancelado' AND data_venda >= $1::date AND data_venda <= $2::date`,
        [de, ate]
      ),
      pool.query(
        `${ITENS}
         SELECT COALESCE(SUM(qty), 0) AS unidades,
                COALESCE(SUM(receita) FILTER (WHERE custo_un IS NOT NULL), 0) AS receita_com_custo,
                COALESCE(SUM(qty * custo_un), 0) AS custo_total,
                COUNT(*) FILTER (WHERE custo_un IS NULL) AS itens_sem_custo,
                COUNT(*) AS itens
           FROM it`,
        [de, ate]
      ),
      pool.query(
        `SELECT to_char(date_trunc('month', data_venda), 'YYYY-MM') AS mes, COALESCE(SUM(total), 0) AS total, COUNT(*) AS qtd
           FROM pedidos_loja
          WHERE status <> 'cancelado' AND data_venda >= (date_trunc('month', $1::date) - INTERVAL '11 months') AND data_venda <= $1::date
          GROUP BY 1 ORDER BY 1`,
        [ate]
      ),
      pool.query(
        `${ITENS}
         SELECT COALESCE(pid, nome) AS chave, MAX(nome) AS nome, SUM(qty) AS qtd, SUM(receita) AS receita,
                SUM(receita) FILTER (WHERE custo_un IS NOT NULL) - SUM(qty * custo_un) AS lucro,
                BOOL_AND(custo_un IS NOT NULL) AS tem_custo
           FROM it GROUP BY 1 ORDER BY qtd DESC, receita DESC LIMIT 10`,
        [de, ate]
      ),
      pool.query(
        `SELECT MAX(cliente_nome) AS nome, cliente_id, COUNT(*) AS vendas, SUM(total) AS total, MAX(data_venda) AS ultima
           FROM pedidos_loja WHERE status <> 'cancelado' AND data_venda >= $1::date AND data_venda <= $2::date
          GROUP BY cliente_id, LOWER(cliente_nome) ORDER BY total DESC LIMIT 10`,
        [de, ate]
      ),
      pool.query(
        `${ITENS}
         SELECT COALESCE(categoria, 'outros') AS categoria, SUM(qty) AS qtd, SUM(receita) AS receita FROM it GROUP BY 1 ORDER BY receita DESC`,
        [de, ate]
      ),
      pool.query(
        `SELECT origem, COUNT(*) AS qtd, COALESCE(SUM(total), 0) AS total FROM pedidos_loja
          WHERE status <> 'cancelado' AND data_venda >= $1::date AND data_venda <= $2::date GROUP BY origem ORDER BY total DESC`,
        [de, ate]
      ),
      pool.query(
        `SELECT meio, SUM(valor) AS total, COUNT(*) AS qtd FROM pagamentos_loja
          WHERE NOT estornado AND data >= $1::date AND data <= $2::date GROUP BY meio ORDER BY total DESC`,
        [de, ate]
      ),
      // produtos com estoque que não vendem há 60 dias (independe do período escolhido)
      pool.query(
        `SELECT p.id, p.nome, p.preco, p.custo, p.estoque, p.variacoes
           FROM produtos p
          WHERE p.ativo IS NOT FALSE
            AND NOT EXISTS (
              SELECT 1 FROM pedidos_loja v CROSS JOIN LATERAL jsonb_array_elements(v.itens) i
               WHERE v.status <> 'cancelado' AND v.data_venda >= ($1::date - 60)
                 AND NULLIF(i->>'produto_id', '')::int = p.id)`,
        [hoje]
      ),
    ]);

    const r = resumo.rows[0], ir = itensResumo.rows[0];
    const total = Number(r.total), qtd = Number(r.qtd);
    const recCusto = Number(ir.receita_com_custo), custo = Number(ir.custo_total);
    const lucro = recCusto - custo;

    const paradosLista = [];
    for (const p of parados.rows) {
      const vars = Array.isArray(p.variacoes) ? p.variacoes : [];
      const un = vars.length
        ? vars.reduce((a, v) => a + (v.estoque === null || v.estoque === undefined ? 0 : Number(v.estoque)), 0)
        : p.estoque === null || p.estoque === undefined ? 0 : Number(p.estoque);
      if (un <= 0) continue;
      const unit = p.custo !== null && p.custo !== undefined ? Number(p.custo) : Number(p.preco);
      paradosLista.push({ id: p.id, nome: p.nome, estoque: un, parado: arred(un * unit), base: p.custo !== null && p.custo !== undefined ? 'custo' : 'preço' });
    }
    paradosLista.sort((a, b) => b.parado - a.parado);

    res.json({
      de, ate, hoje,
      resumo: {
        vendas_qtd: qtd,
        vendas_total: total,
        ticket_medio: qtd ? arred(total / qtd) : 0,
        unidades: Number(ir.unidades),
        descontos: Number(r.descontos),
        entregas: Number(r.entregas),
        lucro: ir.itens > 0 && recCusto > 0 ? arred(lucro) : null,
        margem: recCusto > 0 ? Math.round((lucro / recCusto) * 1000) / 10 : null,
        custo_total: arred(custo),
        itens_sem_custo: Number(ir.itens_sem_custo),
      },
      meses: meses.rows.map((m) => ({ mes: m.mes, total: Number(m.total), qtd: Number(m.qtd) })),
      produtos: produtos.rows.map((x) => ({
        nome: x.nome, qtd: Number(x.qtd), receita: Number(x.receita),
        lucro: x.lucro === null || x.lucro === undefined ? null : arred(Number(x.lucro)), tem_custo: x.tem_custo,
      })),
      clientes: clientes.rows.map((c) => ({ nome: c.nome, cliente_id: c.cliente_id, vendas: Number(c.vendas), total: Number(c.total), ultima: c.ultima })),
      categorias: categorias.rows.map((c) => ({ categoria: c.categoria, qtd: Number(c.qtd), receita: Number(c.receita) })),
      origens: origens.rows.map((o) => ({ origem: o.origem, qtd: Number(o.qtd), total: Number(o.total) })),
      meios: meios.rows.map((m) => ({ meio: m.meio, qtd: Number(m.qtd), total: Number(m.total) })),
      parados: { itens: paradosLista.slice(0, 10), total: paradosLista.length, valor: arred(paradosLista.reduce((a, x) => a + x.parado, 0)) },
    });
  })
);

// ---------- BACKUP (admin) ----------
app.get(
  '/api/backup',
  requireAdmin,
  wrap(async (_req, res) => {
    const tabelas = ['produtos', 'clientes_loja', 'pedidos_loja', 'pagamentos_loja', 'config_loja'];
    const dados = {};
    for (const t of tabelas) dados[t] = (await pool.query(`SELECT * FROM ${t} ORDER BY 1`)).rows;
    const out = {
      sistema: 'NIMARI',
      gerado_em: new Date().toISOString(),
      observacao: 'As fotos ficam guardadas no Cloudflare R2; este arquivo guarda os caminhos delas.',
      contagem: Object.fromEntries(tabelas.map((t) => [t, dados[t].length])),
      ...dados,
    };
    res.setHeader('Content-Disposition', `attachment; filename="nimari-backup-${hojeLocal()}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    res.json(out);
  })
);

// ---------- PAINEL INICIAL (admin) ----------
const ESTOQUE_BAIXO = 3;
app.get(
  '/api/painel',
  requireAdmin,
  wrap(async (_req, res) => {
    const hoje = hojeLocal();
    const inicioMes = `${hoje.slice(0, 7)}-01`;
    const CTE = `WITH v AS (
        SELECT v.id, v.status, v.total, v.data_venda, v.vencimento, v.cliente_id, v.cliente_nome, v.cliente_whatsapp, v.cobrado_em, v.itens, v.origem,
               COALESCE(p.pago, 0) AS pago
          FROM pedidos_loja v
          LEFT JOIN (SELECT venda_id, SUM(valor) AS pago FROM pagamentos_loja WHERE NOT estornado GROUP BY venda_id) p
                 ON p.venda_id = v.id)`;

    const [kpi, meses, receb, top, devedores, vencidas, prods, origens] = await Promise.all([
      pool.query(
        `${CTE}
         SELECT
           COUNT(*) FILTER (WHERE status <> 'cancelado' AND data_venda >= $1::date) AS qtd_mes,
           COALESCE(SUM(total) FILTER (WHERE status <> 'cancelado' AND data_venda >= $1::date), 0) AS total_mes,
           COUNT(*) FILTER (WHERE status <> 'cancelado' AND data_venda >= ($1::date - INTERVAL '1 month') AND data_venda < $1::date) AS qtd_ant,
           COALESCE(SUM(total) FILTER (WHERE status <> 'cancelado' AND data_venda >= ($1::date - INTERVAL '1 month') AND data_venda < $1::date), 0) AS total_ant,
           COALESCE(SUM(total - pago) FILTER (WHERE status <> 'cancelado' AND total - pago > 0), 0) AS a_receber,
           COUNT(*) FILTER (WHERE status <> 'cancelado' AND total - pago > 0) AS abertas,
           COUNT(*) FILTER (WHERE status <> 'cancelado' AND total - pago > 0 AND vencimento < $2::date) AS venc_qtd,
           COALESCE(SUM(total - pago) FILTER (WHERE status <> 'cancelado' AND total - pago > 0 AND vencimento < $2::date), 0) AS venc_valor,
           COUNT(*) FILTER (WHERE status = 'novo') AS novas
         FROM v`,
        [inicioMes, hoje]
      ),
      pool.query(
        `SELECT to_char(date_trunc('month', data_venda), 'YYYY-MM') AS mes, COALESCE(SUM(total), 0) AS total, COUNT(*) AS qtd
           FROM pedidos_loja
          WHERE status <> 'cancelado' AND data_venda >= (date_trunc('month', $1::date) - INTERVAL '5 months')
          GROUP BY 1 ORDER BY 1`,
        [hoje]
      ),
      pool.query(
        `SELECT meio, SUM(valor) AS total FROM pagamentos_loja WHERE NOT estornado AND data >= $1::date GROUP BY meio ORDER BY total DESC`,
        [inicioMes]
      ),
      pool.query(
        `${CTE}
         SELECT it->>'nome' AS nome, SUM((it->>'qty')::int) AS qtd, SUM((it->>'subtotal')::numeric) AS total
           FROM v, jsonb_array_elements(v.itens) it
          WHERE v.status <> 'cancelado' AND v.data_venda >= $1::date
          GROUP BY 1 ORDER BY qtd DESC, total DESC LIMIT 5`,
        [inicioMes]
      ),
      pool.query(
        `${CTE}
         SELECT cliente_id, MAX(cliente_nome) AS nome, SUM(total - pago) AS saldo, COUNT(*) AS vendas
           FROM v WHERE status <> 'cancelado' AND total - pago > 0
          GROUP BY cliente_id, LOWER(cliente_nome) ORDER BY saldo DESC LIMIT 5`
      ),
      pool.query(
        `${CTE}
         SELECT id, cliente_nome, cliente_whatsapp, cobrado_em, total - pago AS saldo, vencimento
           FROM v WHERE status <> 'cancelado' AND total - pago > 0 AND vencimento < $1::date
          ORDER BY vencimento LIMIT 5`,
        [hoje]
      ),
      pool.query('SELECT id, nome, estoque, ativo, variacoes FROM produtos WHERE ativo IS NOT FALSE ORDER BY nome'),
      pool.query(
        `SELECT origem, COUNT(*) AS qtd, COALESCE(SUM(total), 0) AS total
           FROM pedidos_loja WHERE status <> 'cancelado' AND data_venda >= $1::date GROUP BY origem ORDER BY total DESC`,
        [inicioMes]
      ),
    ]);

    // estoque: produto simples (estoque) ou por variação; null = sem controle
    const esgotados = [];
    const baixos = [];
    for (const p of prods.rows) {
      const vars = Array.isArray(p.variacoes) ? p.variacoes : [];
      const unidades = vars.length
        ? vars.map((v) => ({ rotulo: varLabel(v.tamanho, v.cor), qtd: v.estoque === null || v.estoque === undefined ? null : Number(v.estoque) }))
        : [{ rotulo: '', qtd: p.estoque === null || p.estoque === undefined ? null : Number(p.estoque) }];
      const controladas = unidades.filter((u) => u.qtd !== null);
      if (!controladas.length) continue;
      const total = controladas.reduce((a, u) => a + u.qtd, 0);
      if (total <= 0) esgotados.push({ id: p.id, nome: p.nome });
      else {
        const criticas = controladas.filter((u) => u.qtd <= ESTOQUE_BAIXO);
        if (!vars.length ? total <= ESTOQUE_BAIXO : criticas.length)
          baixos.push({
            id: p.id,
            nome: p.nome,
            detalhe: vars.length ? criticas.map((u) => `${u.rotulo}: ${u.qtd}`).join(' · ') : `${total} un.`,
          });
      }
    }

    const k = kpi.rows[0];
    const qtdMes = Number(k.qtd_mes);
    const totalMes = Number(k.total_mes);
    const recebidoMes = receb.rows.reduce((a, r) => a + Number(r.total), 0);
    res.json({
      hoje,
      mes: {
        vendas_qtd: qtdMes,
        vendas_total: totalMes,
        vendas_total_anterior: Number(k.total_ant),
        vendas_qtd_anterior: Number(k.qtd_ant),
        ticket_medio: qtdMes ? arred(totalMes / qtdMes) : 0,
        recebido: arred(recebidoMes),
      },
      a_receber: Number(k.a_receber),
      abertas: Number(k.abertas),
      vencidas: { qtd: Number(k.venc_qtd), valor: Number(k.venc_valor) },
      novas: Number(k.novas),
      meses: meses.rows.map((r) => ({ mes: r.mes, total: Number(r.total), qtd: Number(r.qtd) })),
      recebido_por_meio: receb.rows.map((r) => ({ meio: r.meio, total: Number(r.total) })),
      origens: origens.rows.map((r) => ({ origem: r.origem, qtd: Number(r.qtd), total: Number(r.total) })),
      mais_vendidos: top.rows.map((r) => ({ nome: r.nome, qtd: Number(r.qtd), total: Number(r.total) })),
      clientes_com_saldo: devedores.rows.map((r) => ({
        cliente_id: r.cliente_id, nome: r.nome, saldo: Number(r.saldo), vendas: Number(r.vendas),
      })),
      vencidas_lista: vencidas.rows.map((r) => ({
        id: r.id, cliente_nome: r.cliente_nome, saldo: Number(r.saldo), vencimento: r.vencimento,
        cliente_whatsapp: r.cliente_whatsapp || '', cobrado_em: r.cobrado_em || null,
      })),
      estoque: { limite: ESTOQUE_BAIXO, esgotados: esgotados.slice(0, 8), baixos: baixos.slice(0, 8), total_esgotados: esgotados.length, total_baixos: baixos.length },
    });
  })
);

// Venda cadastrada pelo admin (WhatsApp, Instagram, presencial...)
app.post(
  '/api/vendas',
  requireAdmin,
  wrap(async (req, res) => {
    const b = req.body || {};
    const origem = text(b.origem || 'whatsapp', 20).toLowerCase();
    if (!ORIGENS.includes(origem)) throw new ValidationError('Origem inválida.');
    const dataVenda = parseData(b.data_venda, hojeLocal());
    const vencimento = b.vencimento ? parseData(b.vencimento, null) : null;
    const desconto = parseMoeda(b.desconto, 'Desconto');
    const taxa = parseMoeda(b.taxa_entrega, 'Taxa de entrega');
    const obs = text(b.observacoes, 1000);

    const pagIn = (Array.isArray(b.pagamentos) ? b.pagamentos : []).filter((p) => p && String(p.valor ?? '').trim() !== '');
    const pagamentos = pagIn.map((p) => {
      const valor = parsePrice(p.valor);
      if (!(valor > 0)) throw new ValidationError('O valor do pagamento deve ser maior que zero.');
      return { meio: normalizarMeio(p.meio), valor, data: parseData(p.data, dataVenda), observacao: text(p.observacao, 200) };
    });

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      let cli;
      if (b.cliente_id) {
        const r = await client.query('SELECT * FROM clientes_loja WHERE id = $1', [Number(b.cliente_id)]);
        if (!r.rowCount) throw new ValidationError('Cliente não encontrada.');
        cli = r.rows[0];
      } else if (b.cliente && typeof b.cliente === 'object') {
        const c = validateCliente(b.cliente);
        const r = c.whatsapp
          ? await client.query(
              `INSERT INTO clientes_loja (nome, whatsapp, endereco, cidade) VALUES ($1, $2, $3, $4)
               ON CONFLICT (whatsapp) WHERE whatsapp <> '' DO UPDATE SET updated_at = NOW() RETURNING *`,
              [c.nome, c.whatsapp, c.endereco, c.cidade]
            )
          : await client.query(
              'INSERT INTO clientes_loja (nome, whatsapp, endereco, cidade) VALUES ($1, $2, $3, $4) RETURNING *',
              [c.nome, c.whatsapp, c.endereco, c.cidade]
            );
        cli = r.rows[0];
      } else {
        throw new ValidationError('Informe a cliente da venda.');
      }

      const r = await reservarItens(client, b.itens, { admin: true });
      if (r.problemas.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Estoque insuficiente para concluir a venda.',
          detail: `${detalheProblemas(r.problemas)}. Ajuste o estoque do produto ou a quantidade.`,
          problemas: r.problemas,
        });
      }

      if (desconto > r.subtotal) throw new ValidationError('O desconto não pode ser maior que o subtotal.');
      const total = arred(r.subtotal - desconto + taxa);
      const somaPag = arred(pagamentos.reduce((a, p) => a + p.valor, 0));
      if (somaPag > total + 0.005) throw new ValidationError('O pagamento informado é maior que o total da venda.');

      const ins = await client.query(
        `INSERT INTO pedidos_loja
           (cliente_nome, cliente_endereco, cliente_id, cliente_whatsapp, itens, subtotal, desconto, taxa_entrega, total,
            origem, data_venda, vencimento, observacoes, status)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10, $11, $12, $13, 'novo') RETURNING id`,
        [cli.nome, cli.endereco || '', cli.id, cli.whatsapp || '', JSON.stringify(r.itens), r.subtotal, desconto, taxa, total,
         origem, dataVenda, vencimento, obs]
      );
      const vid = ins.rows[0].id;
      for (const p of pagamentos) {
        await client.query(
          'INSERT INTO pagamentos_loja (venda_id, data, meio, valor, observacao) VALUES ($1, $2, $3, $4, $5)',
          [vid, p.data, p.meio, p.valor, p.observacao]
        );
      }
      await client.query('COMMIT');
      res.status(201).json(await carregarVenda(pool, vid));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);


// Devolve ao estoque uma quantidade de um item da venda (por variação, quando houver)
async function devolverItemEstoque(client, item, qty) {
  const pid = Number(item.produto_id);
  if (!Number.isInteger(pid) || pid <= 0 || qty <= 0) return;
  const { rows } = await client.query('SELECT id, estoque, variacoes FROM produtos WHERE id = $1 FOR UPDATE', [pid]);
  if (!rows.length) return; // produto apagado: nada a devolver
  const p = lerProdutoLock(rows[0]);
  if (item.tamanho || item.cor) {
    const v = findVar(p.variacoes, item.tamanho, item.cor);
    if (!v || v.estoque === null || v.estoque === undefined) return;
    v.estoque = Number(v.estoque) + qty;
  } else if (p.estoque !== null && !p.variacoes.length) {
    p.estoque += qty;
  } else return;
  const novo = p.variacoes.length ? totalVariacoes(p.variacoes) : p.estoque;
  await client.query('UPDATE produtos SET estoque = $1, variacoes = $2::jsonb, updated_at = NOW() WHERE id = $3', [novo, JSON.stringify(p.variacoes), pid]);
}

// Troca de item: o item sai (estoque volta) e outro entra (estoque baixa); o pedido é o mesmo.
app.post(
  '/api/vendas/:id/trocar-item',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const b = req.body || {};
    const indice = Number(b.indice);
    const novo = b.novo && typeof b.novo === 'object' ? b.novo : null;
    if (!Number.isInteger(indice) || indice < 0) throw new ValidationError('Escolha o item que sai.');
    if (!novo) throw new ValidationError('Escolha o item que entra.');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query('SELECT * FROM pedidos_loja WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Venda não encontrada.' }); }
      const ped = cur.rows[0];
      if (ped.status === 'cancelado') throw new ValidationError('Venda cancelada não pode ser alterada.');
      const itens = (Array.isArray(ped.itens) ? ped.itens : []).map((i) => ({ ...i }));
      const velho = itens[indice];
      if (!velho) throw new ValidationError('Item não encontrado na venda.');
      const qtdSai = b.qty_sai === undefined || b.qty_sai === '' ? Number(velho.qty) : Number(b.qty_sai);
      if (!Number.isInteger(qtdSai) || qtdSai < 1 || qtdSai > Number(velho.qty)) throw new ValidationError('Quantidade que sai inválida.');
      const qtdEntra = novo.qty === undefined || novo.qty === '' ? qtdSai : Number(novo.qty);
      if (!Number.isInteger(qtdEntra) || qtdEntra < 1 || qtdEntra > 99) throw new ValidationError('Quantidade que entra inválida.');

      // 1) o item que sai volta ao estoque; 2) o que entra é reservado (preço da tabela, salvo preço livre do admin)
      await devolverItemEstoque(client, velho, qtdSai);
      const r = await reservarItens(client, [{ id: novo.id, qty: qtdEntra, tamanho: novo.tamanho, cor: novo.cor, preco: novo.preco }], { admin: true });
      if (r.problemas.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Não foi possível trocar.', detail: `${detalheProblemas(r.problemas)}.`, problemas: r.problemas });
      }
      const entra = r.itens[0];

      // monta a lista final: reduz/remove a linha antiga e junta a nova (somando se já existir igual)
      const precoVelho = Number(velho.preco);
      const valorSai = arred(precoVelho * qtdSai);
      if (qtdSai === Number(velho.qty)) itens.splice(indice, 1);
      else { velho.qty = Number(velho.qty) - qtdSai; velho.subtotal = arred(precoVelho * velho.qty); }
      const igual = itens.find((i) => Number(i.produto_id) === entra.produto_id && (i.tamanho || '') === (entra.tamanho || '') && (i.cor || '') === (entra.cor || '') && Number(i.preco) === entra.preco);
      if (igual) { igual.qty = Number(igual.qty) + entra.qty; igual.subtotal = arred(Number(igual.preco) * igual.qty); }
      else itens.splice(Math.min(indice, itens.length), 0, entra);

      const subtotal = arred(itens.reduce((a, i) => a + Number(i.subtotal), 0));
      const desconto = Number(ped.desconto || 0);
      const taxa = Number(ped.taxa_entrega || 0);
      if (desconto > subtotal) throw new ValidationError('O desconto da venda ficaria maior que o subtotal. Ajuste o item que entra.');
      const total = arred(subtotal - desconto + taxa);
      const diferenca = arred(entra.subtotal - valorSai);
      const reg = {
        em: new Date().toISOString(),
        de: { nome: velho.nome, variacao: velho.variacao || '', qty: qtdSai, preco: precoVelho },
        para: { nome: entra.nome, variacao: entra.variacao || '', qty: entra.qty, preco: entra.preco },
        diferenca,
      };
      const trocas = [...(Array.isArray(ped.trocas) ? ped.trocas : []), reg];
      await client.query(
        'UPDATE pedidos_loja SET itens = $1::jsonb, subtotal = $2, total = $3, trocas = $4::jsonb, updated_at = NOW() WHERE id = $5',
        [JSON.stringify(itens), subtotal, total, JSON.stringify(trocas), id]
      );
      await client.query('COMMIT');
      const venda = await carregarVenda(pool, id);
      const pago = Number(venda.pago);
      res.json({ ...venda, troca: { diferenca, a_devolver: pago > total ? arred(pago - total) : 0 } });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// ---------- Código de barras: bipar, etiquetas e entrada de estoque ----------
// Código interno da loja: EAN-13 começando com 2 (faixa reservada pela GS1 a uso interno; não serve para marketplace)
const dvEan13 = (d12) => {
  const d = String(d12).split('').map(Number);
  const soma = d.reduce((a, n, i) => a + n * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (soma % 10)) % 10;
};
async function proximoGtinInterno(client) {
  for (let t = 0; t < 20; t++) {
    const { rows } = await client.query("SELECT nextval('gtin_interno_seq') AS n");
    const base = `2${String(rows[0].n).padStart(11, '0')}`.slice(0, 12);
    const g = base + dvEan13(base);
    if (!(await gtinEmUso(client, g, 0))) return g;
  }
  throw new Error('Não consegui gerar um código livre.');
}

// Quem é o código bipado: produto inteiro ou uma variação
app.get(
  '/api/bipar/:codigo',
  requireAdmin,
  wrap(async (req, res) => {
    const g = String(req.params.codigo || '').replace(/\D+/g, '');
    if (!g) return res.status(400).json({ error: 'Código inválido.' });
    const u = await gtinEmUso(pool, g, 0);
    if (!u) return res.json({ achou: false, gtin: g });
    const r = await pool.query('SELECT * FROM produtos WHERE id = $1', [u.id]);
    const row = r.rows[0];
    const vars = Array.isArray(row.variacoes) ? row.variacoes : [];
    const v = vars.find((x) => x.gtin === g) || null;
    res.json({ achou: true, gtin: g, produto: serialize(row, true), variacao: v ? { tamanho: v.tamanho || '', cor: v.cor || '', estoque: v.estoque ?? null } : null });
  })
);

// Etiquetas: garante um código para cada item pedido (cria o interno se faltar) e devolve os dados para imprimir
app.post(
  '/api/etiquetas/codigos',
  requireAdmin,
  wrap(async (req, res) => {
    const lista = Array.isArray(req.body && req.body.itens) ? req.body.itens : [];
    if (!lista.length) throw new ValidationError('Escolha ao menos um item.');
    if (lista.length > 2000) throw new ValidationError('Máximo de 2000 itens por impressão.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const saida = [];
      for (const it of lista) {
        const id = Number(it && it.id);
        const qtd = Math.min(500, Math.max(1, parseInt(it && it.qtd, 10) || 1));
        const r = await client.query('SELECT * FROM produtos WHERE id = $1 FOR UPDATE', [id]);
        if (!r.rowCount) throw new ValidationError('Produto não encontrado.');
        const row = r.rows[0];
        const vars = (Array.isArray(row.variacoes) ? row.variacoes : []).map((v) => ({ ...v }));
        let gtin; let tamanho = ''; let cor = ''; let novo = false;
        if (vars.length) {
          const v = findVar(vars, it.tamanho, it.cor);
          if (!v) throw new ValidationError(`Variação não encontrada em ${row.nome}.`);
          tamanho = v.tamanho || ''; cor = v.cor || '';
          if (!v.gtin) { v.gtin = await proximoGtinInterno(client); novo = true; await client.query('UPDATE produtos SET variacoes = $1::jsonb, updated_at = NOW() WHERE id = $2', [JSON.stringify(vars), id]); }
          gtin = v.gtin;
        } else {
          if (!row.gtin) { row.gtin = await proximoGtinInterno(client); novo = true; await client.query('UPDATE produtos SET gtin = $1, updated_at = NOW() WHERE id = $2', [row.gtin, id]); }
          gtin = row.gtin;
        }
        saida.push({ id, nome: row.nome, marca: row.marca || '', tamanho, cor, preco: Number(row.preco), gtin, qtd, novo });
      }
      await client.query('COMMIT');
      res.json({ etiquetas: saida });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// Gera o código interno de todos os itens que ainda não têm código de barras (sem imprimir nada)
app.post(
  '/api/etiquetas/gerar-pendentes',
  requireAdmin,
  wrap(async (_req, res) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query('SELECT id, gtin, variacoes FROM produtos ORDER BY id FOR UPDATE');
      let gerados = 0; let produtosAlterados = 0;
      for (const row of r.rows) {
        const vars = (Array.isArray(row.variacoes) ? row.variacoes : []).map((v) => ({ ...v }));
        if (vars.length) {
          let mudou = false;
          for (const v of vars) {
            if (!v.gtin) { v.gtin = await proximoGtinInterno(client); gerados += 1; mudou = true; }
          }
          if (mudou) { await client.query('UPDATE produtos SET variacoes = $1::jsonb, updated_at = NOW() WHERE id = $2', [JSON.stringify(vars), row.id]); produtosAlterados += 1; }
        } else if (!row.gtin) {
          const g = await proximoGtinInterno(client);
          await client.query('UPDATE produtos SET gtin = $1, updated_at = NOW() WHERE id = $2', [g, row.id]);
          gerados += 1; produtosAlterados += 1;
        }
      }
      await client.query('COMMIT');
      res.json({ gerados, produtos: produtosAlterados });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// Entrada de estoque (por bipe ou manual): soma a quantidade ao produto ou à variação
app.post(
  '/api/estoque/entrada',
  requireAdmin,
  wrap(async (req, res) => {
    const b = req.body || {};
    const id = Number(b.id);
    const qty = parseInt(b.qty, 10);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Produto inválido.');
    if (!Number.isInteger(qty) || qty < 1 || qty > 9999) throw new ValidationError('Quantidade inválida.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const r = await client.query('SELECT id, nome, estoque, variacoes FROM produtos WHERE id = $1 FOR UPDATE', [id]);
      if (!r.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Produto não encontrado.' }); }
      const p = lerProdutoLock(r.rows[0]);
      let atual;
      if (p.variacoes.length) {
        const v = findVar(p.variacoes, b.tamanho, b.cor);
        if (!v) throw new ValidationError('Variação não encontrada.');
        if (v.estoque === null || v.estoque === undefined) throw new ValidationError('Esta variação não controla estoque. Defina uma quantidade no cadastro do produto.');
        v.estoque = Number(v.estoque) + qty; atual = v.estoque;
      } else {
        if (p.estoque === null) throw new ValidationError('Este produto não controla estoque. Defina uma quantidade no cadastro do produto.');
        p.estoque += qty; atual = p.estoque;
      }
      const total = p.variacoes.length ? totalVariacoes(p.variacoes) : p.estoque;
      await client.query('UPDATE produtos SET estoque = $1, variacoes = $2::jsonb, updated_at = NOW() WHERE id = $3', [total, JSON.stringify(p.variacoes), id]);
      await client.query('COMMIT');
      res.json({ id, nome: p.nome, tamanho: b.tamanho || '', cor: b.cor || '', estoque: atual });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// ---------- Adicionar / excluir item de uma venda ----------
function totaisVenda(ped, itens) {
  const subtotal = arred(itens.reduce((a, i) => a + Number(i.subtotal), 0));
  const desconto = Number(ped.desconto || 0);
  const taxa = Number(ped.taxa_entrega || 0);
  if (desconto > subtotal) throw new ValidationError('O desconto da venda ficaria maior que o subtotal. Ajuste ou remova o desconto primeiro.');
  return { subtotal, total: arred(subtotal - desconto + taxa) };
}

app.post(
  '/api/vendas/:id/itens',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const b = req.body || {};
    const qtd = b.qty === undefined || b.qty === '' ? 1 : Number(b.qty);
    if (!Number.isInteger(qtd) || qtd < 1 || qtd > 99) throw new ValidationError('Quantidade inválida.');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query('SELECT * FROM pedidos_loja WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Venda não encontrada.' }); }
      const ped = cur.rows[0];
      if (ped.status === 'cancelado') throw new ValidationError('Venda cancelada não pode ser alterada.');
      const itens = (Array.isArray(ped.itens) ? ped.itens : []).map((i) => ({ ...i }));
      const r = await reservarItens(client, [{ id: b.id, qty: qtd, tamanho: b.tamanho, cor: b.cor, preco: b.preco }], { admin: true });
      if (r.problemas.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Não foi possível adicionar.', detail: `${detalheProblemas(r.problemas)}.`, problemas: r.problemas });
      }
      const entra = r.itens[0];
      const igual = itens.find((i) => Number(i.produto_id) === entra.produto_id && (i.tamanho || '') === (entra.tamanho || '') && (i.cor || '') === (entra.cor || '') && Number(i.preco) === entra.preco);
      if (igual) { igual.qty = Number(igual.qty) + entra.qty; igual.subtotal = arred(Number(igual.preco) * igual.qty); }
      else itens.push(entra);
      const { subtotal, total } = totaisVenda(ped, itens);
      const reg = { em: new Date().toISOString(), de: null, para: { nome: entra.nome, variacao: entra.variacao || '', qty: entra.qty, preco: entra.preco }, diferenca: arred(entra.subtotal) };
      const trocas = [...(Array.isArray(ped.trocas) ? ped.trocas : []), reg];
      await client.query('UPDATE pedidos_loja SET itens = $1::jsonb, subtotal = $2, total = $3, trocas = $4::jsonb, updated_at = NOW() WHERE id = $5', [JSON.stringify(itens), subtotal, total, JSON.stringify(trocas), id]);
      await client.query('COMMIT');
      res.json(await carregarVenda(pool, id));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

app.delete(
  '/api/vendas/:id/itens/:indice',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const indice = Number(req.params.indice);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(indice) || indice < 0) return res.status(400).json({ error: 'Parâmetros inválidos.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query('SELECT * FROM pedidos_loja WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Venda não encontrada.' }); }
      const ped = cur.rows[0];
      if (ped.status === 'cancelado') throw new ValidationError('Venda cancelada não pode ser alterada.');
      const itens = (Array.isArray(ped.itens) ? ped.itens : []).map((i) => ({ ...i }));
      const it = itens[indice];
      if (!it) throw new ValidationError('Item não encontrado na venda.');
      const qtdTira = req.query.qty === undefined ? Number(it.qty) : Number(req.query.qty);
      if (!Number.isInteger(qtdTira) || qtdTira < 1 || qtdTira > Number(it.qty)) throw new ValidationError('Quantidade inválida.');
      const sobra = Number(it.qty) - qtdTira;
      if (itens.length === 1 && sobra === 0) throw new ValidationError('A venda ficaria sem itens. Para desfazer a venda inteira, cancele-a.');
      await devolverItemEstoque(client, it, qtdTira);
      const preco = Number(it.preco);
      if (sobra === 0) itens.splice(indice, 1);
      else { it.qty = sobra; it.subtotal = arred(preco * sobra); }
      const { subtotal, total } = totaisVenda(ped, itens);
      const reg = { em: new Date().toISOString(), de: { nome: it.nome, variacao: it.variacao || '', qty: qtdTira, preco }, para: null, diferenca: -arred(preco * qtdTira) };
      const trocas = [...(Array.isArray(ped.trocas) ? ped.trocas : []), reg];
      await client.query('UPDATE pedidos_loja SET itens = $1::jsonb, subtotal = $2, total = $3, trocas = $4::jsonb, updated_at = NOW() WHERE id = $5', [JSON.stringify(itens), subtotal, total, JSON.stringify(trocas), id]);
      await client.query('COMMIT');
      const venda = await carregarVenda(pool, id);
      res.json({ ...venda, a_devolver: Number(venda.pago) > total ? arred(Number(venda.pago) - total) : 0 });
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// Desconto da venda: aplica, altera ou remove (valor 0). Recalcula o total; não mexe em estoque nem em pagamentos.
app.post(
  '/api/vendas/:id/desconto',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const b = req.body || {};
    const tipo = String(b.tipo || 'v').toLowerCase() === 'p' ? 'p' : 'v';
    const entrada = parseMoeda(b.valor, 'Desconto');

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const cur = await client.query('SELECT * FROM pedidos_loja WHERE id = $1 FOR UPDATE', [id]);
      if (!cur.rowCount) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Venda não encontrada.' }); }
      const ped = cur.rows[0];
      if (ped.status === 'cancelado') throw new ValidationError('Venda cancelada não pode ser alterada.');
      const subtotal = Number(ped.subtotal || 0);
      const taxa = Number(ped.taxa_entrega || 0);
      if (tipo === 'p' && entrada > 100) throw new ValidationError('O desconto em porcentagem não pode passar de 100%.');
      const desconto = tipo === 'p' ? arred((subtotal * entrada) / 100) : arred(entrada);
      if (desconto > subtotal) throw new ValidationError('O desconto não pode ser maior que o subtotal.');
      const total = arred(subtotal - desconto + taxa);
      const pg = await client.query('SELECT COALESCE(SUM(valor), 0) AS pago FROM pagamentos_loja WHERE venda_id = $1 AND NOT estornado', [id]);
      const pagoAntes = Number(pg.rows[0].pago);
      if (pagoAntes > total) {
        throw new ValidationError(`O cliente já pagou ${pagoAntes.toFixed(2).replace('.', ',')}, mais que o novo total (${total.toFixed(2).replace('.', ',')}). Estorne a diferença nos pagamentos antes de aplicar esse desconto.`);
      }
      await client.query('UPDATE pedidos_loja SET desconto = $1, total = $2, updated_at = NOW() WHERE id = $3', [desconto, total, id]);
      await client.query('COMMIT');
      res.json(await carregarVenda(pool, id));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// Dados que não mexem em valores: observações, vencimento, origem e data
app.patch(
  '/api/vendas/:id',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const b = req.body || {};
    const sets = [];
    const vals = [];
    const add = (col, val) => { vals.push(val); sets.push(`${col} = $${vals.length}`); };
    if (b.observacoes !== undefined) add('observacoes', text(b.observacoes, 1000));
    if (b.vencimento !== undefined) add('vencimento', b.vencimento ? parseData(b.vencimento, null) : null);
    if (b.data_venda !== undefined) add('data_venda', parseData(b.data_venda, hojeLocal()));
    if (b.origem !== undefined) {
      const o = text(b.origem, 20).toLowerCase();
      if (!ORIGENS.includes(o)) throw new ValidationError('Origem inválida.');
      add('origem', o);
    }
    if (!sets.length) return res.status(400).json({ error: 'Nenhum campo para atualizar.' });
    vals.push(id);
    const r = await pool.query(`UPDATE pedidos_loja SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${vals.length} RETURNING id`, vals);
    if (!r.rowCount) return res.status(404).json({ error: 'Venda não encontrada.' });
    res.json(await carregarVenda(pool, id));
  })
);

app.post(
  '/api/vendas/:id/pagamentos',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const b = req.body || {};
    const meio = normalizarMeio(b.meio);
    const valor = parsePrice(b.valor);
    if (!(valor > 0)) throw new ValidationError('Informe o valor do pagamento.');
    const data = parseData(b.data, hojeLocal());

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const v = await client.query('SELECT id, total, status FROM pedidos_loja WHERE id = $1 FOR UPDATE', [id]);
      if (!v.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Venda não encontrada.' });
      }
      if (v.rows[0].status === 'cancelado') throw new ValidationError('Venda cancelada não recebe pagamentos.');
      const pg = await client.query(
        'SELECT COALESCE(SUM(valor), 0) AS pago FROM pagamentos_loja WHERE venda_id = $1 AND NOT estornado',
        [id]
      );
      const saldo = arred(Number(v.rows[0].total) - Number(pg.rows[0].pago));
      if (valor > saldo + 0.005) {
        throw new ValidationError(saldo > 0 ? `O valor excede o saldo da venda (${fmtBRL(saldo)}).` : 'Esta venda já está quitada.');
      }
      await client.query(
        'INSERT INTO pagamentos_loja (venda_id, data, meio, valor, observacao) VALUES ($1, $2, $3, $4, $5)',
        [id, data, meio, valor, text(b.observacao, 200)]
      );
      await client.query('COMMIT');
      res.status(201).json(await carregarVenda(pool, id));
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  })
);

// Pagamento não se edita nem se apaga: estorna (o histórico continua visível)
app.post(
  '/api/vendas/:id/pagamentos/:pid/estornar',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    const pid = Number(req.params.pid);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(pid) || pid <= 0) {
      return res.status(400).json({ error: 'ID inválido.' });
    }
    const r = await pool.query(
      'UPDATE pagamentos_loja SET estornado = TRUE, estornado_em = NOW() WHERE id = $1 AND venda_id = $2 AND NOT estornado RETURNING id',
      [pid, id]
    );
    if (!r.rowCount) throw new ValidationError('Pagamento não encontrado ou já estornado.');
    res.json(await carregarVenda(pool, id));
  })
);

// ---------- CONFIGURAÇÕES DA LOJA (usadas no recibo) ----------
const CONFIG_PADRAO = {
  nome_loja: 'NIMARI',
  subtitulo: 'Cosméticos & Moda Íntima',
  documento: '',
  telefone: '',
  endereco_loja: '',
  pix_chave: '',
  pix_titular: '',
  mp_link: '',
  logo_url: '',
  rodape: '',
};

// ==========================================
// PROMOÇÃO POR TEMPO LIMITADO (campanha com horário final único)
// ==========================================
let promoCache = { t: 0, dados: null };
async function lerPromoBruta() {
  if (promoCache.dados && Date.now() - promoCache.t < 3000) return promoCache.dados;
  const { rows } = await pool.query('SELECT dados FROM promocao_loja WHERE id = 1');
  promoCache = { t: Date.now(), dados: (rows[0] && rows[0].dados) || {} };
  return promoCache.dados;
}
// devolve a campanha só se estiver valendo agora (senão null)
async function promoVigente() {
  const d = await lerPromoBruta();
  if (!d || !d.ativa) return null;
  const agora = Date.now();
  const ini = Date.parse(d.inicio);
  const fim = Date.parse(d.fim);
  if (!Number.isFinite(ini) || !Number.isFinite(fim) || agora < ini || agora >= fim) return null;
  const pct = Number(d.percentual);
  if (!(pct > 0 && pct < 100)) return null;
  return { ...d, percentual: pct, fimMs: fim };
}
// aplica a campanha a uma linha de produto; devolve a linha com o preço final e o % aplicado
function aplicarPromo(row, promo) {
  if (!promo) return { row, pct: 0 };
  const preco = Number(row.preco) || 0;
  if (preco <= 0) return { row, pct: 0 };
  const e = promo.escopo || {};
  const dentro = e.tudo
    || (Array.isArray(e.categorias) && e.categorias.includes(row.categoria))
    || (row.subcategoria && Array.isArray(e.subcategorias) && e.subcategorias.includes(row.subcategoria))
    || (Array.isArray(e.produtos) && e.produtos.includes(Number(row.id)));
  if (!dentro) return { row, pct: 0 };
  const antigo = row.preco_antigo == null ? 0 : Number(row.preco_antigo);
  if (!promo.incluirPromocionais && antigo > preco) return { row, pct: 0 }; // já está em promoção
  const novo = Number((preco * (1 - promo.percentual / 100)).toFixed(2));
  if (!(novo > 0 && novo < preco)) return { row, pct: 0 };
  // mp_link vazio: o link fixo do Mercado Pago cobraria o preço cheio
  return { row: { ...row, preco: novo, preco_antigo: preco, mp_link: '' }, pct: promo.percentual };
}

function limparPromo(b) {
  const x = b && typeof b === 'object' ? b : {};
  const pct = Number(String(x.percentual ?? '').replace(',', '.'));
  const ini = Date.parse(x.inicio);
  const fim = Date.parse(x.fim);
  const ativa = x.ativa === true;
  if (ativa) {
    if (!(pct >= 1 && pct <= 90)) throw new ValidationError('O desconto deve ficar entre 1% e 90%.');
    if (!Number.isFinite(ini) || !Number.isFinite(fim)) throw new ValidationError('Informe o início e o fim da promoção.');
    if (fim <= ini) throw new ValidationError('O fim precisa ser depois do início.');
    if (fim - ini > 1000 * 60 * 60 * 24 * 60) throw new ValidationError('A promoção pode durar no máximo 60 dias.');
  }
  const e = x.escopo && typeof x.escopo === 'object' ? x.escopo : {};
  const lista = (v, max, tam) => (Array.isArray(v) ? v : []).map((i) => text(i, tam)).filter(Boolean).slice(0, max);
  const escopo = {
    tudo: e.tudo === true,
    categorias: lista(e.categorias, 20, 40),
    subcategorias: lista(e.subcategorias, 200, 60),
    produtos: [...new Set((Array.isArray(e.produtos) ? e.produtos : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 1000),
  };
  if (ativa && !escopo.tudo && !escopo.categorias.length && !escopo.subcategorias.length && !escopo.produtos.length) {
    throw new ValidationError('Escolha a loja toda, ou pelo menos uma categoria, subcategoria ou produto.');
  }
  return {
    ativa,
    percentual: Number.isFinite(pct) ? Math.round(pct * 10) / 10 : 0,
    inicio: Number.isFinite(ini) ? new Date(ini).toISOString() : '',
    fim: Number.isFinite(fim) ? new Date(fim).toISOString() : '',
    rotulo: text(x.rotulo, 60),
    incluirPromocionais: x.incluirPromocionais === true,
    escopo,
  };
}

// público: só o necessário para mostrar a faixa e o cronômetro
app.get(
  '/api/promocao',
  wrap(async (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const pr = await promoVigente();
    if (!pr) return res.json({ ativa: false, agora: Date.now() });
    res.json({ ativa: true, percentual: pr.percentual, fim: pr.fimMs, rotulo: pr.rotulo || '', agora: Date.now() });
  })
);
app.get(
  '/api/promocao/config',
  requireAdmin,
  wrap(async (_req, res) => {
    promoCache = { t: 0, dados: null };
    const d = await lerPromoBruta();
    const pr = await promoVigente();
    res.json({ config: d, vigente: Boolean(pr), agora: Date.now() });
  })
);
app.put(
  '/api/promocao/config',
  requireAdmin,
  wrap(async (req, res) => {
    const novo = limparPromo(req.body);
    await pool.query('UPDATE promocao_loja SET dados = $1::jsonb, updated_at = NOW() WHERE id = 1', [JSON.stringify(novo)]);
    promoCache = { t: 0, dados: null };
    const pr = await promoVigente();
    res.json({ config: novo, vigente: Boolean(pr), agora: Date.now() });
  })
);

async function lerConfig() {
  const { rows } = await pool.query('SELECT dados FROM config_loja WHERE id = 1');
  return { ...CONFIG_PADRAO, ...(rows[0] ? rows[0].dados : {}) };
}

app.get('/api/configuracoes', requireAdmin, wrap(async (_req, res) => res.json(await lerConfig())));

app.put(
  '/api/configuracoes',
  requireAdmin,
  wrap(async (req, res) => {
    const b = req.body || {};
    const atual = await lerConfig();
    const novo = { ...atual };
    const limites = { nome_loja: 60, subtitulo: 80, documento: 30, telefone: 30, endereco_loja: 200, pix_chave: 100, pix_titular: 80, mp_link: 300, logo_url: 300, rodape: 300 };
    for (const [campo, max] of Object.entries(limites)) {
      if (b[campo] !== undefined) novo[campo] = text(b[campo], max);
    }
    if (!novo.nome_loja) throw new ValidationError('Informe o nome da loja.');
    if (novo.mp_link && !/^(https:\/\/|link\.mercadopago)/i.test(novo.mp_link)) {
      throw new ValidationError('O link do Mercado Pago deve começar com https://');
    }
    if (novo.logo_url && !/^\/media\/(marcas|produtos|sobre)\/[A-Za-z0-9._-]+\.webp$/.test(novo.logo_url)) {
      throw new ValidationError('Logo inválida. Envie a imagem pelo botão de upload.');
    }
    await pool.query('UPDATE config_loja SET dados = $1::jsonb, updated_at = NOW() WHERE id = 1', [JSON.stringify(novo)]);
    res.json(novo);
  })
);

// ---------- RECIBO EM PDF ----------
async function carregarLogo(cfg) {
  // 1) arquivo da marca (public/img/nimari-logo.png, fundo transparente)
  try {
    const buf = await fsp.readFile(path.join(PUBLIC_ROOT, 'img', 'nimari-logo.png'));
    return await sharp(buf).resize({ width: 520, withoutEnlargement: true }).png().toBuffer();
  } catch (_) { /* segue para a logo enviada em Configurações */ }
  // 2) logo enviada em Configurações
  const m = String(cfg.logo_url || '').match(/^\/media\/([a-z0-9_-]+)\/([A-Za-z0-9._-]+\.webp)$/i);
  if (!m || !r2Client || !R2_BUCKET_NAME) return null;
  try {
    const obj = await r2Client.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: `${m[1]}/${m[2]}` }));
    const buf = Buffer.from(await obj.Body.transformToByteArray());
    return await sharp(buf).resize({ height: 160, withoutEnlargement: true }).png().toBuffer();
  } catch (err) {
    console.warn('[recibo] logo indisponível:', err.message);
    return null;
  }
}

const slugArquivo = (s) =>
  String(s || 'cliente').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'cliente';

const ORIGEM_ROTULO = { site: 'Site', whatsapp: 'WhatsApp', instagram: 'Instagram', presencial: 'Presencial', outro: 'Outro' };

// Recibo: um só tipo de letra (Helvetica), uma escala de tamanhos (7 / 9 / 18),
// preto + cinza, e o vermelho do coração da marca só onde há saldo a receber.
function gerarReciboPdf(venda, cfg, logoBuf) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4', margin: 0, bufferPages: true,
      info: { Title: `Pedido ${venda.numero}`, Author: cfg.nome_loja, Subject: `Recibo de pedido ${venda.numero} - ${venda.cliente_nome}` },
    });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const L = 48, W = 499, R = L + W, TOP = 48, LIMITE = 764;
    const INK = '#1A1A1A', MUTED = '#6E6E6E', LINE = '#DADADA', RED = '#D8372F';
    const REG = 'Helvetica', BOLD = 'Helvetica-Bold';
    let y = TOP;

    // ── primitivas (tudo passa por aqui, para manter o padrão) ──
    const rotulo = (t, x, yy, w, align = 'left', cor = MUTED) =>
      doc.font(BOLD).fontSize(7).fillColor(cor).text(String(t).toUpperCase(), x, yy, { width: w, align, characterSpacing: 0.7, lineBreak: false });
    const texto = (t, x, yy, w, { align = 'left', bold = false, cor = INK, size = 9 } = {}) =>
      doc.font(bold ? BOLD : REG).fontSize(size).fillColor(cor).text(String(t), x, yy, { width: w, align });
    const altura = (t, w, bold = false, size = 9) => { doc.font(bold ? BOLD : REG).fontSize(size); return doc.heightOfString(String(t), { width: w }); };
    const fio = (yy, cor = LINE, esp = 0.5, x1 = L, x2 = R) => doc.moveTo(x1, yy).lineTo(x2, yy).lineWidth(esp).strokeColor(cor).stroke();
    const novaPagina = () => {
      doc.addPage(); y = TOP;
      rotulo(`${cfg.nome_loja} · Pedido Nº ${venda.numero} (continuação)`, L, y, W);
      y += 24;
    };
    const cabe = (h, aoQuebrar) => { if (y + h > LIMITE) { novaPagina(); if (aoQuebrar) aoQuebrar(); } };

    // ── cabeçalho: logo à esquerda, número à direita ──
    let logoOk = false;
    if (logoBuf) {
      try { doc.image(logoBuf, L, y - 2, { width: 124 }); logoOk = true; } catch (_) { logoOk = false; }
    }
    if (!logoOk) doc.font(BOLD).fontSize(18).fillColor(INK).text(String(cfg.nome_loja).toUpperCase(), L, y, { characterSpacing: 4, lineBreak: false });
    rotulo('Pedido', L, y, W, 'right');
    doc.font(BOLD).fontSize(18).fillColor(INK).text(`Nº ${venda.numero}`, L, y + 10, { width: W, align: 'right', lineBreak: false });
    y += 46;
    fio(y, INK, 1);
    y += 18;

    // ── dados do pedido (rótulo em cima, valor embaixo) ──
    const colCli = { x: L, w: 262 }, colA = { x: L + 290, w: 92 }, colB = { x: L + 400, w: 99 };
    const par = (col, yy, r, v, cor = INK) => { rotulo(r, col.x, yy, col.w); texto(v, col.x, yy + 11, col.w, { bold: true, cor }); };

    rotulo('Cliente', colCli.x, y, colCli.w);
    texto(venda.cliente_nome, colCli.x, y + 11, colCli.w, { bold: true });
    let yc = y + 11 + altura(venda.cliente_nome, colCli.w, true) + 3;
    const zap = venda.cliente_whatsapp ? venda.cliente_whatsapp.replace(/^55(\d{2})(\d{4,5})(\d{4})$/, '($1) $2-$3') : '';
    for (const linha of [zap && `WhatsApp ${zap}`, venda.cliente_endereco].filter(Boolean)) {
      texto(linha, colCli.x, yc, colCli.w, { cor: MUTED });
      yc += altura(linha, colCli.w) + 2;
    }

    const sit = {
      paga: ['Paga', INK], parcial: ['Pagamento parcial', INK], pendente: ['Pendente', RED], cancelada: ['Cancelada', MUTED],
    }[venda.situacao] || ['', INK];
    par(colA, y, 'Data', fmtDataBR(venda.data_venda));
    par(colB, y, 'Situação', sit[0], sit[1]);
    let y2 = y + 34;
    if (venda.vencimento && venda.saldo > 0 && venda.situacao !== 'cancelada') { par(colA, y2, 'Vencimento', fmtDataBR(venda.vencimento)); }
    if (venda.origem) par(colB, y2, 'Origem', ORIGEM_ROTULO[venda.origem] || venda.origem);
    const temLinha2 = (venda.vencimento && venda.saldo > 0 && venda.situacao !== 'cancelada') || venda.origem;
    y = Math.max(yc, temLinha2 ? y2 + 24 : y + 24) + 18;

    // ── itens ──
    const colI = (() => { // # | produto | qtd | un | unitário | subtotal
      const w = [22, 251, 36, 30, 76, 84]; let x = L; return w.map((ww) => { const c = { x, w: ww }; x += ww; return c; });
    })();
    const cabecalho = (titulos, cols, aligns) => {
      titulos.forEach((t, i) => rotulo(t, cols[i].x + (aligns[i] === 'left' ? 0 : 0), y + 1, cols[i].w - (aligns[i] === 'right' ? 0 : 0), aligns[i]));
      y += 14;
      fio(y, INK, 0.9);
      y += 1;
    };
    const titI = ['#', 'Produto', 'Qtd', 'Un', 'Unit.', 'Subtotal'];
    const alI = ['left', 'left', 'right', 'center', 'right', 'right'];
    cabecalho(titI, colI, alI);
    venda.itens.forEach((it, idx) => {
      const sub = it.variacao ? String(it.variacao).replace(/,\s*/g, ' · ') : '';
      const h = altura(it.nome, colI[1].w - 8) + (sub ? altura(sub, colI[1].w - 8) + 1 : 0) + 14;
      cabe(h + 2, () => cabecalho(titI, colI, alI));
      const ty = y + 7;
      texto(String(idx + 1).padStart(2, '0'), colI[0].x, ty, colI[0].w, { cor: MUTED });
      texto(it.nome, colI[1].x, ty, colI[1].w - 8);
      if (sub) texto(sub, colI[1].x, ty + altura(it.nome, colI[1].w - 8) + 1, colI[1].w - 8, { cor: MUTED });
      texto(String(it.qty), colI[2].x, ty, colI[2].w, { align: 'right' });
      texto('Und', colI[3].x, ty, colI[3].w, { align: 'center', cor: MUTED });
      texto(fmtBRL(it.preco), colI[4].x, ty, colI[4].w, { align: 'right' });
      texto(fmtBRL(it.subtotal), colI[5].x, ty, colI[5].w, { align: 'right' });
      y += h;
      fio(y);
    });
    y += 20;

    // ── forma de pagamento (esq.) e totais (dir.) lado a lado ──
    const totais = [['Subtotal', fmtBRL(venda.subtotal)]];
    if (venda.desconto > 0) totais.push(['Desconto', `- ${fmtBRL(venda.desconto)}`]);
    if (venda.taxa_entrega > 0) totais.push(['Entrega', fmtBRL(venda.taxa_entrega)]);
    const BX = L + 269, BW = W - 269;
    const alturaTotais = totais.length * 18 + 2 + 20 + 18 + 12 + 40;
    cabe(alturaTotais);
    const y0 = y;

    // esquerda
    let yl = y0;
    const formas = [];
    if (cfg.pix_chave) formas.push(['Chave Pix', cfg.pix_chave]);
    if (cfg.pix_titular) formas.push(['Titular', cfg.pix_titular]);
    if (cfg.mp_link) formas.push(['Mercado Pago', cfg.mp_link]);
    if (formas.length) {
      rotulo('Forma de pagamento', L, yl, 240); yl += 13;
      for (const [r, v] of formas) {
        texto(r, L, yl, 70, { cor: MUTED });
        texto(v, L + 74, yl, 166);
        yl += Math.max(altura(v, 166), 12) + 4;
      }
    }

    // direita
    let yr = y0;
    for (const [r, v] of totais) { texto(r, BX, yr, 120, { cor: MUTED }); texto(v, BX + 100, yr, BW - 100, { align: 'right' }); yr += 18; }
    fio(yr - 2, INK, 0.9, BX, R); yr += 4;
    texto('Total da venda', BX, yr, 120, { bold: true }); texto(fmtBRL(venda.total), BX + 100, yr, BW - 100, { bold: true, align: 'right' }); yr += 18;
    texto('Pago', BX, yr, 120, { cor: MUTED }); texto(fmtBRL(venda.pago), BX + 100, yr, BW - 100, { align: 'right' }); yr += 22;

    // faixa do saldo: preta, com a "risca" vermelha da marca quando há valor a receber
    const aberta = venda.situacao !== 'cancelada' && venda.saldo > 0;
    if (venda.situacao === 'cancelada') {
      doc.rect(BX, yr, BW, 38).lineWidth(0.9).strokeColor(MUTED).stroke();
      rotulo('Venda cancelada', BX + 14, yr + 15, BW - 28, 'left', MUTED);
    } else {
      doc.rect(BX, yr, BW, 38).fill(INK);
      if (aberta) doc.rect(BX, yr, 3, 38).fill(RED);
      rotulo(aberta ? 'Saldo restante' : 'Quitado', BX + 14, yr + 15, 110, 'left', '#FFFFFF');
      doc.font(BOLD).fontSize(18).fillColor('#FFFFFF').text(fmtBRL(venda.saldo), BX + 100, yr + 10, { width: BW - 114, align: 'right', lineBreak: false });
    }
    yr += 38;
    y = Math.max(yl, yr) + 26;

    // ── histórico de pagamentos ──
    cabe(70);
    rotulo('Histórico de pagamentos', L, y, W); y += 14;
    const pagamentos = venda.pagamentos || [];
    if (!pagamentos.length) {
      texto('Nenhum pagamento registrado.', L, y, W, { cor: MUTED }); y += 22;
    } else {
      const colP = [{ x: L, w: 90 }, { x: L + 90, w: 130 }, { x: L + 220, w: 175 }, { x: L + 395, w: 104 }];
      const titP = ['Data', 'Meio', 'Observação', 'Valor'];
      const alP = ['left', 'left', 'left', 'right'];
      cabecalho(titP, colP, alP);
      for (const p of pagamentos) {
        cabe(26, () => cabecalho(titP, colP, alP));
        const cor = p.estornado ? MUTED : INK;
        const obs = [p.estornado ? 'Estornado' : '', p.observacao].filter(Boolean).join(' · ');
        const h = Math.max(altura(obs || ' ', colP[2].w - 8), 9) + 14;
        texto(fmtDataBR(p.data), colP[0].x, y + 7, colP[0].w, { cor });
        texto(p.meio, colP[1].x, y + 7, colP[1].w - 8, { cor });
        texto(obs, colP[2].x, y + 7, colP[2].w - 8, { cor: MUTED });
        texto(fmtBRL(p.valor), colP[3].x, y + 7, colP[3].w, { align: 'right', cor });
        if (p.estornado) fio(y + 11.5, MUTED, 0.5, colP[3].x + colP[3].w - doc.widthOfString(fmtBRL(p.valor)), R);
        y += h; fio(y);
      }
      y += 12;
    }

    // ── observações (só quando houver) ──
    if (venda.observacoes) {
      const h = altura(venda.observacoes, W);
      cabe(h + 34);
      y += 10;
      rotulo('Observações', L, y, W); y += 13;
      texto(venda.observacoes, L, y, W);
      y += h + 14;
    }

    // ── assinaturas (no pé da página quando sobra espaço) ──
    cabe(80);
    y = Math.max(y + 36, 690);
    const wa = 220;
    fio(y, INK, 0.7, L, L + wa); fio(y, INK, 0.7, R - wa, R);
    rotulo('Cliente', L, y + 6, wa); rotulo('Vendedor', R - wa, y + 6, wa);
    if (cfg.rodape) texto(cfg.rodape, L, y + 34, W, { align: 'center', cor: MUTED });

    // ── rodapé em todas as páginas ──
    const gerado = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Fortaleza' });
    const ident = [cfg.nome_loja, cfg.subtitulo, cfg.documento, cfg.telefone].filter(Boolean).join('  ·  ');
    const paginas = doc.bufferedPageRange();
    for (let i = 0; i < paginas.count; i++) {
      doc.switchToPage(paginas.start + i);
      fio(800, LINE, 0.5);
      doc.font(REG).fontSize(7).fillColor(MUTED).text(ident, L, 808, { width: 340, lineBreak: false });
      doc.font(REG).fontSize(7).fillColor(MUTED).text(`Pedido ${venda.numero}  ·  Gerado em ${gerado}  ·  Página ${i + 1} de ${paginas.count}`, L + 240, 808, { width: W - 240, align: 'right', lineBreak: false });
    }
    doc.end();
  });
}

app.get(
  '/api/vendas/:id/recibo.pdf',
  requireAdmin,
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
    const venda = await carregarVenda(pool, id);
    if (!venda) return res.status(404).json({ error: 'Venda não encontrada.' });
    const cfg = await lerConfig();
    const pdf = await gerarReciboPdf(venda, cfg, await carregarLogo(cfg));
    const nome = `pedido_${slugArquivo(venda.cliente_nome)}__${venda.data_venda}.pdf`;
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${nome}"`,
      'Content-Length': String(pdf.length),
      'Cache-Control': 'no-store',
      'X-Filename': nome,
    });
    res.send(pdf);
  })
);

// ---------- RECIBO PARA O CLIENTE (link público assinado) + MENSAGENS DE WHATSAPP ----------
// O link não exige login, mas só funciona com a assinatura gerada aqui: não dá para adivinhar o de outra venda.
const assinaturaRecibo = (id) => crypto.createHmac('sha256', JWT_SECRET).update(`recibo:${id}`).digest('base64url').slice(0, 24);
const tokenRecibo = (id) => `${id}.${assinaturaRecibo(id)}`;
const urlRecibo = (req, id) => `${baseUrl(req)}/r/${tokenRecibo(id)}`;

const primeiroNome = (n) => {
  const p = String(n || '').trim().split(/\s+/)[0] || '';
  return p ? p.charAt(0).toUpperCase() + p.slice(1).toLowerCase() : '';
};
const brlTxt = (n) => `R$ ${Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const diaMes = (d) => { const [, m, dd] = String(d).slice(0, 10).split('-'); return `${dd}/${m}`; };

function mensagemWhats(venda, cfg, tipo, url) {
  const nome = primeiroNome(venda.cliente_nome);
  const loja = cfg.nome_loja || 'nossa loja';
  const L = [];
  if (tipo === 'cobranca') {
    const venceu = venda.vencimento && venda.vencida;
    L.push(`Olá, ${nome}! Tudo bem?`);
    L.push('');
    L.push(
      `Passando para lembrar do saldo de ${brlTxt(venda.saldo)} do seu pedido nº ${venda.numero} na ${loja}` +
        (venda.vencimento ? (venceu ? `, que venceu em ${diaMes(venda.vencimento)}.` : `, com vencimento em ${diaMes(venda.vencimento)}.`) : '.')
    );
    const pg = [];
    if (cfg.pix_chave) pg.push(`Pix: ${cfg.pix_chave}${cfg.pix_titular ? ` (${cfg.pix_titular})` : ''}`);
    if (cfg.mp_link) pg.push(`Cartão/Mercado Pago: ${cfg.mp_link}`);
    if (pg.length) { L.push(''); L.push('Para pagar:'); L.push(...pg); }
    L.push('');
    L.push(`Recibo com os detalhes: ${url}`);
    L.push('');
    L.push('Se você já pagou, me envie o comprovante para eu dar baixa. Agradeço desde já!');
  } else {
    L.push(`Olá, ${nome}! Segue o recibo do seu pedido nº ${venda.numero} na ${loja}.`);
    L.push('');
    L.push(`Total: ${brlTxt(venda.total)} · Pago: ${brlTxt(venda.pago)}` + (venda.saldo > 0 && venda.situacao !== 'cancelada' ? ` · Saldo: ${brlTxt(venda.saldo)}` : ''));
    if (venda.saldo <= 0 && venda.situacao !== 'cancelada') L.push('Pedido quitado.');
    L.push('');
    L.push(`Recibo em PDF: ${url}`);
    L.push('');
    L.push('Agradeço a preferência!');
  }
  return L.join('\n');
}

async function respostaMensagem(req, res, tipo) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'ID inválido.' });
  const venda = await carregarVenda(pool, id);
  if (!venda) return res.status(404).json({ error: 'Venda não encontrada.' });
  if (!venda.cliente_whatsapp) return res.status(400).json({ error: 'Este cliente não tem WhatsApp cadastrado.' });
  if (tipo === 'cobranca' && (venda.situacao === 'cancelada' || venda.saldo <= 0)) {
    return res.status(400).json({ error: 'Esta venda não tem saldo a receber.' });
  }
  const cfg = await lerConfig();
  const url = urlRecibo(req, id);
  let cobradoEm = venda.cobrado_em;
  if (tipo === 'cobranca') {
    const r = await pool.query('UPDATE pedidos_loja SET cobrado_em = NOW() WHERE id = $1 RETURNING cobrado_em', [id]);
    cobradoEm = r.rows[0].cobrado_em;
  }
  res.json({ whatsapp: venda.cliente_whatsapp, texto: mensagemWhats(venda, cfg, tipo, url), url, cobrado_em: cobradoEm });
}

app.get('/api/vendas/:id/mensagem-recibo', requireAdmin, wrap((req, res) => respostaMensagem(req, res, 'recibo')));
app.post('/api/vendas/:id/cobranca', requireAdmin, wrap((req, res) => respostaMensagem(req, res, 'cobranca')));

const reciboPublicoLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false });
app.get(
  '/r/:token',
  reciboPublicoLimiter,
  wrap(async (req, res) => {
    const m = String(req.params.token || '').match(/^(\d{1,9})\.([A-Za-z0-9_-]{24})$/);
    if (!m || !safeEqual(m[2], assinaturaRecibo(m[1]))) return res.status(404).send('Recibo não encontrado.');
    const venda = await carregarVenda(pool, Number(m[1]));
    if (!venda) return res.status(404).send('Recibo não encontrado.');
    const cfg = await lerConfig();
    const pdf = await gerarReciboPdf(venda, cfg, await carregarLogo(cfg));
    const nome = `pedido_${slugArquivo(venda.cliente_nome)}__${venda.data_venda}.pdf`;
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="${nome}"`,
      'Content-Length': String(pdf.length),
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    });
    res.send(pdf);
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

// ---- Subcategorias ----
app.get('/api/subcategorias', (_req, res) => {
  res.set('Cache-Control', 'no-cache');
  res.json(SUBCATS.map((x) => ({ categoria: x.categoria, codigo: x.codigo, nome: x.nome })));
});

app.get('/api/subcategorias-admin', requireAdmin, wrap(async (_req, res) => {
  const { rows } = await pool.query("SELECT subcategoria, COUNT(*)::int AS n FROM produtos WHERE subcategoria <> '' GROUP BY subcategoria");
  const qtd = Object.fromEntries(rows.map((r) => [r.subcategoria, r.n]));
  res.json(SUBCATS.map((x) => ({ ...x, qtd: qtd[x.codigo] || 0 })));
}));

app.post('/api/subcategorias-admin', requireAdmin, wrap(async (req, res) => {
  const categoria = String(req.body?.categoria || '');
  const nome = text(req.body?.nome, 60);
  if (!CATEGORIAS_FIXAS.includes(categoria)) throw new ValidationError('Categoria inválida.');
  if (!nome) throw new ValidationError('Informe o nome da subcategoria.');
  if (SUBCATS.some((x) => x.categoria === categoria && semAcento(x.nome) === semAcento(nome))) throw new ValidationError('Já existe uma subcategoria com esse nome nessa categoria.');
  const base = semAcento(nome).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'sub';
  let codigo = base, i = 2;
  while (SUBCATS.some((x) => x.codigo === codigo)) codigo = `${base}-${i++}`;
  const ordem = SUBCATS.reduce((m, x) => Math.max(m, x.ordem), 0) + 1;
  await pool.query('INSERT INTO subcategorias_loja (categoria, codigo, nome, ordem) VALUES ($1,$2,$3,$4)', [categoria, codigo, nome, ordem]);
  await carregarSubcats();
  res.status(201).json({ ok: true, codigo });
}));

app.put('/api/subcategorias-ordem', requireAdmin, wrap(async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter(Number.isInteger) : [];
  for (let i = 0; i < ids.length; i++) await pool.query('UPDATE subcategorias_loja SET ordem = $1 WHERE id = $2', [i, ids[i]]);
  await carregarSubcats();
  res.json({ ok: true });
}));

app.put('/api/subcategorias-admin/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const it = SUBCATS.find((x) => x.id === id);
  if (!it) return res.status(404).json({ error: 'Subcategoria não encontrada.' });
  const nome = text(req.body?.nome, 60);
  if (!nome) throw new ValidationError('Informe o nome da subcategoria.');
  if (SUBCATS.some((x) => x.id !== id && x.categoria === it.categoria && semAcento(x.nome) === semAcento(nome))) throw new ValidationError('Já existe uma subcategoria com esse nome nessa categoria.');
  await pool.query('UPDATE subcategorias_loja SET nome = $1 WHERE id = $2', [nome, id]);
  await carregarSubcats();
  res.json({ ok: true });
}));

// Excluir: se houver produtos, exige ?mover=<id da subcategoria destino> ou ?mover=nenhuma
app.delete('/api/subcategorias-admin/:id', requireAdmin, wrap(async (req, res) => {
  const id = Number(req.params.id);
  const it = SUBCATS.find((x) => x.id === id);
  if (!it) return res.status(404).json({ error: 'Subcategoria não encontrada.' });
  const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM produtos WHERE subcategoria = $1', [it.codigo]);
  const n = rows[0].n;
  const mover = String(req.query.mover || '');
  if (n > 0 && !mover) return res.status(409).json({ error: `Há ${n} produto(s) nesta subcategoria. Escolha para onde movê-los.`, qtd: n });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (n > 0) {
      if (mover === 'nenhuma') {
        await client.query("UPDATE produtos SET subcategoria = '' WHERE subcategoria = $1", [it.codigo]);
      } else {
        const dest = SUBCATS.find((x) => x.id === Number(mover) && x.id !== id);
        if (!dest) throw new ValidationError('Subcategoria de destino inválida.');
        await client.query('UPDATE produtos SET categoria = $1, subcategoria = $2 WHERE subcategoria = $3', [dest.categoria, dest.codigo, it.codigo]);
      }
    }
    await client.query('DELETE FROM subcategorias_loja WHERE id = $1', [id]);
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  await carregarSubcats();
  res.json({ ok: true, movidos: n });
}));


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

// ==========================================
// PÁGINA DE PRODUTO (renderizada no servidor para a prévia do WhatsApp e do Google)
// ==========================================
const slugify = (t) =>
  String(t || 'produto')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'produto';
const produtoPath = (p) => `/produto/${slugify(p.nome)}-${p.id}`;
const baseUrl = (req) => (process.env.SITE_URL ? String(process.env.SITE_URL).replace(/\/$/, '') : `${req.protocol}://${req.get('host')}`);
const absUrl = (req, u) => (/^https?:\/\//i.test(u) ? u : `${baseUrl(req)}${u.startsWith('/') ? '' : '/'}${u}`);
const escHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const jsonSeguro = (o) => JSON.stringify(o).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

const CAMPOS_PUBLICOS = 'id, sku, nome, descricao, categoria, subcategoria, marca, preco, preco_antigo, badge, imagem, imagens, wpp, mp_link, estoque, variacoes';
const produtoPublico = (r) => ({
  id: r.id,
  sku: r.sku,
  nome: r.nome,
  descricao: r.descricao || '',
  categoria: r.categoria,
  subcategoria: r.subcategoria || '',
  marca: r.marca || '',
  preco: Number(r.preco) || 0,
  precoAntigo: r.preco_antigo == null ? null : Number(r.preco_antigo),
  badge: r.badge || 'none',
  imagem: r.imagem || '',
  imagens: Array.isArray(r.imagens) ? r.imagens : [],
  wpp: String(r.wpp || '').replace(/\D/g, ''),
  mpLink: r.mp_link || '',
  estoque: r.estoque === null || r.estoque === undefined ? null : Number(r.estoque),
  variacoes: Array.isArray(r.variacoes) ? r.variacoes : [],
  esgotado: r.badge === 'esgotado' || (r.estoque !== null && r.estoque !== undefined && Number(r.estoque) <= 0),
  url: produtoPath(r),
});

async function buscarProdutoPublico(ident) {
  const txt = String(ident || '').trim();
  if (!txt || txt.length > 120) return null;
  const m = txt.match(/(?:^|-)(\d+)$/);
  if (m) {
    const r = await pool.query(`SELECT ${CAMPOS_PUBLICOS} FROM produtos WHERE ativo = TRUE AND id = $1`, [Number(m[1])]);
    if (r.rows.length) return r.rows[0];
  }
  const r2 = await pool.query(`SELECT ${CAMPOS_PUBLICOS} FROM produtos WHERE ativo = TRUE AND UPPER(sku) = UPPER($1)`, [txt]);
  return r2.rows[0] || null;
}

function paginaNaoEncontrada(res) {
  res
    .status(404)
    .set('Content-Type', 'text/html; charset=utf-8')
    .send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Produto não encontrado · NIMARI</title>
<style>body{font-family:Jost,system-ui,sans-serif;background:#FFFAF8;color:#2D2D2D;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px}h1{font-family:Georgia,serif;letter-spacing:.3em;font-size:1.6rem}a{display:inline-block;margin-top:18px;padding:12px 26px;background:#2D2D2D;color:#fff;text-decoration:none;letter-spacing:.1em;text-transform:uppercase;font-size:.8rem}</style></head>
<body><div><h1>NIMARI</h1><p>Esse produto não está mais disponível.</p><a href="/">Ver a vitrine</a></div></body></html>`);
}

app.get(
  '/produto/:ident',
  wrap(async (req, res) => {
    const row = await buscarProdutoPublico(req.params.ident);
    if (!row) return paginaNaoEncontrada(res);
    const promoVig = await promoVigente();
    const promoAp = aplicarPromo(row, promoVig);
    const p = produtoPublico(promoAp.row);
    if (promoAp.pct) p.promoPct = promoAp.pct;
    if (req.params.ident !== p.url.split('/').pop()) return res.redirect(301, p.url); // link antigo (código) → link bonito

    // Relacionados: mesma subcategoria > mesma marca > mesma categoria, preço parecido; ignora esgotados
    const rel = await pool.query(
      `SELECT ${CAMPOS_PUBLICOS} FROM produtos
        WHERE ativo = TRUE AND id <> $1 AND COALESCE(badge,'') <> 'esgotado'
          AND (estoque IS NULL OR estoque > 0)
        ORDER BY ( (CASE WHEN subcategoria <> '' AND subcategoria = $3 THEN 4 ELSE 0 END)
                 + (CASE WHEN $4 <> '' AND LOWER(marca) = LOWER($4) THEN 2 ELSE 0 END)
                 + (CASE WHEN categoria = $2 THEN 1 ELSE 0 END) ) DESC,
                 ABS(preco - $5) ASC, id DESC
        LIMIT 8`,
      [p.id, row.categoria, row.subcategoria || '', row.marca || '', Number(row.preco) || 0]
    );
    const relacionados = rel.rows.map((r) => produtoPublico(aplicarPromo(r, promoVig).row)).map((x) => ({
      id: x.id, nome: x.nome, preco: x.preco, precoAntigo: x.precoAntigo, imagem: x.imagem, url: x.url, esgotado: x.esgotado, badge: x.badge,
    }));

    const url = absUrl(req, p.url);
    const img = absUrl(req, `/og/${p.id}.jpg`);
    const wa = ehWhatsApp(req);
    const imgMeta = wa ? absUrl(req, `/og/${p.id}.jpg?wa=1`) : img;
    const imgAlt = wa ? OG_WA_ALTURA : 630;
    const precoTxt = fmtBRL(p.preco);
    const desc = (p.descricao || `${p.nome} na NIMARI — cosméticos e moda íntima.`).replace(/\s+/g, ' ').slice(0, 180);
    const titulo = `${p.nome} · ${precoTxt} · NIMARI`;
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: p.nome,
      sku: p.sku,
      description: desc,
      image: [img],
      ...(p.marca ? { brand: { '@type': 'Brand', name: p.marca } } : {}),
      offers: {
        '@type': 'Offer',
        url,
        priceCurrency: 'BRL',
        price: p.preco.toFixed(2),
        availability: p.esgotado ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock',
      },
    };
    const meta = `
<title>${escHtml(titulo)}</title>
<meta name="description" content="${escHtml(desc)}">
<link rel="canonical" href="${escHtml(url)}">
<meta property="og:type" content="product">
<meta property="og:site_name" content="NIMARI">
<meta property="og:locale" content="pt_BR">
<meta property="og:title" content="${escHtml(`${p.nome} · ${precoTxt}`)}">
<meta property="og:description" content="${escHtml(desc)}">
<meta property="og:url" content="${escHtml(url)}">
<meta property="og:image" content="${escHtml(imgMeta)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="${imgAlt}">
<meta property="product:price:amount" content="${p.preco.toFixed(2)}">
<meta property="product:price:currency" content="BRL">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${jsonSeguro(ld)}</script>`;

    let html;
    try {
      html = await fsp.readFile(path.join(PUBLIC_ROOT, 'produto.html'), 'utf8');
    } catch {
      return res.status(500).send('Página de produto indisponível.');
    }
    html = html
      .replace('<!--META-->', () => meta)
      .replace('<!--DATA-->', () => `<script type="application/json" id="dadosProduto">${jsonSeguro({ produto: p, relacionados, url, wppLoja: process.env.WPP_NUMBER || '5598985631126' })}</script>`);
    res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', Vary: 'User-Agent' }).send(html);
  })
);

// Imagem de prévia (JPEG) para WhatsApp/Instagram/Facebook — o WhatsApp lida melhor com JPEG do que com WebP.
// Padrão: 1200x630 (formato horizontal que todas as redes aceitam).
// Versão "wa=1": mais alta (1200 x OG_WA_ALTURA), usada só quando quem busca a prévia é o WhatsApp,
// para o produto aparecer maior no status e na conversa. As outras redes continuam com a versão padrão.
const OG_WA_ALTURA = Math.min(1200, Math.max(630, Number(process.env.OG_WA_ALTURA) || 900));
const ehWhatsApp = (req) => /whatsapp/i.test(String(req.get('user-agent') || ''));

async function comporOg(buf, whatsapp) {
  const JPEG = { quality: 82, mozjpeg: true };
  if (!whatsapp) {
    return sharp(buf).resize(1200, 630, { fit: 'contain', background: '#FFFAF8' }).jpeg(JPEG).toBuffer();
  }
  const alt = OG_WA_ALTURA;
  // fundo: a própria foto ampliada e desfocada; frente: a foto inteira, sem cortes, no maior tamanho possível
  const fundo = await sharp(buf).resize(1200, alt, { fit: 'cover' }).blur(28).toBuffer();
  const frente = await sharp(buf).resize(1200, alt, { fit: 'inside' }).toBuffer();
  return sharp(fundo).composite([{ input: frente, gravity: 'center' }]).jpeg(JPEG).toBuffer();
}

const ogCache = new Map();
app.get(
  '/og/:id.jpg',
  wrap(async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(404).end();
    const whatsapp = req.query.wa === '1';
    const logo = () => res.sendFile(path.join(PUBLIC_ROOT, 'img', 'og-nimari.jpg'));
    const r = await pool.query('SELECT imagem, imagens FROM produtos WHERE ativo = TRUE AND id = $1', [id]);
    if (!r.rows.length) return res.status(404).end();
    const origem = r.rows[0].imagem || (Array.isArray(r.rows[0].imagens) ? r.rows[0].imagens[0] : '');
    const m = String(origem || '').match(/^\/media\/([A-Za-z0-9_-]+)\/([A-Za-z0-9._-]+\.webp)$/);
    if (!m || !PASTAS.has(m[1]) || !r2Client || !R2_BUCKET_NAME) return logo();

    const chave = `${m[1]}/${m[2]}${whatsapp ? `#wa${OG_WA_ALTURA}` : ''}`;
    let jpg = ogCache.get(chave);
    if (!jpg) {
      try {
        const obj = await r2Client.send(new GetObjectCommand({ Bucket: R2_BUCKET_NAME, Key: `${m[1]}/${m[2]}` }));
        const chunks = [];
        for await (const c of obj.Body) chunks.push(c);
        jpg = await comporOg(Buffer.concat(chunks), whatsapp);
        if (ogCache.size >= 150) ogCache.delete(ogCache.keys().next().value);
        ogCache.set(chave, jpg);
      } catch (err) {
        console.error('[og] falha ao gerar prévia:', err.message);
        return logo();
      }
    }
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' }).send(jpg);
  })
);

app.get(
  '/sitemap.xml',
  wrap(async (req, res) => {
    const base = baseUrl(req);
    const { rows } = await pool.query('SELECT id, nome, updated_at FROM produtos WHERE ativo = TRUE ORDER BY id DESC LIMIT 2000');
    const urls = [`<url><loc>${base}/</loc></url>`, `<url><loc>${base}/privacidade</loc></url>`].concat(
      rows.map((r) => `<url><loc>${escHtml(base + produtoPath(r))}</loc>${r.updated_at ? `<lastmod>${new Date(r.updated_at).toISOString().slice(0, 10)}</lastmod>` : ''}</url>`)
    );
    res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>`);
  })
);

app.get('/privacidade', (_req, res) => res.sendFile(path.join(PUBLIC_ROOT, 'privacidade.html')));

app.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /api/\nDisallow: /r/\nAllow: /\n\nSitemap: ${baseUrl(req)}/sitemap.xml\n`);
});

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
