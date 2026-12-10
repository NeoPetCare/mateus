import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
import pg from 'pg';
import { createNotifier } from './notify.js';
import { configWarnings } from './config.js';

const scrypt = promisify(scryptCallback);
const { Pool } = pg;
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.join(rootDir, 'html site');
const port = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
// Endereço público do site, sem barra no final. Vai nos links de confirmação e de troca de senha.
const publicUrl = (process.env.PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, '');
// Cookie de sessão só com Secure quando o site é https (produção ou PUBLIC_URL https).
const secureCookies = isProduction || publicUrl.startsWith('https://');
// Atrás de proxy reverso (Nginx, Render, Railway...) ligue TRUST_PROXY=true para enxergar o IP real do visitante.
const trustProxy = process.env.TRUST_PROXY === 'true';
const publicCity = process.env.PUBLIC_CITY || 'Três Marias, MG';
const pix = {
  key: (process.env.PIX_KEY || '').trim(),
  receiverName: (process.env.PIX_RECEIVER_NAME || '').trim(),
  city: (process.env.PIX_CITY || 'Tres Marias').trim()
};
const pixEnabled = Boolean(pix.key && pix.receiverName);
// Avisos por e-mail para a moderação (SMTP_HOST e NOTIFY_EMAIL no .env). Desligado quando não configurado.
const notifier = createNotifier({ log: console });
const brl = (cents) => (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }).replace(/ /g, ' ');

const SESSION_MS = 86_400_000;
const useDatabaseSsl = process.env.DATABASE_SSL === 'true';
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DATABASE_POOL_MAX || 10),
  // DATABASE_SSL=true liga SSL com verificação de certificado; DATABASE_SSL_INSECURE=true só para bancos com certificado próprio.
  ssl: useDatabaseSsl ? { rejectUnauthorized: process.env.DATABASE_SSL_INSECURE !== 'true' } : undefined
});
// Sem este listener, uma conexão ociosa derrubada (reinício do Postgres, por exemplo) encerrava o processo inteiro.
pool.on('error', (error) => logThrottled('pool', `Conexão com o PostgreSQL perdida: ${error.message}`));

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

const lastLogAt = new Map();
function logThrottled(key, message, everyMs = 30_000) {
  const now = Date.now();
  if (now - (lastLogAt.get(key) || 0) < everyMs) return;
  lastLogAt.set(key, now);
  console.warn(message);
}

// ---------------------------------------------------------------------------
// Respostas e cabeçalhos
// ---------------------------------------------------------------------------

function securityHeaders() {
  const headers = {
    'Content-Security-Policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; img-src 'self' https://images.unsplash.com data:; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
  };
  if (isProduction) headers['Strict-Transport-Security'] = 'max-age=15552000';
  return headers;
}

function json(res, status, body, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...securityHeaders(),
    ...extraHeaders
  });
  res.end(JSON.stringify(body));
}

const reply = (status, body, headers = {}) => ({ status, body, headers });

// Só falhas de CONEXÃO viram 503 ("tente de novo"). Senha errada, banco inexistente ou tabela ausente são erros de
// configuração ou de schema: caem no 500 com log completo, para não esconder o problema real atrás de um 503 genérico.
const DB_UNAVAILABLE_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', '57P01', '57P03']);

function sendError(res, error) {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof HttpError) {
    json(res, error.status, { error: error.message }, error.headers);
    return;
  }
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === '23505') return json(res, 409, { error: 'Este registro já existe.' });
  if (code === '23503') return json(res, 409, { error: 'Este registro está ligado a outros dados.' });
  if (code.startsWith('22') || code === '23514' || code === '23502') return json(res, 400, { error: 'Algum campo tem um valor inválido.' });
  const message = String(error?.message || '');
  if (DB_UNAVAILABLE_CODES.has(code) || code.startsWith('08') || /Connection terminated|timeout exceeded when trying to connect|ECONNREFUSED/.test(message)) {
    logThrottled('db-unavailable', `Banco de dados indisponível: ${message || code}`);
    return json(res, 503, { error: 'O servidor está temporariamente indisponível. Tente novamente em instantes.' });
  }
  console.error(error);
  json(res, 500, { error: 'Erro interno do servidor.' });
}

// ---------------------------------------------------------------------------
// Validação
// ---------------------------------------------------------------------------

function cleanText(value, maxLength = 500) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function validEmail(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
}

// Valor em centavos: de R$ 5,00 a R$ 5.000,00. O doador pode escolher qualquer valor nessa faixa.
function validDonationAmount(value) {
  const amount = Number(value);
  return Number.isInteger(amount) && amount >= 500 && amount <= 500_000;
}

// Categorias aceitas na WikiPet. O painel (admin.js) e o site (script.js) têm os rótulos em português.
const WIKI_CATEGORIES = ['saude', 'cuidados', 'adocao', 'direitos'];

function readText(body, key, label, { min = 1, max = 200, multiline = false } = {}) {
  const raw = typeof body[key] === 'string' ? body[key] : '';
  const controlChars = multiline ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g;
  const value = raw.replace(controlChars, ' ').trim();
  if (value.length < min) throw new HttpError(400, min <= 1 ? `Preencha o campo "${label}".` : `O campo "${label}" precisa ter pelo menos ${min} caracteres.`);
  if (value.length > max) throw new HttpError(400, `O campo "${label}" pode ter no máximo ${max} caracteres.`);
  return value;
}

function readOptionalText(body, key, label, max) {
  const raw = typeof body[key] === 'string' ? body[key].replace(/[\u0000-\u001F\u007F]/g, ' ').trim() : '';
  if (!raw) return null;
  if (raw.length > max) throw new HttpError(400, `O campo "${label}" pode ter no máximo ${max} caracteres.`);
  return raw;
}

function readChoice(body, key, label, options) {
  const value = typeof body[key] === 'string' ? body[key] : '';
  if (!options.includes(value)) throw new HttpError(400, `Escolha uma opção válida em "${label}".`);
  return value;
}

function readOptionalChoice(body, key, label, options) {
  const value = typeof body[key] === 'string' ? body[key] : '';
  if (!value) return null;
  return readChoice(body, key, label, options);
}

// ---------------------------------------------------------------------------
// Listas paginadas e filtros (Fase 6)
// ---------------------------------------------------------------------------
// pagina começa em 1. tamanho tem padrão 12 e teto 50 (acima disso vira 50).
// Zero, negativo ou texto no lugar de número responde 400. Filtro ausente ou vazio é ignorado.
// Filtro com valor fora do combinado responde 400.
const PAGE_SIZE_DEFAULT = 12;
const PAGE_SIZE_MAX = 50;
const FILTER_TEXT_MAX = 100;

function readWholeParam(url, key, min, max) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === '') return null;
  if (!/^\d+$/.test(raw.trim())) throw new HttpError(400, `O parâmetro "${key}" precisa ser um número inteiro.`);
  const value = Number(raw.trim());
  if (value < min || value > max) throw new HttpError(400, `O parâmetro "${key}" precisa estar entre ${min} e ${max}.`);
  return value;
}

function readPage(url) {
  const pagina = readWholeParam(url, 'pagina', 1, 100_000) ?? 1;
  const tamanho = Math.min(PAGE_SIZE_MAX, readWholeParam(url, 'tamanho', 1, 1_000_000) ?? PAGE_SIZE_DEFAULT);
  return { pagina, tamanho, offset: (pagina - 1) * tamanho };
}

// Texto livre do filtro (busca). Nulo quando ausente ou só espaços.
function readFilterText(url, key) {
  const raw = url.searchParams.get(key);
  if (raw === null) return null;
  const value = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (!value) return null;
  if (value.length > FILTER_TEXT_MAX) throw new HttpError(400, `O filtro "${key}" pode ter no máximo ${FILTER_TEXT_MAX} caracteres.`);
  return value;
}

// Texto digitado vira "contém". %, _ e \ são tratados como letra comum (o escape padrão do LIKE é a barra invertida).
function containsPattern(value) {
  return value === null ? null : `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

function readFilterChoice(url, key, options) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === '') return null;
  if (!options.includes(raw)) throw new HttpError(400, `Valor inválido no filtro "${key}".`);
  return raw;
}

function readFilterDate(url, key) {
  const raw = url.searchParams.get(key);
  if (raw === null || raw.trim() === '') return null;
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
    throw new HttpError(400, `O filtro "${key}" precisa ser uma data no formato AAAA-MM-DD.`);
  }
  return raw;
}

// Monta o WHERE com parâmetros numerados. Valor nulo (filtro ausente) não entra na consulta.
// Os trechos de SQL vêm do código; a requisição só fornece valores.
function sqlFilters(fixed = []) {
  const where = [...fixed];
  const params = [];
  return {
    where,
    params,
    add(build, value) {
      if (value === null || value === undefined) return this;
      params.push(value);
      where.push(build(params.length));
      return this;
    }
  };
}

// Conta o total e busca só a página pedida. "from", "select" e "order" vêm do código, nunca da requisição.
async function listPage({ from, select, where = [], params = [], order, page }) {
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const [{ total }] = await query(`SELECT COUNT(*)::int AS total FROM ${from} ${whereSql}`, params);
  const rows = await query(
    `SELECT ${select} FROM ${from} ${whereSql} ORDER BY ${order} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, page.tamanho, page.offset]
  );
  return { rows, pagina: page.pagina, tamanho: page.tamanho, total, hasMore: page.offset + rows.length < total };
}

// Só recursos da lista valem. Sem isso, um nome como "constructor" passaria no objeto e daria erro 500.
function lookup(table, key) {
  return Object.hasOwn(table, key) ? table[key] : null;
}

function readEmail(body, key = 'email') {
  const email = cleanText(body[key], 254).toLowerCase();
  if (!validEmail(email)) throw new HttpError(400, 'Informe um e-mail válido.');
  return email;
}

// Guarda só dígitos, sempre com o código do país (55): serve direto em links wa.me.
function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  const local = digits.startsWith('55') && digits.length >= 12 ? digits.slice(2) : digits;
  if (local.length < 10 || local.length > 11) return null;
  return `55${local}`;
}

function readPhone(body, key = 'phone') {
  const phone = normalizePhone(body[key]);
  if (!phone) throw new HttpError(400, 'Informe um telefone com DDD, por exemplo (38) 99999-0000.');
  return phone;
}

function readReportDate(body) {
  const value = cleanText(body.date, 10);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new HttpError(400, 'Informe uma data válida.');
  const tomorrow = Date.now() + 86_400_000;
  if (parsed.getTime() > tomorrow || parsed.getFullYear() < 2020) throw new HttpError(400, 'A data precisa ser de hoje ou de um dia passado.');
  return value;
}

// Campo escondido no formulário: pessoas não o veem, robôs preenchem. Se vier preenchido, finge sucesso e descarta.
function isSpam(body) {
  return typeof body.website === 'string' && body.website.trim() !== '';
}

const PET_SPECIES = ['cao', 'gato', 'outro'];
const PET_SEX = ['macho', 'femea'];
const PET_SIZES = ['pequeno', 'medio', 'grande'];
// Faixa de idade para o filtro da lista (Fase 6). O cadastro escolhe; o site só filtra.
const PET_AGE_BANDS = ['filhote', 'jovem', 'adulto', 'idoso'];
const PET_STATUSES = ['disponivel', 'reservado', 'adotado', 'oculto'];
const REPORT_ANIMALS = ['Cachorro', 'Gato', 'Outro'];
// Triagem do pedido de adoção (as mesmas opções existem no CHECK do banco e no formulário do site).
const ADOPTION_HOUSING = ['casa-quintal', 'casa-sem-quintal', 'apartamento', 'sitio'];
const ADOPTION_OTHER_PETS = ['nao', 'caes', 'gatos', 'caes-gatos', 'outros'];
const ADOPTION_FAMILY = ['sim', 'moro-sozinho', 'ainda-nao'];

// ---------------------------------------------------------------------------
// Fotos (JPEG enviado como data URI pelo navegador, já reduzido) — guardadas no PostgreSQL
// ---------------------------------------------------------------------------

const PHOTOS_PER_PET = 4;
const PUBLIC_PHOTO_MAX_BYTES = 500_000;
const ADMIN_PHOTO_MAX_BYTES = 900_000;
const PHOTO_URL_PREFIX = '/media/';

function decodePhoto(dataUri, maxBytes) {
  const prefix = 'data:image/jpeg;base64,';
  if (typeof dataUri !== 'string' || !dataUri.startsWith(prefix)) throw new HttpError(400, 'Envie a foto em formato JPEG.');
  const buffer = Buffer.from(dataUri.slice(prefix.length), 'base64');
  if (buffer.length < 200) throw new HttpError(400, 'A foto enviada está vazia ou corrompida.');
  if (buffer.length > maxBytes) throw new HttpError(413, 'A foto é grande demais. Tente outra com menos resolução.');
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) throw new HttpError(400, 'O arquivo enviado não é uma imagem JPEG válida.');
  return buffer;
}

// Lista de fotos de um pet, na ordem desejada. Cada item é uma foto nova (data URI) ou uma que já existe ("/media/<id>").
// Devolve null quando o campo não veio, para quem edita poder deixar as fotos como estão.
function readPhotoList(value) {
  if (value === undefined) return null;
  if (!Array.isArray(value)) throw new HttpError(400, 'O campo "fotos" precisa ser uma lista.');
  if (value.length > PHOTOS_PER_PET) throw new HttpError(400, `Cada pet pode ter até ${PHOTOS_PER_PET} fotos.`);
  const seen = new Set();
  return value.map((item) => {
    if (typeof item === 'string' && item.startsWith(PHOTO_URL_PREFIX)) {
      const id = item.slice(PHOTO_URL_PREFIX.length);
      if (!/^[a-f0-9]{32}$/.test(id) || seen.has(id)) throw new HttpError(400, 'Lista de fotos inválida.');
      seen.add(id);
      return { existingId: id };
    }
    return { buffer: decodePhoto(item, ADMIN_PHOTO_MAX_BYTES) };
  });
}

// Executa vários comandos como uma unidade: ou tudo vale, ou nada. Dentro de fn use só o `db` recebido.
async function withTransaction(fn) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const result = await fn(db);
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    db.release();
  }
}

async function insertPhoto(db, owner, buffer, position) {
  await db.query('INSERT INTO photos (id, pet_id, report_id, position, data) VALUES ($1, $2, $3, $4, $5)', [createId(), owner.petId || null, owner.reportId || null, position, buffer]);
}

// ---------------------------------------------------------------------------
// PIX (código "copia e cola" estático, padrão BR Code do Banco Central)
// ---------------------------------------------------------------------------

function crc16(text) {
  let crc = 0xffff;
  for (let index = 0; index < text.length; index += 1) {
    crc ^= text.charCodeAt(index) << 8;
    for (let bit = 0; bit < 8; bit += 1) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function emv(id, value) {
  return `${id}${String(value.length).padStart(2, '0')}${value}`;
}

function asciiUpper(value, maxLength) {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 ]/g, '').toUpperCase().slice(0, maxLength).trim();
}

function buildPixPayload({ key, receiverName, city, amountCents }) {
  const account = emv('00', 'br.gov.bcb.pix') + emv('01', key);
  const body = emv('00', '01')
    + emv('01', '11')
    + emv('26', account)
    + emv('52', '0000')
    + emv('53', '986')
    + (amountCents ? emv('54', (amountCents / 100).toFixed(2)) : '')
    + emv('58', 'BR')
    + emv('59', asciiUpper(receiverName, 25) || 'NEOPETCARE')
    + emv('60', asciiUpper(city, 15) || 'BRASIL')
    + emv('62', emv('05', '***'))
    + '6304';
  return body + crc16(body);
}

// ---------------------------------------------------------------------------
// Autenticação e sessões
// ---------------------------------------------------------------------------

function publicUser(user) {
  return user ? { id: user.id, name: user.name, email: user.email, role: user.role } : null;
}

function parseCookies(req) {
  const cookies = {};
  for (const part of (req.headers.cookie || '').split(';').filter(Boolean)) {
    const separator = part.indexOf('=');
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try {
      cookies[name] = decodeURIComponent(value);
    } catch (error) {
      cookies[name] = '';
    }
  }
  return cookies;
}

function sessionCookie(token, maxAgeSeconds) {
  return `sid=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secureCookies ? '; Secure' : ''}`;
}

const hashToken = (token) => createHash('sha256').update(token).digest('hex');

async function startSession(userId) {
  const token = randomBytes(32).toString('hex');
  await pool.query('DELETE FROM sessions WHERE expires_at < NOW()');
  // A validade é calculada pelo relógio do banco (NOW()), o mesmo que confere a sessão ao entrar. Assim o app e o banco
  // nunca discordam sobre a hora, mesmo que as máquinas tenham relógios diferentes.
  await pool.query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, NOW() + ($3::double precision * INTERVAL '1 millisecond'))", [hashToken(token), userId, SESSION_MS]);
  return sessionCookie(token, SESSION_MS / 1000);
}

async function currentUser(req) {
  const token = parseCookies(req).sid;
  if (!token) return null;
  const result = await pool.query(
    `SELECT u.id, u.name, u.email, u.role FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > NOW()`,
    [hashToken(token)]
  );
  return result.rows[0] || null;
}

async function createPasswordHash(password) {
  const salt = randomBytes(16).toString('hex');
  const derivedKey = await scrypt(password, salt, 64);
  return `${salt}:${Buffer.from(derivedKey).toString('hex')}`;
}

async function passwordMatches(password, storedHash) {
  const [salt, storedKey] = String(storedHash).split(':');
  if (!salt || !storedKey) return false;
  const derivedKey = Buffer.from(await scrypt(password, salt, 64));
  const expectedKey = Buffer.from(storedKey, 'hex');
  return expectedKey.length === derivedKey.length && timingSafeEqual(expectedKey, derivedKey);
}

// Usado quando o e-mail não existe: gasta o mesmo tempo de uma conta real, para não revelar quais e-mails estão cadastrados.
let dummyHashPromise;
function dummyPasswordHash() {
  dummyHashPromise ??= createPasswordHash(randomBytes(8).toString('hex'));
  return dummyHashPromise;
}

function createId() {
  return randomBytes(16).toString('hex');
}

// ---------------------------------------------------------------------------
// Limite de requisições
// ---------------------------------------------------------------------------

function createLimiter(max, windowMs) {
  const hits = new Map();
  setInterval(() => {
    const cutoff = Date.now() - windowMs;
    for (const [key, times] of hits) {
      const recent = times.filter((time) => time > cutoff);
      if (recent.length) hits.set(key, recent);
      else hits.delete(key);
    }
  }, Math.max(windowMs, 60_000)).unref();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((time) => time > now - windowMs);
    recent.push(now);
    hits.set(key, recent);
    return recent.length <= max;
  };
}

// RATE_LIMIT_SCALE existe só para os testes automáticos poderem fazer muitas chamadas seguidas. Em produção, deixe sem definir.
// Em produção o valor é ignorado de propósito: um .env antigo não pode afrouxar os limites do site no ar.
const rateScale = isProduction ? 1 : Number(process.env.RATE_LIMIT_SCALE || 1);
const limiters = {
  general: createLimiter(120 * rateScale, 60_000),
  auth: createLimiter(10 * rateScale, 60_000),
  loginEmail: createLimiter(8 * rateScale, 15 * 60_000),
  resetEmail: createLimiter(3 * rateScale, 60 * 60_000),
  // Confirmações (cadastro e reenvio): impede que alguém use o formulário para mandar e-mails seguidos a um endereço alheio.
  confirmEmail: createLimiter(3 * rateScale, 60 * 60_000),
  submit: createLimiter(15 * rateScale, 10 * 60_000),
  report: createLimiter(6 * rateScale, 60 * 60_000)
};

function clientIp(req) {
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map((item) => item.trim()).filter(Boolean);
    // O último valor é o que o nosso proxy anotou; os anteriores podem ter sido inventados pelo visitante.
    if (forwarded.length) return forwarded[forwarded.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

// ---------------------------------------------------------------------------
// Banco
// ---------------------------------------------------------------------------

let schemaReady = false;

async function ensureSchema() {
  const schema = await fs.readFile(path.join(rootDir, 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);
  schemaReady = true;
}

async function connectWithRetry() {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await ensureSchema();
      console.log('Banco de dados pronto.');
      return;
    } catch (error) {
      console.warn(`PostgreSQL indisponível (tentativa ${attempt}): ${error.message || 'sem detalhes'}. Nova tentativa em instantes; o site continua no ar.`);
      await sleep(Math.min(30_000, attempt * 5_000));
    }
  }
}

async function query(text, params = []) {
  const result = await pool.query(text, params);
  return result.rows;
}

async function readBody(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'O conteúdo enviado é grande demais.', { Connection: 'close' });
    chunks.push(chunk);
  }
  if (!size) return {};
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    throw new HttpError(400, 'Corpo da requisição inválido.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new HttpError(400, 'Corpo da requisição inválido.');
  return parsed;
}

// ---------------------------------------------------------------------------
// Rotas
// ---------------------------------------------------------------------------

const routes = [];

function route(method, pattern, options, handler) {
  const matcher = new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[A-Za-z0-9_-]{1,64})')}$`);
  routes.push({ method, matcher, options, handler });
}

// photos: lista de endereços ("/media/<id>") na ordem em que o moderador as organizou.
const PET_COLUMNS = `id, name, species, sex, age_label AS "ageLabel", size, description, city, status, age_band AS "ageBand",
  COALESCE((SELECT json_agg('${PHOTO_URL_PREFIX}' || ph.id ORDER BY ph.position, ph.created_at) FROM photos ph WHERE ph.pet_id = pets.id), '[]'::json) AS photos,
  created_at AS "createdAt"`;
const REPORT_PHOTO_SQL = `(SELECT '${PHOTO_URL_PREFIX}' || ph.id FROM photos ph WHERE ph.report_id = reports.id ORDER BY ph.position LIMIT 1) AS photo`;
const REPORT_PUBLIC_COLUMNS = `id, status, name, animal, location, description,
  ${REPORT_PHOTO_SQL},
  to_char(date, 'YYYY-MM-DD') AS date, contact_phone AS "contactPhone",
  (resolved_at IS NOT NULL) AS resolved, created_at AS "createdAt"`;

// --- Públicas ---------------------------------------------------------------

route('GET', '/api/health', { raw: true }, async () => {
  try {
    await pool.query('SELECT 1');
    return reply(200, { ok: true, schema: schemaReady });
  } catch (error) {
    return reply(503, { ok: false, error: 'Banco de dados indisponível.' });
  }
});

route('GET', '/api/config', {}, async () => reply(200, { pixEnabled, pixReceiverName: pixEnabled ? pix.receiverName : null, city: publicCity }));

route('GET', '/api/me', {}, async ({ user }) => reply(200, { user: publicUser(user) }));

// --- Conta de visitante (Fase 4) ---------------------------------------------------------------
// Cadastro com confirmação por e-mail. Sem e-mail configurado, não há como confirmar, então o cadastro
// fica fechado (503) em vez de criar contas que nunca conseguem entrar.
const ACCOUNT_TOKEN_MS = 48 * 60 * 60 * 1000;
const INVALID_LINK = 'Este link não é válido ou já expirou. Peça um novo e-mail de confirmação.';

// Gera um link de uso único, manda por e-mail e só então invalida os links anteriores do mesmo tipo.
// Se o envio falhar, o link novo é descartado e os antigos continuam valendo (uma tentativa que não saiu não pode
// derrubar o link que a pessoa ainda tem).
async function issueAccountLink(account, { purpose, ttlMs, kind, param, subject, lines }) {
  const token = randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  // Validade pelo relógio do banco, igual à conferência do link (expires_at > NOW()).
  await query("INSERT INTO account_tokens (token_hash, user_id, purpose, expires_at) VALUES ($1, $2, $3, NOW() + ($4::double precision * INTERVAL '1 millisecond'))", [tokenHash, account.id, purpose, ttlMs]);
  try {
    await notifier.sendToAccount({ to: account.email, subject, lines, link: `${publicUrl}/conta.html?${param}=${token}`, kind });
  } catch (error) {
    await query('DELETE FROM account_tokens WHERE token_hash = $1', [tokenHash]);
    throw error;
  }
  await query('DELETE FROM account_tokens WHERE user_id = $1 AND purpose = $2 AND token_hash <> $3', [account.id, purpose, tokenHash]);
}

// Envio que não segura a resposta: quem chamou não espera o e-mail, e a falha só aparece no log.
function inBackground(promise, what) {
  promise.catch((error) => console.error(`[avisos] ${what}: ${error.message}`));
}

function sendConfirmation(account) {
  return issueAccountLink(account, {
    purpose: 'confirmar-email',
    ttlMs: ACCOUNT_TOKEN_MS,
    kind: 'confirmar',
    param: 'confirmar',
    subject: 'Confirme seu e-mail',
    lines: [`Olá, ${account.name}!`, 'Para ativar sua conta no NeoPetCare, abra o link abaixo. Ele vale por 48 horas e funciona uma única vez.']
  });
}

route('POST', '/api/auth/signup', { limit: 'auth' }, async ({ body }) => {
  if (!notifier.accountsEnabled) throw new HttpError(503, 'O cadastro está indisponível agora, porque o envio de e-mail ainda não foi configurado.');
  const name = readText(body, 'name', 'nome', { min: 2, max: 100 });
  const email = readEmail(body);
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8 || password.length > 128) throw new HttpError(400, 'A senha deve ter de 8 a 128 caracteres.');
  if (body.acceptPrivacy !== true) throw new HttpError(400, 'Confirme que leu a Política de Privacidade para criar a conta.');
  if (!limiters.confirmEmail(email)) throw new HttpError(429, 'Já enviamos e-mails de confirmação para este endereço há pouco. Aguarde um pouco antes de tentar de novo.');
  // Contas que nunca confirmaram o e-mail em 7 dias são apagadas (a política diz isso). Roda a cada cadastro, é barato.
  await query("DELETE FROM users WHERE pending_confirmation = TRUE AND created_at < NOW() - INTERVAL '7 days'");
  // Mesma resposta e no mesmo tempo para e-mail novo e já cadastrado: ninguém descobre quem tem conta pelo formulário.
  // Por isso o hash da senha roda nos dois casos e o e-mail sai em segundo plano.
  const reply201 = () => reply(201, { ok: true, pendingConfirmation: true, email });
  const passwordHash = await createPasswordHash(password);
  const [existing] = await query('SELECT id FROM users WHERE email = $1', [email]);
  if (existing) return reply201();
  const id = createId();
  try {
    await query('INSERT INTO users (id, name, email, password_hash, pending_confirmation) VALUES ($1, $2, $3, $4, TRUE)', [id, name, email, passwordHash]);
  } catch (error) {
    if (error.code === '23505') return reply201();
    throw error;
  }
  // Se o e-mail falhar, a conta fica pendente e a pessoa usa "Reenviar" (a falha vai para o log, não para a tela).
  inBackground(sendConfirmation({ id, name, email }), 'Confirmação de cadastro não enviada');
  return reply201();
});

route('POST', '/api/auth/confirm', { limit: 'auth' }, async ({ body }) => {
  const token = cleanText(body.token, 80);
  if (!/^[a-f0-9]{64}$/.test(token)) throw new HttpError(400, INVALID_LINK);
  let userId = null;
  await withTransaction(async (db) => {
    // DELETE ... RETURNING torna o link de uso único mesmo com dois cliques simultâneos.
    const used = await db.query(
      "DELETE FROM account_tokens WHERE token_hash = $1 AND purpose = 'confirmar-email' AND expires_at > NOW() RETURNING user_id",
      [hashToken(token)]
    );
    if (!used.rows[0]) throw new HttpError(400, INVALID_LINK);
    userId = used.rows[0].user_id;
    await db.query('UPDATE users SET pending_confirmation = FALSE WHERE id = $1', [userId]);
  });
  const [account] = await query('SELECT id, name, email, role FROM users WHERE id = $1', [userId]);
  return reply(200, { user: publicUser(account) }, { 'Set-Cookie': await startSession(account.id) });
});

route('POST', '/api/auth/resend', { limit: 'auth' }, async ({ body }) => {
  if (!notifier.accountsEnabled) throw new HttpError(503, 'O envio de e-mail não está configurado agora.');
  const email = readEmail(body);
  if (!limiters.confirmEmail(email)) throw new HttpError(429, 'Já enviamos e-mails de confirmação para este endereço há pouco. Aguarde um pouco antes de tentar de novo.');
  const [account] = await query('SELECT id, name, email FROM users WHERE email = $1 AND pending_confirmation = TRUE', [email]);
  // Resposta igual e no mesmo tempo com ou sem conta pendente: o e-mail sai em segundo plano, e a falha vai para o log.
  if (account) inBackground(sendConfirmation(account), 'Reenvio de confirmação não enviado');
  return reply(200, { ok: true });
});

// Esqueci a senha (Fase 4). O link vale 1 hora e funciona uma vez, como o de confirmação.
const RESET_TOKEN_MS = 60 * 60 * 1000;
const INVALID_RESET_LINK = 'Este link não é válido ou já expirou. Peça um novo e-mail para trocar a senha.';

function sendPasswordReset(account) {
  return issueAccountLink(account, {
    purpose: 'redefinir-senha',
    ttlMs: RESET_TOKEN_MS,
    // Teto próprio: um surto de cadastros não pode impedir a troca de senha de quem precisa dela.
    kind: 'redefinir',
    param: 'redefinir',
    subject: 'Trocar sua senha',
    lines: [
      `Olá, ${account.name}!`,
      'Recebemos um pedido para trocar a senha da sua conta no NeoPetCare. Se foi você, abra o link abaixo. Ele vale por 1 hora e funciona uma única vez.',
      'Se não foi você, ignore este e-mail: sua senha continua a mesma.'
    ]
  });
}

// A resposta é sempre igual, exista ou não a conta. O envio roda em segundo plano para que o tempo de resposta
// também não revele quem tem conta. Conta ainda não confirmada não recebe link: para ela, o caminho é pedir a confirmação de novo.
route('POST', '/api/auth/forgot', { limit: 'auth' }, async ({ body }) => {
  if (!notifier.accountsEnabled) throw new HttpError(503, 'O envio de e-mail não está configurado agora.');
  const email = readEmail(body);
  if (!limiters.resetEmail(email)) throw new HttpError(429, 'Já enviamos links para este e-mail há pouco. Aguarde um pouco antes de pedir outro.');
  const [account] = await query('SELECT id, name, email FROM users WHERE email = $1 AND pending_confirmation = FALSE', [email]);
  if (account) {
    sendPasswordReset(account).catch((error) => console.error('Link de troca de senha não enviado:', error.message));
  }
  return reply(200, { ok: true });
});

route('POST', '/api/auth/reset', { limit: 'auth' }, async ({ body }) => {
  const token = cleanText(body.token, 80);
  if (!/^[a-f0-9]{64}$/.test(token)) throw new HttpError(400, INVALID_RESET_LINK);
  const password = typeof body.password === 'string' ? body.password : '';
  // A senha é checada antes de gastar o link: se ela estiver fraca, a pessoa corrige e usa o mesmo link.
  if (password.length < 8 || password.length > 128) throw new HttpError(400, 'A senha deve ter de 8 a 128 caracteres.');
  const passwordHash = await createPasswordHash(password);
  await withTransaction(async (db) => {
    // DELETE ... RETURNING: o link só serve uma vez, mesmo com dois envios ao mesmo tempo.
    const used = await db.query(
      "DELETE FROM account_tokens WHERE token_hash = $1 AND purpose = 'redefinir-senha' AND expires_at > NOW() RETURNING user_id",
      [hashToken(token)]
    );
    if (!used.rows[0]) throw new HttpError(400, INVALID_RESET_LINK);
    const userId = used.rows[0].user_id;
    await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, passwordHash]);
    // Trocar a senha derruba todas as sessões abertas, inclusive as de outros aparelhos.
    await db.query('DELETE FROM sessions WHERE user_id = $1', [userId]);
    await db.query("DELETE FROM account_tokens WHERE user_id = $1 AND purpose = 'redefinir-senha'", [userId]);
  });
  return reply(200, { ok: true });
});

route('POST', '/api/auth/login', { limit: 'auth' }, async ({ body }) => {
  const email = cleanText(body.email, 254).toLowerCase();
  const password = typeof body.password === 'string' ? body.password.slice(0, 128) : '';
  if (!limiters.loginEmail(email)) throw new HttpError(429, 'Muitas tentativas para este e-mail. Aguarde alguns minutos.');
  const [account] = await query('SELECT id, name, email, role, password_hash, pending_confirmation FROM users WHERE email = $1', [email]);
  const matches = await passwordMatches(password, account ? account.password_hash : await dummyPasswordHash());
  if (!account || !matches) throw new HttpError(401, 'E-mail ou senha inválidos.');
  if (account.pending_confirmation) throw new HttpError(403, 'Confirme seu e-mail antes de entrar. Se o link não chegou, peça um novo abaixo.');
  return reply(200, { user: publicUser(account) }, { 'Set-Cookie': await startSession(account.id) });
});

// "Meus pedidos": só os pedidos enviados com esta conta, e só dos últimos 12 meses (mesmo prazo da política).
route('GET', '/api/account/requests', {}, async ({ user }) => {
  if (!user) throw new HttpError(401, 'Entre na sua conta para ver seus pedidos.');
  const since = `created_at > NOW() - make_interval(months => ${RETENTION_MONTHS})`;
  const adoptions = await query(`SELECT id, pet, status, message, created_at AS "createdAt" FROM adoptions WHERE user_id = $1 AND ${since} ORDER BY created_at DESC LIMIT 100`, [user.id]);
  const reports = await query(`SELECT id, status, name, animal, location, hidden, (resolved_at IS NOT NULL) AS resolved, created_at AS "createdAt" FROM reports WHERE user_id = $1 AND ${since} ORDER BY created_at DESC LIMIT 100`, [user.id]);
  const messages = await query(`SELECT id, subject, status, created_at AS "createdAt" FROM contact_messages WHERE user_id = $1 AND ${since} ORDER BY created_at DESC LIMIT 100`, [user.id]);
  return reply(200, { adoptions, reports, messages, retentionMonths: RETENTION_MONTHS });
});

// Excluir a conta (direito de exclusão da LGPD). Pede a senha para ninguém apagar a conta alheia de um computador aberto.
// Os pedidos continuam no painel e saem do vínculo com a conta; somem pela regra de 12 meses.
route('POST', '/api/account/delete', { limit: 'auth' }, async ({ user, body }) => {
  if (!user) throw new HttpError(401, 'Entre na sua conta para excluí-la.');
  if (user.role === 'admin') throw new HttpError(403, 'A conta de moderação não pode ser excluída por aqui. Fale com quem administra o servidor.');
  const password = typeof body.password === 'string' ? body.password.slice(0, 128) : '';
  const [account] = await query('SELECT password_hash FROM users WHERE id = $1', [user.id]);
  if (!account || !(await passwordMatches(password, account.password_hash))) throw new HttpError(401, 'Senha incorreta.');
  await query('DELETE FROM users WHERE id = $1', [user.id]);
  return reply(200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
});

route('POST', '/api/auth/logout', {}, async ({ req }) => {
  const token = parseCookies(req).sid;
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
  return reply(200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
});

// --- Newsletter com dupla confirmação (11/11/2026) ----------------------------------------------------
// Quem marca a caixa recebe um link e só entra na lista depois de clicar nele. A data da caixa (consent_at) e a da
// confirmação (confirmed_at) ficam guardadas como prova.
const NEWSLETTER_LINK_MS = 7 * 24 * 60 * 60 * 1000;
const INVALID_NEWSLETTER_LINK = 'Este link não é válido ou já expirou. Faça a inscrição de novo pelo rodapé do site.';

// Grava um link novo e manda por e-mail. Com `consent`, registra o aceite de agora (inscrição pelo site). Sem `consent`
// (pedido de confirmação feito pelo painel), só mexe em quem ainda não confirmou. Cada pedido de confirmação, de
// qualquer um dos dois jeitos, grava a data em `confirmation_requested_at`: é dela que contam os 30 dias da purga.
// Se o envio falhar, o link vence na hora (o hash continua gravado): a pessoa pode tentar de novo e o pedido do painel
// volta a alcançá-la.
async function sendNewsletterLink(email, { consent }) {
  const token = randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  if (consent) {
    await query(
      `INSERT INTO newsletter (email, consent_at, confirm_token_hash, confirm_expires_at, confirmation_requested_at)
       VALUES ($1, NOW(), $2, NOW() + ($3::double precision * INTERVAL '1 millisecond'), NOW())
       ON CONFLICT (email) DO UPDATE SET consent_at = NOW(), confirm_token_hash = EXCLUDED.confirm_token_hash,
         confirm_expires_at = EXCLUDED.confirm_expires_at, confirmation_requested_at = NOW()
       WHERE newsletter.confirmed_at IS NULL`,
      [email, tokenHash, NEWSLETTER_LINK_MS]
    );
  } else {
    await query(
      `UPDATE newsletter SET confirm_token_hash = $2, confirm_expires_at = NOW() + ($3::double precision * INTERVAL '1 millisecond'),
         confirmation_requested_at = NOW()
       WHERE email = $1 AND confirmed_at IS NULL`,
      [email, tokenHash, NEWSLETTER_LINK_MS]
    );
  }
  try {
    await notifier.sendToAccount({
      to: email,
      subject: 'Confirme sua inscrição na newsletter',
      lines: ['Olá!', 'Você pediu para receber novidades sobre pets e campanhas do NeoPetCare. Para confirmar, abra o link abaixo. Ele vale por 7 dias e funciona uma única vez.'],
      link: `${publicUrl}/?confirmar-newsletter=${token}`,
      kind: 'newsletter'
    });
  } catch (error) {
    await query('UPDATE newsletter SET confirm_expires_at = NOW() WHERE confirm_token_hash = $1', [tokenHash]);
    throw error;
  }
}

// A resposta é igual para qualquer e-mail (novo, pendente ou já confirmado), para não revelar quem está na lista.
// O e-mail sai em segundo plano, então a resposta não espera o servidor de e-mail.
route('POST', '/api/newsletter', { limit: 'submit' }, async ({ body }) => {
  if (isSpam(body)) return reply(201, { ok: true });
  const email = readEmail(body);
  if (body.consent !== true) throw new HttpError(400, 'Marque a caixa para receber as novidades. Sem o seu aceite, não guardamos o e-mail.');
  if (!notifier.accountsEnabled) throw new HttpError(503, 'A newsletter está indisponível agora, porque o envio de e-mail ainda não foi configurado.');
  if (!limiters.confirmEmail(email)) throw new HttpError(429, 'Já enviamos um link de confirmação para este endereço há pouco. Aguarde um pouco antes de tentar de novo.');
  const [row] = await query('SELECT confirmed_at FROM newsletter WHERE email = $1', [email]);
  if (!row?.confirmed_at) inBackground(sendNewsletterLink(email, { consent: true }), 'Link da newsletter não enviado');
  return reply(201, { ok: true, pendingConfirmation: true });
});

// O link do e-mail abre o site com ?confirmar-newsletter=TOKEN, e a página chama esta rota (um POST, então abrir o
// link não gasta sozinho). O link vale uma vez e só até vencer.
route('POST', '/api/newsletter/confirmar', { limit: 'auth' }, async ({ body }) => {
  const token = cleanText(body.token, 80);
  if (!/^[a-f0-9]{64}$/.test(token)) throw new HttpError(400, INVALID_NEWSLETTER_LINK);
  // Conferir e apagar o link no mesmo UPDATE: dois cliques seguidos não confirmam duas vezes.
  const used = await query(
    `UPDATE newsletter SET confirmed_at = NOW(), confirm_token_hash = NULL, confirm_expires_at = NULL
     WHERE confirm_token_hash = $1 AND confirm_expires_at > NOW() AND confirmed_at IS NULL RETURNING email`,
    [hashToken(token)]
  );
  if (!used.length) throw new HttpError(400, INVALID_NEWSLETTER_LINK);
  return reply(200, { ok: true });
});

// Sair da newsletter: não exige login nem confirmação. A resposta é igual com ou sem cadastro na lista.
route('POST', '/api/newsletter/sair', { limit: 'submit' }, async ({ body }) => {
  if (isSpam(body)) return reply(200, { ok: true });
  const email = readEmail(body);
  await query('DELETE FROM newsletter WHERE email = $1', [email]);
  return reply(200, { ok: true });
});

// Filtros: especie, porte, faixa (filhote/jovem/adulto/idoso) e cidade (contém). Ex.: /api/pets?especie=gato&pagina=2&tamanho=12
route('GET', '/api/pets', {}, async ({ url }) => {
  const page = readPage(url);
  const filters = sqlFilters(["status IN ('disponivel', 'reservado')"]);
  filters.add((n) => `species = $${n}`, readFilterChoice(url, 'especie', PET_SPECIES));
  filters.add((n) => `size = $${n}`, readFilterChoice(url, 'porte', PET_SIZES));
  filters.add((n) => `age_band = $${n}`, readFilterChoice(url, 'faixa', PET_AGE_BANDS));
  filters.add((n) => `city ILIKE $${n}`, containsPattern(readFilterText(url, 'cidade')));
  const { rows, ...meta } = await listPage({
    from: 'pets', select: PET_COLUMNS, where: filters.where, params: filters.params,
    order: "(status = 'disponivel') DESC, created_at DESC, id DESC", page
  });
  return reply(200, { pets: rows, ...meta });
});

// Pedir adoção exige conta (10/12/2026): o pedido aparece em "Meus pedidos" e a moderação consegue falar com a pessoa.
route('POST', '/api/adoptions', { limit: 'submit' }, async ({ body, user }) => {
  if (!user) throw new HttpError(401, 'Entre na sua conta para pedir adoção. Assim o pedido aparece em Meus pedidos.');
  if (isSpam(body)) return reply(201, { ok: true });
  const petId = readText(body, 'petId', 'pet', { min: 1, max: 64 });
  const name = readText(body, 'name', 'nome', { min: 2, max: 100 });
  const phone = readPhone(body);
  const city = readText(body, 'city', 'cidade', { min: 2, max: 100 });
  const message = readText(body, 'message', 'mensagem', { min: 10, max: 1000, multiline: true });
  const housing = readChoice(body, 'housing', 'onde você mora', ADOPTION_HOUSING);
  const otherPets = readChoice(body, 'otherPets', 'outros animais em casa', ADOPTION_OTHER_PETS);
  if (typeof body.hasChildren !== 'boolean') throw new HttpError(400, 'Responda se há crianças em casa.');
  const familyAgrees = readChoice(body, 'familyAgrees', 'concordância da família', ADOPTION_FAMILY);
  if (body.acceptCommitment !== true) throw new HttpError(400, 'Confirme que entende o compromisso de adotar.');
  const [pet] = await query("SELECT id, name FROM pets WHERE id = $1 AND status = 'disponivel'", [petId]);
  if (!pet) throw new HttpError(409, 'Este pet não está mais disponível para adoção.');
  await query(
    `INSERT INTO adoptions (id, name, phone, city, message, pet, pet_id, housing, other_pets, has_children, family_agrees, accepted_commitment, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, TRUE, $12)`,
    [createId(), name, phone, city, message, pet.name, pet.id, housing, otherPets, body.hasChildren, familyAgrees, user.id]
  );
  notifier.notify({ subject: `Novo pedido de adoção: ${pet.name}`, lines: [`${name}, de ${city}, quer adotar ${pet.name}.`], section: 'adocoes' });
  return reply(201, { ok: true, pet: pet.name });
});

// Filtros: tipo (perdido/encontrado), cidade (contém no local), desde (AAAA-MM-DD) e texto (nome, animal, local ou descrição).
route('GET', '/api/reports', {}, async ({ url }) => {
  const page = readPage(url);
  // Ocorrência resolvida há mais de 12 meses sai do site; a limpeza do painel é que a apaga de vez.
  const filters = sqlFilters(['hidden = FALSE', `(resolved_at IS NULL OR resolved_at >= NOW() - make_interval(months => ${RETENTION_MONTHS}))`]);
  filters.add((n) => `status = $${n}`, readFilterChoice(url, 'tipo', ['perdido', 'encontrado']));
  filters.add((n) => `location ILIKE $${n}`, containsPattern(readFilterText(url, 'cidade')));
  filters.add((n) => `date >= $${n}`, readFilterDate(url, 'desde'));
  filters.add((n) => `(name ILIKE $${n} OR animal ILIKE $${n} OR location ILIKE $${n} OR description ILIKE $${n})`, containsPattern(readFilterText(url, 'texto')));
  const { rows, ...meta } = await listPage({
    from: 'reports', select: REPORT_PUBLIC_COLUMNS, where: filters.where, params: filters.params,
    order: 'created_at DESC, id DESC', page
  });
  return reply(200, { reports: rows, ...meta });
});

route('POST', '/api/reports', { limit: 'report', maxBody: 750_000 }, async ({ body, user }) => {
  if (isSpam(body)) return reply(201, { ok: true, report: null });
  const status = body.status === 'encontrado' ? 'encontrado' : 'perdido';
  const name = readText(body, 'name', 'nome ou identificação', { min: 2, max: 100 });
  const animal = readChoice(body, 'animal', 'animal', REPORT_ANIMALS);
  const location = readText(body, 'location', 'localização', { min: 3, max: 150 });
  const description = readText(body, 'description', 'descrição', { min: 10, max: 1000, multiline: true });
  const date = readReportDate(body);
  const phone = readPhone(body, 'contactPhone');
  if (body.acceptPublicPhone !== true) throw new HttpError(400, 'Confirme que o telefone ficará visível publicamente.');
  const photo = body.photo ? decodePhoto(body.photo, PUBLIC_PHOTO_MAX_BYTES) : null;
  const id = createId();
  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO reports (id, status, name, animal, location, description, date, contact_phone, user_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, status, name, animal, location, description, date, phone, user ? user.id : null]
    );
    if (photo) await insertPhoto(db, { reportId: id }, photo, 0);
  });
  const [report] = await query(`SELECT ${REPORT_PUBLIC_COLUMNS} FROM reports WHERE id = $1`, [id]);
  notifier.notify({
    subject: `Nova ocorrência (${status === 'perdido' ? 'perdido' : 'encontrado'}): ${name}`,
    lines: [`${animal}, em ${location}.`, 'Ela já está no ar. Se for imprópria, você pode ocultá-la no painel.'],
    section: 'achados'
  });
  return reply(201, { report });
});

route('POST', '/api/donations', { limit: 'submit' }, async ({ body }) => {
  if (isSpam(body)) return reply(201, { ok: true, status: 'pendente' });
  if (!pixEnabled) throw new HttpError(503, 'As doações por PIX ainda não estão abertas.');
  const name = readText(body, 'name', 'nome', { min: 2, max: 100 });
  const email = readEmail(body);
  const amountCents = Number(body.amount);
  if (!validDonationAmount(amountCents)) throw new HttpError(400, 'Escolha um valor entre R$ 5,00 e R$ 5.000,00.');
  const id = createId();
  await query('INSERT INTO donations (id, name, email, amount_cents) VALUES ($1, $2, $3, $4)', [id, name, email, amountCents]);
  notifier.notify({
    subject: `Nova doação por PIX para conferir: ${brl(amountCents)}`,
    lines: [`${name} gerou um código PIX de ${brl(amountCents)}.`, 'Ela só entra nos números do site depois que você confirmar o recebimento no painel, com o valor já no extrato do banco.'],
    section: 'doacoes'
  });
  return reply(201, {
    ok: true,
    status: 'pendente',
    donationId: id,
    pix: {
      key: pix.key,
      receiverName: pix.receiverName,
      amountCents,
      payload: buildPixPayload({ key: pix.key, receiverName: pix.receiverName, city: pix.city, amountCents })
    }
  });
});

// Filtros: categoria (saude, cuidados, adocao, direitos) e texto (título, autor ou resumo).
route('GET', '/api/wiki/articles', {}, async ({ url }) => {
  const page = readPage(url);
  const filters = sqlFilters(["status = 'aprovado'"]);
  filters.add((n) => `category = $${n}`, readFilterChoice(url, 'categoria', WIKI_CATEGORIES));
  filters.add((n) => `(title ILIKE $${n} OR author ILIKE $${n} OR summary ILIKE $${n})`, containsPattern(readFilterText(url, 'texto')));
  const { rows, ...meta } = await listPage({
    from: 'wiki_articles', select: 'id, title, category, author, summary, created_at AS "createdAt"',
    where: filters.where, params: filters.params, order: 'created_at DESC, id DESC', page
  });
  return reply(200, { articles: rows, ...meta });
});

route('POST', '/api/wiki/articles', { limit: 'submit' }, async ({ body }) => {
  if (isSpam(body)) return reply(201, { ok: true, status: 'em-analise' });
  const title = readText(body, 'title', 'título', { min: 4, max: 180 });
  const category = readChoice(body, 'category', 'categoria', WIKI_CATEGORIES);
  const author = readText(body, 'author', 'seu nome', { min: 2, max: 100 });
  const summary = readText(body, 'summary', 'resumo', { min: 10, max: 1000, multiline: true });
  await query('INSERT INTO wiki_articles (id, title, category, author, summary) VALUES ($1, $2, $3, $4, $5)', [createId(), title, category, author, summary]);
  return reply(201, { ok: true, status: 'em-analise' });
});

route('GET', '/api/testimonials', {}, async () => {
  const testimonials = await query(`SELECT id, name, role, text, created_at AS "createdAt" FROM testimonials WHERE status = 'aprovado' ORDER BY created_at DESC LIMIT 30`);
  return reply(200, { testimonials });
});

route('POST', '/api/testimonials', { limit: 'submit' }, async ({ body }) => {
  if (isSpam(body)) return reply(201, { ok: true, status: 'em-analise' });
  const name = readText(body, 'name', 'nome', { min: 2, max: 100 });
  const role = readText(body, 'role', 'identificação', { min: 2, max: 120 });
  const text = readText(body, 'text', 'depoimento', { min: 10, max: 2000, multiline: true });
  await query('INSERT INTO testimonials (id, name, role, text) VALUES ($1, $2, $3, $4)', [createId(), name, role, text]);
  return reply(201, { ok: true, status: 'em-analise' });
});

route('POST', '/api/partners', { limit: 'submit' }, async ({ body }) => {
  if (isSpam(body)) return reply(201, { ok: true });
  const organization = readText(body, 'organization', 'nome da organização', { min: 2, max: 120 });
  const partnerType = readChoice(body, 'partnerType', 'tipo', ['ong', 'clinica']);
  const phone = readPhone(body);
  const location = readText(body, 'location', 'cidade e estado', { min: 3, max: 150 });
  await query('INSERT INTO partners (id, organization, partner_type, phone, location) VALUES ($1, $2, $3, $4, $5)', [createId(), organization, partnerType, phone, location]);
  return reply(201, { ok: true });
});

route('POST', '/api/volunteers', { limit: 'submit' }, async ({ body }) => {
  if (isSpam(body)) return reply(201, { ok: true });
  const name = readText(body, 'name', 'nome', { min: 2, max: 100 });
  const phone = readPhone(body);
  const city = readText(body, 'city', 'cidade', { min: 2, max: 100 });
  const message = readOptionalText(body, 'message', 'mensagem', 500);
  await query('INSERT INTO volunteers (id, name, phone, city, message) VALUES ($1, $2, $3, $4, $5)', [createId(), name, phone, city, message]);
  return reply(201, { ok: true });
});

// Números públicos: só o que foi confirmado por uma pessoa da equipe.
// Fase 3: formulário da página Contato. Assuntos fixos; o e-mail de resposta fica só no painel.
const CONTACT_SUBJECTS = {
  duvida: 'Dúvida',
  adocao: 'Adoção',
  doacao: 'Doação por PIX',
  ocorrencia: 'Achados e perdidos',
  parceria: 'Parceria (ONG, protetor, clínica ou petshop)',
  privacidade: 'Meus dados e privacidade',
  outro: 'Outro assunto'
};

route('POST', '/api/contact', { limit: 'submit' }, async ({ body, user }) => {
  if (isSpam(body)) return reply(201, { ok: true });
  const name = readText(body, 'name', 'nome', { min: 2, max: 100 });
  const email = readEmail(body);
  const subject = readChoice(body, 'subject', 'assunto', Object.keys(CONTACT_SUBJECTS));
  const message = readText(body, 'message', 'mensagem', { min: 10, max: 1500, multiline: true });
  if (body.acceptPrivacy !== true) throw new HttpError(400, 'Confirme que leu a Política de Privacidade para enviar a mensagem.');
  await query('INSERT INTO contact_messages (id, name, email, subject, message, user_id) VALUES ($1, $2, $3, $4, $5, $6)', [createId(), name, email, subject, message, user ? user.id : null]);
  notifier.notify({
    subject: `Nova mensagem pelo site: ${name}`,
    lines: [`Assunto: ${CONTACT_SUBJECTS[subject]}.`, 'O texto completo e o e-mail de resposta estão no painel, em Mensagens.'],
    section: 'mensagens'
  });
  return reply(201, { ok: true });
});

route('GET', '/api/stats', {}, async () => {
  const [row] = await query(`
    SELECT
      (SELECT COUNT(*) FROM pets WHERE status IN ('disponivel', 'reservado')) AS pets_available,
      (SELECT COUNT(*) FROM pets WHERE status = 'adotado') AS pets_adopted,
      (SELECT COUNT(*) FROM reports WHERE hidden = FALSE AND resolved_at IS NOT NULL) AS reunited,
      (SELECT COALESCE(SUM(amount_cents), 0) FROM donations WHERE status = 'confirmada') AS donated_cents,
      (SELECT COUNT(*) FROM donations WHERE status = 'confirmada') AS donations_count
  `);
  return reply(200, {
    petsAvailable: Number(row.pets_available),
    petsAdopted: Number(row.pets_adopted),
    reunited: Number(row.reunited),
    donatedCents: Number(row.donated_cents),
    donationsCount: Number(row.donations_count)
  });
});

// --- Painel (só admin) ---------------------------------------------------------

// Cada lista do painel: tabela (from), colunas (select), ordem (order) e as colunas onde a busca "texto" procura (search).
// Não há mais teto fixo de linhas: a lista é paginada (pagina/tamanho), com total e hasMore.
const ADMIN_LISTS = {
  pets: { from: 'pets', select: PET_COLUMNS, order: 'created_at DESC, id DESC', search: ['name', 'description', 'city'] },
  adoptions: {
    from: 'adoptions',
    select: 'id, name, phone, city, message, pet, pet_id AS "petId", housing, other_pets AS "otherPets", has_children AS "hasChildren", family_agrees AS "familyAgrees", status, moderation_note AS "moderationNote", moderated_at AS "moderatedAt", created_at AS "createdAt"',
    order: "(status = 'novo') DESC, created_at DESC, id DESC",
    search: ['name', 'phone', 'city', 'message', 'pet']
  },
  donations: {
    from: 'donations',
    select: 'id, name, email, amount_cents AS "amountCents", status, confirmed_at AS "confirmedAt", created_at AS "createdAt"',
    order: "(status = 'pendente') DESC, created_at DESC, id DESC",
    search: ['name', 'email']
  },
  reports: {
    from: 'reports',
    select: `id, status, name, animal, location, description,
    ${REPORT_PHOTO_SQL},
    to_char(date, 'YYYY-MM-DD') AS date, contact_phone AS "contactPhone", hidden,
    (resolved_at IS NOT NULL) AS resolved, created_at AS "createdAt"`,
    order: 'created_at DESC, id DESC',
    search: ['name', 'animal', 'location', 'description'],
    // Situações que o painel filtra no servidor (situacao=...). Cada uma é um trecho fixo de SQL, sem valor da requisição.
    situacoes: { abertas: 'hidden = FALSE AND resolved_at IS NULL', reencontrados: 'resolved_at IS NOT NULL', ocultas: 'hidden = TRUE' }
  },
  wiki: {
    from: 'wiki_articles',
    select: 'id, title, category, author, summary, status, created_at AS "createdAt"',
    order: "(status = 'em-analise') DESC, created_at DESC, id DESC",
    search: ['title', 'author', 'summary']
  },
  testimonials: {
    from: 'testimonials',
    select: 'id, name, role, text, status, created_at AS "createdAt"',
    order: "(status = 'em-analise') DESC, created_at DESC, id DESC",
    search: ['name', 'role', 'text']
  },
  partners: {
    from: 'partners',
    select: 'id, organization, partner_type AS "partnerType", phone, location, status, created_at AS "createdAt"',
    order: "(status = 'novo') DESC, created_at DESC, id DESC",
    search: ['organization', 'location', 'phone']
  },
  volunteers: {
    from: 'volunteers',
    select: 'id, name, phone, city, message, status, created_at AS "createdAt"',
    order: "(status = 'novo') DESC, created_at DESC, id DESC",
    search: ['name', 'phone', 'city', 'message']
  },
  contacts: {
    from: 'contact_messages',
    select: 'id, name, email, subject, message, status, created_at AS "createdAt"',
    order: "(status = 'nova') DESC, created_at DESC, id DESC",
    search: ['name', 'email', 'subject', 'message']
  },
  newsletter: {
    from: 'newsletter',
    select: 'email, created_at AS "createdAt", consent_at AS "consentAt", confirmed_at AS "confirmedAt"',
    order: 'created_at DESC, email DESC',
    search: ['email'],
    situacoes: { confirmados: 'confirmed_at IS NOT NULL', aguardando: 'confirmed_at IS NULL' }
  }
};

const STATUS_VALUES = {
  pets: PET_STATUSES,
  adoptions: ['novo', 'em-contato', 'aprovada', 'concluida', 'recusada'],
  donations: ['pendente', 'confirmada', 'cancelada'],
  wiki: ['em-analise', 'aprovado'],
  testimonials: ['em-analise', 'aprovado'],
  partners: ['novo', 'em-contato', 'ativo', 'descartado'],
  volunteers: ['novo', 'em-contato', 'ativo', 'descartado'],
  contacts: ['nova', 'respondida', 'arquivada']
};

// Os nomes de tabela vêm daqui, nunca da requisição.
const STATUS_SQL = {
  pets: 'UPDATE pets SET status = $2::text, updated_at = NOW() WHERE id = $1',
  adoptions: 'UPDATE adoptions SET status = $2::text, moderation_note = $3::text, moderated_at = NOW() WHERE id = $1 RETURNING pet_id AS "petId"',
  donations: "UPDATE donations SET status = $2::text, confirmed_at = CASE WHEN $2::text = 'confirmada' THEN COALESCE(confirmed_at, NOW()) ELSE NULL END WHERE id = $1",
  wiki: 'UPDATE wiki_articles SET status = $2::text WHERE id = $1',
  testimonials: 'UPDATE testimonials SET status = $2::text WHERE id = $1',
  partners: 'UPDATE partners SET status = $2::text WHERE id = $1',
  volunteers: 'UPDATE volunteers SET status = $2::text WHERE id = $1',
  contacts: 'UPDATE contact_messages SET status = $2::text WHERE id = $1'
};

// Apagar de vez: a política promete apagar os dados de quem pedir. Fotos de ocorrência saem junto (ON DELETE CASCADE).
const DELETE_SQL = {
  adoptions: 'DELETE FROM adoptions WHERE id = $1',
  reports: 'DELETE FROM reports WHERE id = $1',
  partners: 'DELETE FROM partners WHERE id = $1',
  volunteers: 'DELETE FROM volunteers WHERE id = $1',
  wiki: 'DELETE FROM wiki_articles WHERE id = $1',
  testimonials: 'DELETE FROM testimonials WHERE id = $1',
  contacts: 'DELETE FROM contact_messages WHERE id = $1'
};

function readPetFields(body) {
  return {
    name: readText(body, 'name', 'nome', { min: 2, max: 80 }),
    species: readChoice(body, 'species', 'espécie', PET_SPECIES),
    sex: readOptionalChoice(body, 'sex', 'sexo', PET_SEX),
    ageLabel: readOptionalText(body, 'ageLabel', 'idade', 40),
    size: readOptionalChoice(body, 'size', 'porte', PET_SIZES),
    ageBand: readOptionalChoice(body, 'ageBand', 'faixa de idade', PET_AGE_BANDS),
    description: readText(body, 'description', 'descrição', { min: 10, max: 1500, multiline: true }),
    city: readText(body, 'city', 'cidade', { min: 2, max: 100 }),
    status: readChoice(body, 'status', 'situação', PET_STATUSES)
  };
}

route('GET', '/api/admin/summary', { admin: true }, async () => {
  const [row] = await query(`
    SELECT
      (SELECT COUNT(*) FROM adoptions WHERE status = 'novo') AS adoptions_new,
      (SELECT COUNT(*) FROM donations WHERE status = 'pendente') AS donations_pending,
      (SELECT COUNT(*) FROM wiki_articles WHERE status = 'em-analise') AS wiki_pending,
      (SELECT COUNT(*) FROM testimonials WHERE status = 'em-analise') AS testimonials_pending,
      (SELECT COUNT(*) FROM partners WHERE status = 'novo') AS partners_new,
      (SELECT COUNT(*) FROM volunteers WHERE status = 'novo') AS volunteers_new,
      (SELECT COUNT(*) FROM contact_messages WHERE status = 'nova') AS contacts_new,
      (SELECT COUNT(*) FROM pets WHERE status IN ('disponivel', 'reservado')) AS pets_active,
      (SELECT COUNT(*) FROM reports WHERE hidden = FALSE AND resolved_at IS NULL) AS reports_open,
      (SELECT COUNT(*) FROM newsletter WHERE confirmed_at IS NOT NULL) AS newsletter_total
  `);
  return reply(200, {
    pixEnabled,
    emailAlerts: notifier.enabled,
    pending: {
      adoptions: Number(row.adoptions_new),
      donations: Number(row.donations_pending),
      wiki: Number(row.wiki_pending),
      testimonials: Number(row.testimonials_pending),
      partners: Number(row.partners_new),
      volunteers: Number(row.volunteers_new),
      contacts: Number(row.contacts_new)
    },
    totals: { petsActive: Number(row.pets_active), reportsOpen: Number(row.reports_open), newsletter: Number(row.newsletter_total) }
  });
});

// Botão "Enviar e-mail de teste": espera o envio de verdade e explica o motivo se falhar.
route('POST', '/api/admin/notify-test', { admin: true, limit: 'auth' }, async () => {
  if (!notifier.enabled) throw new HttpError(409, 'Os avisos por e-mail estão desligados: faltam SMTP_HOST e NOTIFY_EMAIL no arquivo .env.');
  try {
    await notifier.sendTest();
  } catch (error) {
    throw new HttpError(502, `Não foi possível enviar o e-mail de teste: ${error.message}.`);
  }
  return reply(200, { ok: true });
});

// Limpeza de registros antigos (Política de Privacidade, item 5). Só apaga o que já foi encerrado
// e tem mais de 12 meses. Doações confirmadas nunca entram: são registro do dinheiro recebido.
// As condições são constantes deste arquivo (nunca vêm do visitante), então podem ir direto no SQL.
const RETENTION_MONTHS = 12;
const RETENTION_RULES = [
  { key: 'adoptions', table: 'adoptions', where: "status IN ('concluida', 'recusada')", label: 'pedidos de adoção concluídos ou recusados' },
  { key: 'donations', table: 'donations', where: "status = 'cancelada'", label: 'doações canceladas' },
  { key: 'volunteers', table: 'volunteers', where: "status = 'descartado'", label: 'voluntários descartados' },
  { key: 'partners', table: 'partners', where: "status = 'descartado'", label: 'parceiros descartados' },
  { key: 'contacts', table: 'contact_messages', where: "status IN ('respondida', 'arquivada')", label: 'mensagens respondidas ou arquivadas' },
  // Ocorrência reencontrada: o prazo de 12 meses conta a partir do dia em que foi resolvida, não da publicação.
  { key: 'reports', table: 'reports', where: 'resolved_at IS NOT NULL', column: 'resolved_at', label: 'ocorrências reencontradas' }
];
const retentionFilter = (rule) => `${rule.where} AND ${rule.column ?? 'created_at'} < NOW() - make_interval(months => ${RETENTION_MONTHS})`;

route('GET', '/api/admin/cleanup', { admin: true }, async () => {
  const counts = {};
  for (const rule of RETENTION_RULES) {
    const [row] = await query(`SELECT COUNT(*) AS total FROM ${rule.table} WHERE ${retentionFilter(rule)}`);
    counts[rule.key] = Number(row.total);
  }
  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  return reply(200, { months: RETENTION_MONTHS, total, counts, rules: RETENTION_RULES.map(({ key, label }) => ({ key, label })) });
});

route('POST', '/api/admin/cleanup', { admin: true, limit: 'auth' }, async () => {
  const deleted = {};
  for (const rule of RETENTION_RULES) {
    const removed = await query(`DELETE FROM ${rule.table} WHERE ${retentionFilter(rule)} RETURNING id`);
    deleted[rule.key] = removed.length;
  }
  const total = Object.values(deleted).reduce((sum, value) => sum + value, 0);
  return reply(200, { ok: true, total, deleted });
});

const ADMIN_PET_MAX_BODY = 5_200_000;

async function getPet(id) {
  const [pet] = await query(`SELECT ${PET_COLUMNS} FROM pets WHERE id = $1`, [id]);
  return pet;
}

route('POST', '/api/admin/pets', { admin: true, maxBody: ADMIN_PET_MAX_BODY }, async ({ body }) => {
  const fields = readPetFields(body);
  const photos = readPhotoList(body.photos) || [];
  if (photos.some((photo) => photo.existingId)) throw new HttpError(400, 'Um pet novo só aceita fotos novas.');
  const id = createId();
  await withTransaction(async (db) => {
    await db.query(
      `INSERT INTO pets (id, name, species, sex, age_label, size, description, city, status, age_band)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, fields.name, fields.species, fields.sex, fields.ageLabel, fields.size, fields.description, fields.city, fields.status, fields.ageBand]
    );
    for (const [position, photo] of photos.entries()) await insertPhoto(db, { petId: id }, photo.buffer, position);
  });
  return reply(201, { pet: await getPet(id) });
});

route('PUT', '/api/admin/pets/:id', { admin: true, maxBody: ADMIN_PET_MAX_BODY }, async ({ body, params }) => {
  const fields = readPetFields(body);
  const photos = readPhotoList(body.photos);
  await withTransaction(async (db) => {
    const updated = await db.query(
      `UPDATE pets SET name = $2, species = $3, sex = $4, age_label = $5, size = $6, description = $7, city = $8, status = $9, age_band = $10, updated_at = NOW()
       WHERE id = $1 RETURNING id`,
      [params.id, fields.name, fields.species, fields.sex, fields.ageLabel, fields.size, fields.description, fields.city, fields.status, fields.ageBand]
    );
    if (!updated.rowCount) throw new HttpError(404, 'Pet não encontrado.');
    if (!photos) return;
    const owned = new Set((await db.query('SELECT id FROM photos WHERE pet_id = $1', [params.id])).rows.map((row) => row.id));
    const keep = photos.filter((photo) => photo.existingId).map((photo) => photo.existingId);
    if (keep.some((id) => !owned.has(id))) throw new HttpError(400, 'Lista de fotos inválida.');
    await db.query('DELETE FROM photos WHERE pet_id = $1 AND id <> ALL($2::text[])', [params.id, keep]);
    for (const [position, photo] of photos.entries()) {
      if (photo.existingId) await db.query('UPDATE photos SET position = $2 WHERE id = $1', [photo.existingId, position]);
      else await insertPhoto(db, { petId: params.id }, photo.buffer, position);
    }
  });
  return reply(200, { pet: await getPet(params.id) });
});

route('DELETE', '/api/admin/pets/:id', { admin: true }, async ({ params }) => {
  // As fotos vão junto (ON DELETE CASCADE).
  const rows = await query('DELETE FROM pets WHERE id = $1 RETURNING id', [params.id]);
  if (!rows.length) throw new HttpError(404, 'Pet não encontrado.');
  return reply(200, { ok: true });
});

route('PATCH', '/api/admin/reports/:id', { admin: true }, async ({ body, params }) => {
  const sets = [];
  if (typeof body.hidden === 'boolean') sets.push(`hidden = ${body.hidden ? 'TRUE' : 'FALSE'}`);
  if (typeof body.resolved === 'boolean') sets.push(body.resolved ? 'resolved_at = COALESCE(resolved_at, NOW())' : 'resolved_at = NULL');
  if (!sets.length) throw new HttpError(400, 'Nada para atualizar.');
  const rows = await query(`UPDATE reports SET ${sets.join(', ')} WHERE id = $1 RETURNING id`, [params.id]);
  if (!rows.length) throw new HttpError(404, 'Ocorrência não encontrada.');
  return reply(200, { ok: true });
});

// Filtros: status (só nos recursos que têm situação) e texto (contém, nas colunas de busca da lista). Ex.: ?status=novo&texto=bolt&pagina=2
route('GET', '/api/admin/:resource', { admin: true }, async ({ params, url }) => {
  const list = lookup(ADMIN_LISTS, params.resource);
  if (!list) throw new HttpError(404, 'Rota não encontrada.');
  const page = readPage(url);
  const filters = sqlFilters();
  filters.add((n) => `status = $${n}`, readFilterChoice(url, 'status', STATUS_VALUES[params.resource] || []));
  const situacoes = list.situacoes || {};
  const situacao = readFilterChoice(url, 'situacao', Object.keys(situacoes));
  if (situacao) filters.where.push(situacoes[situacao]);
  filters.add((n) => `(${list.search.map((column) => `${column} ILIKE $${n}`).join(' OR ')})`, containsPattern(readFilterText(url, 'texto')));
  const { rows, ...meta } = await listPage({
    from: list.from, select: list.select, where: filters.where, params: filters.params, order: list.order, page
  });
  return reply(200, { items: rows, ...meta });
});

route('PATCH', '/api/admin/:resource/:id', { admin: true }, async ({ body, params }) => {
  const statuses = lookup(STATUS_VALUES, params.resource);
  if (!statuses) throw new HttpError(404, 'Rota não encontrada.');
  const status = readChoice(body, 'status', 'situação', statuses);
  // Na moderação de adoção, o motivo é opcional e só o moderador vê. Cada mudança substitui o motivo anterior.
  const values = params.resource === 'adoptions' ? [params.id, status, readOptionalText(body, 'note', 'motivo', 500)] : [params.id, status];
  // Mudar a situação e marcar o pet como adotado acontecem juntos: ou as duas coisas, ou nenhuma.
  await withTransaction(async (db) => {
    const result = await db.query(STATUS_SQL[params.resource], values);
    if (!result.rowCount) throw new HttpError(404, 'Registro não encontrado.');
    // Adoção concluída marca o pet como adotado, e ele passa a contar nos números públicos.
    if (params.resource === 'adoptions' && status === 'concluida' && result.rows[0]?.petId) {
      await db.query("UPDATE pets SET status = 'adotado', updated_at = NOW() WHERE id = $1", [result.rows[0].petId]);
    }
  });
  return reply(200, { ok: true });
});

// Pede a confirmação a quem ainda não confirmou (cadastros antigos sem aceite, ou inscrições paradas). Manda até 50 por
// clique e diz quantos faltam. Não manda de novo para quem ainda tem um link válido.
route('POST', '/api/admin/newsletter/pedir-confirmacao', { admin: true, limit: 'auth' }, async () => {
  if (!notifier.accountsEnabled) throw new HttpError(503, 'O envio de e-mail não está configurado agora.');
  const pendentes = await query(
    'SELECT email FROM newsletter WHERE confirmed_at IS NULL AND (confirm_expires_at IS NULL OR confirm_expires_at < NOW()) ORDER BY created_at, email'
  );
  const lote = pendentes.slice(0, 50);
  let enviados = 0;
  let falhas = 0;
  for (const { email } of lote) {
    try {
      await sendNewsletterLink(email, { consent: false });
      enviados += 1;
    } catch (error) {
      falhas += 1;
      console.error(`[avisos] pedido de confirmação da newsletter não enviado: ${error.message}`);
    }
  }
  return reply(200, { ok: true, enviados, falhas, restantes: pendentes.length - lote.length });
});

// Tirar um e-mail da newsletter pelo painel (quem pediu para sair, ou cadastro feito por engano).
route('POST', '/api/admin/newsletter/remover', { admin: true }, async ({ body }) => {
  const email = readEmail(body);
  const rows = await query('DELETE FROM newsletter WHERE email = $1 RETURNING email', [email]);
  if (!rows.length) throw new HttpError(404, 'Este e-mail não está na lista.');
  return reply(200, { ok: true });
});

route('DELETE', '/api/admin/:resource/:id', { admin: true }, async ({ params }) => {
  const sql = lookup(DELETE_SQL, params.resource);
  if (!sql) throw new HttpError(404, 'Rota não encontrada.');
  const result = await pool.query(sql, [params.id]);
  if (!result.rowCount) throw new HttpError(404, 'Registro não encontrado.');
  return reply(200, { ok: true });
});

async function handleApi(req, res, url) {
  if (!limiters.general(clientIp(req))) throw new HttpError(429, 'Muitas requisições. Tente novamente em instantes.');

  let matched = null;
  let pathExists = false;
  for (const candidate of routes) {
    const match = candidate.matcher.exec(url.pathname);
    if (!match) continue;
    pathExists = true;
    if (candidate.method === req.method) {
      matched = { ...candidate, params: match.groups || {} };
      break;
    }
  }
  if (!matched) throw new HttpError(pathExists ? 405 : 404, pathExists ? 'Método não permitido.' : 'Rota não encontrada.');

  const { options, handler, params } = matched;
  if (req.method !== 'GET') {
    if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'A requisição deve usar application/json.');
    const origin = req.headers.origin;
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host;
      } catch (error) {
        originHost = '';
      }
      if (originHost !== req.headers.host) throw new HttpError(403, 'Origem não autorizada.');
    }
  }

  if (options.limit && !limiters[options.limit](clientIp(req))) throw new HttpError(429, 'Muitas tentativas. Aguarde alguns minutos e tente de novo.');

  let user = null;
  if (!options.raw) user = await currentUser(req);
  if (options.admin) {
    if (!user) throw new HttpError(401, 'Faça login para continuar.');
    if (user.role !== 'admin') throw new HttpError(403, 'Esta conta não tem acesso ao painel.');
  }

  const body = req.method === 'GET' || req.method === 'DELETE' ? {} : await readBody(req, options.maxBody || 20_000);
  const result = await handler({ req, res, url, body, params, user });
  json(res, result.status, result.body, result.headers);
}

// ---------------------------------------------------------------------------
// Arquivos estáticos e fotos
// ---------------------------------------------------------------------------

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2'
};

async function serveFile(req, res, baseDir, relativePath, extraHeaders = {}) {
  let decoded;
  try {
    decoded = decodeURIComponent(relativePath);
  } catch (error) {
    throw new HttpError(400, 'Endereço inválido.');
  }
  if (decoded.includes('\0')) throw new HttpError(400, 'Endereço inválido.');
  const filePath = path.resolve(baseDir, `.${decoded}`);
  if (!filePath.startsWith(`${baseDir}${path.sep}`)) throw new HttpError(403, 'Acesso negado.');
  let content;
  try {
    content = await fs.readFile(filePath);
  } catch (error) {
    throw new HttpError(404, 'Arquivo não encontrado.');
  }
  const extension = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': CONTENT_TYPES[extension] || 'application/octet-stream',
    'Content-Length': content.length,
    ...securityHeaders(),
    ...extraHeaders
  });
  res.end(req.method === 'HEAD' ? undefined : content);
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Método não permitido.');
  const aliases = { '/': '/index.html', '/admin': '/admin.html', '/admin/': '/admin.html', '/moderacao': '/moderacao.html', '/moderacao/': '/moderacao.html' };
  const requestedPath = aliases[url.pathname] || url.pathname;
  const extension = path.extname(requestedPath).toLowerCase();
  const headers = {};
  if (['.html', '.js', '.css'].includes(extension)) headers['Cache-Control'] = 'no-cache';
  else headers['Cache-Control'] = 'public, max-age=86400';
  if (['/admin.html', '/moderacao.html'].includes(requestedPath)) headers['X-Robots-Tag'] = 'noindex, nofollow';
  await serveFile(req, res, frontendDir, requestedPath, headers);
}

// As fotos ficam no banco. Os endereços têm 128 bits aleatórios e nunca mudam, então o navegador pode guardá-las por um ano.
// Foto de pet oculto ou de ocorrência ocultada só abre para o moderador logado: ocultar de verdade tira do ar.
async function serveMedia(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Método não permitido.');
  const id = url.pathname.slice(PHOTO_URL_PREFIX.length);
  if (!/^[a-f0-9]{32}$/.test(id)) throw new HttpError(404, 'Foto não encontrada.');
  const [photo] = await query(
    `SELECT ph.data, COALESCE(p.status = 'oculto', FALSE) OR COALESCE(r.hidden, FALSE) AS restricted
     FROM photos ph LEFT JOIN pets p ON p.id = ph.pet_id LEFT JOIN reports r ON r.id = ph.report_id
     WHERE ph.id = $1`,
    [id]
  );
  if (!photo) throw new HttpError(404, 'Foto não encontrada.');
  if (photo.restricted) {
    const user = await currentUser(req);
    if (!user || user.role !== 'admin') throw new HttpError(404, 'Foto não encontrada.');
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': photo.data.length,
      'Cache-Control': 'private, no-store',
      ...securityHeaders()
    });
    res.end(req.method === 'HEAD' ? undefined : photo.data);
    return;
  }
  // Foto pública: o navegador guarda, mas confere com o servidor antes de usar (no-cache + ETag). Assim, quando a
  // moderação oculta o pet ou a ocorrência, a cópia guardada no navegador deixa de valer na próxima vez que aparecer.
  const etag = `"${id}"`;
  const headers = { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-cache', ETag: etag, ...securityHeaders() };
  const asked = String(req.headers['if-none-match'] || '').split(',').map((item) => item.trim());
  if (asked.includes(etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': photo.data.length });
  res.end(req.method === 'HEAD' ? undefined : photo.data);
}

const server = createServer(async (req, res) => {
  try {
    let url;
    try {
      url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    } catch (error) {
      throw new HttpError(400, 'Endereço inválido.');
    }
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (url.pathname.startsWith(PHOTO_URL_PREFIX)) await serveMedia(req, res, url);
    else await serveStatic(req, res, url);
  } catch (error) {
    sendError(res, error);
  }
});

export {
  pool,
  ensureSchema,
  cleanText,
  validEmail,
  validDonationAmount,
  createPasswordHash,
  passwordMatches,
  normalizePhone,
  buildPixPayload,
  crc16
};

// Contas que nunca confirmaram o e-mail são apagadas depois de 7 dias, como diz a Política. A limpeza roda sozinha,
// um minuto depois de subir e depois de tempos em tempos (6 horas), sem depender de alguém se cadastrar.
// UNCONFIRMED_PURGE_MS existe só para os testes; em produção ele é ignorado (ver config.js).
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const UNCONFIRMED_PURGE_MS = isProduction ? SIX_HOURS_MS : Number(process.env.UNCONFIRMED_PURGE_MS || SIX_HOURS_MS);

async function purgeUnconfirmedAccounts() {
  await query("DELETE FROM users WHERE pending_confirmation = TRUE AND created_at < NOW() - INTERVAL '7 days'");
}

// Newsletter: quem não confirmou em 30 dias, contados do último pedido de confirmação, sai da tabela. Quem ainda não
// recebeu pedido nenhum (cadastro antigo, sem data) fica até o painel pedir a confirmação.
async function purgeUnconfirmedNewsletter() {
  await query("DELETE FROM newsletter WHERE confirmed_at IS NULL AND confirmation_requested_at < NOW() - INTERVAL '30 days'");
}

function startUnconfirmedPurge() {
  const run = () => Promise.all([purgeUnconfirmedAccounts(), purgeUnconfirmedNewsletter()])
    .catch((error) => console.error('Limpeza de contas ou newsletter não confirmadas falhou:', error.message));
  setTimeout(run, 60_000).unref();
  setInterval(run, UNCONFIRMED_PURGE_MS).unref();
}

const isDirectExecution = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

function startServer() {
  server.requestTimeout = 30_000;
  server.listen(port, () => {
    console.log(`NeoPetCare em http://localhost:${port}`);
    console.log(pixEnabled ? 'PIX configurado.' : 'PIX ainda não configurado: defina PIX_KEY e PIX_RECEIVER_NAME no .env para abrir as doações.');
  });
}

if (isDirectExecution) {
  process.on('unhandledRejection', (error) => console.error('Erro não tratado:', error));
  for (const warning of configWarnings()) console.warn(`[configuração] ${warning}`);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      console.log('Encerrando...');
      server.close();
      pool.end().finally(() => process.exit(0));
      setTimeout(() => process.exit(0), 3000).unref();
    });
  }
  startServer();
  connectWithRetry();
  startUnconfirmedPurge();
}
