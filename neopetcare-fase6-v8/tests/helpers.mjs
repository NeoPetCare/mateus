// Sobe um PostgreSQL em memória (PGlite) e o servidor do NeoPetCare para os testes.
// Não precisa de Postgres instalado: `npm install` e `npm test` bastam.
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import net from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';

export const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
    probe.on('error', reject);
  });
}

export async function startStack(extraEnv = {}) {
  const dbPort = await freePort();
  const appPort = await freePort();
  const db = await PGlite.create();
  const dbServer = new PGLiteSocketServer({ db, port: dbPort, host: '127.0.0.1', maxConnections: 5 });
  await dbServer.start();

  const dataDir = await mkdtemp(path.join(tmpdir(), 'neopetcare-test-'));
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PORT: String(appPort),
    DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${dbPort}/postgres`,
    DATABASE_POOL_MAX: '1',
    PIX_KEY: 'pix@neopetcare.test',
    PIX_RECEIVER_NAME: 'Neo Pet Care',
    PIX_CITY: 'Tres Marias',
    ...extraEnv
  };

  const base = `http://127.0.0.1:${appPort}`;
  let log = '';
  let app;
  let appExited = true;

  async function launchApp() {
    appExited = false;
    app = spawn(process.execPath, ['server.js'], { cwd: projectDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.on('data', (chunk) => { log += chunk; });
    app.stderr.on('data', (chunk) => { log += chunk; });
    app.on('exit', () => { appExited = true; });
    for (let attempt = 0; attempt < 150; attempt += 1) {
      try {
        const response = await fetch(`${base}/api/health`);
        const data = await response.json();
        if (response.ok && data.schema) return;
      } catch (error) {
        // servidor ainda subindo
      }
      await sleep(100);
    }
    throw new Error(`O servidor não ficou pronto.\n${log}`);
  }

  await launchApp();

  return {
    base,
    env,
    getLog: () => log,
    isAppRunning: () => !appExited,
    // Desliga o servidor à força e sobe de novo no mesmo banco, como um reinício do computador.
    async restartApp() {
      app.kill('SIGKILL');
      for (let attempt = 0; attempt < 50 && !appExited; attempt += 1) await sleep(50);
      await launchApp();
    },
    dbQuery: (text, params) => db.query(text, params),
    dbPort,
    async killDatabase() {
      await dbServer.stop().catch(() => {});
      await db.close().catch(() => {});
    },
    async stop() {
      app.kill('SIGKILL');
      await dbServer.stop().catch(() => {});
      await db.close().catch(() => {});
      await rm(dataDir, { recursive: true, force: true });
    }
  };
}

// Cliente HTTP mínimo que guarda o cookie de sessão.
export function createClient(base) {
  let cookie = '';
  async function request(method, urlPath, body, headers = {}) {
    const response = await fetch(base + urlPath, {
      method,
      headers: {
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json' }),
        ...(cookie ? { Cookie: cookie } : {}),
        ...headers
      },
      body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body ?? {})
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0].startsWith('sid=') && setCookie.includes('Max-Age=0') ? '' : setCookie.split(';')[0];
    let data = null;
    try {
      data = await response.json();
    } catch (error) {
      data = null;
    }
    return { status: response.status, data, headers: response.headers };
  }
  return {
    get: (p, h) => request('GET', p, undefined, h),
    post: (p, b, h) => request('POST', p, b, h),
    put: (p, b, h) => request('PUT', p, b, h),
    patch: (p, b, h) => request('PATCH', p, b, h),
    delete: (p, h) => request('DELETE', p, undefined, h)
  };
}

// Conta comum já confirmada, com login feito. Pedir adoção exige conta, então os testes de adoção usam uma destas.
export async function loggedInAccount(stack, { id, name, email, password }) {
  const { createPasswordHash } = await import('../server.js');
  await stack.dbQuery("INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, 'x:y', 'user')", [id, name, email]);
  await stack.dbQuery('UPDATE users SET password_hash = $1 WHERE id = $2', [await createPasswordHash(password), id]);
  const client = createClient(stack.base);
  const login = await client.post('/api/auth/login', { email, password });
  if (login.status !== 200) throw new Error(`login de teste falhou (${login.status})`);
  return client;
}

// JPEG mínimo e válido (1x1 pixel) para testar o envio de fotos.
export const TINY_JPEG_DATA_URI = `data:image/jpeg;base64,${Buffer.concat([
  Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////', 'base64'),
  Buffer.alloc(400, 0)
]).toString('base64')}`;

// JPEG falso porém aceito pelo servidor (só confere o início do arquivo). Seeds diferentes dão fotos diferentes.
export function jpegDataUri(seed = 1) {
  return `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, seed)]).toString('base64')}`;
}

// Servidor SMTP de mentira: aceita qualquer e-mail e guarda o que recebeu, para os testes dos avisos.
export async function startSmtpSink() {
  const messages = [];
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.on('error', () => {});
    let buffer = '';
    let inData = false;
    let current = { mailFrom: '', rcpt: [], raw: '' };
    const reply = (line) => socket.write(`${line}\r\n`);
    reply('220 sink ESMTP pronto');
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          current.raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 5);
          inData = false;
          messages.push(current);
          current = { mailFrom: '', rcpt: [], raw: '' };
          reply('250 OK na fila');
          continue;
        }
        const newline = buffer.indexOf('\r\n');
        if (newline === -1) return;
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 2);
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO') || upper.startsWith('HELO')) { reply('250-sink'); reply('250 8BITMIME'); }
        else if (upper.startsWith('MAIL FROM')) { current.mailFrom = line; reply('250 OK'); }
        else if (upper.startsWith('RCPT TO')) { current.rcpt.push(line); reply('250 OK'); }
        else if (upper === 'DATA') { inData = true; reply('354 pode enviar'); }
        else if (upper === 'QUIT') { reply('221 tchau'); socket.end(); }
        else if (upper === 'RSET' || upper === 'NOOP') reply('250 OK');
        else reply('502 comando desconhecido');
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const connections = new Set();
  server.on('connection', (socket) => { connections.add(socket); socket.on('close', () => connections.delete(socket)); });
  return {
    port: server.address().port,
    messages,
    async close() {
      for (const socket of connections) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
    // Espera até chegarem `count` e-mails (ou estoura o tempo).
    async waitFor(count, timeoutMs = 4000) {
      const until = Date.now() + timeoutMs;
      while (messages.length < count && Date.now() < until) await sleep(40);
      return messages.length >= count;
    }
  };
}

// Lê um e-mail bruto: assunto e corpo já decodificados (UTF-8, quoted-printable ou base64).
export function decodeMail(raw) {
  const [head, ...rest] = raw.split('\r\n\r\n');
  const unfolded = head.replace(/\r\n[ \t]+/g, ' ');
  const header = (name) => (unfolded.match(new RegExp(`^${name}:\\s*(.*)$`, 'im')) || [])[1] || '';
  const decodeWords = (text) => text.replace(/(\?=)\s+(=\?UTF-8\?)/gi, '$1$2').replace(/=\?UTF-8\?([QB])\?([^?]*)\?=/gi, (_, kind, data) =>
    (kind.toUpperCase() === 'B'
      ? Buffer.from(data, 'base64')
      : Buffer.from(data.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (__, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1')
    ).toString('utf8'));
  const encoding = header('Content-Transfer-Encoding').toLowerCase();
  let body = rest.join('\r\n\r\n');
  if (encoding === 'base64') body = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  else if (encoding === 'quoted-printable') {
    body = Buffer.from(body.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString('utf8');
  }
  return { subject: decodeWords(header('Subject')).replace(/ /g, ' '), to: header('To'), from: header('From'), body: body.replace(/ /g, ' ') };
}
