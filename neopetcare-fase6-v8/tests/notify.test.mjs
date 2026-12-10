import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { startStack, createClient, projectDir, jpegDataUri, startSmtpSink, decodeMail, loggedInAccount } from './helpers.mjs';
import { friendlyReason, createNotifier } from '../notify.js';

const execFileAsync = promisify(execFile);
const ADMIN = { name: 'Moderador Teste', email: 'admin@neopetcare.test', password: 'senha-forte-123' };
const MODERATION_EMAIL = 'moderacao@neopetcare.test';
const TRIAGE = { housing: 'apartamento', otherPets: 'nao', hasChildren: true, familyAgrees: 'sim', acceptCommitment: true };

async function loginAdmin(stack) {
  await execFileAsync(process.execPath, ['scripts/create-admin.js'], {
    cwd: projectDir,
    env: { ...stack.env, ADMIN_NAME: ADMIN.name, ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password },
    timeout: 30_000
  });
  const admin = createClient(stack.base);
  assert.equal((await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password })).status, 200);
  return admin;
}

async function createPet(admin, name = 'Mel') {
  const created = await admin.post('/api/admin/pets', { name, species: 'gato', city: 'Três Marias, MG', status: 'disponivel', description: 'Gata dócil, resgatada na rua e já vacinada.', photos: [jpegDataUri(1)] });
  assert.equal(created.status, 201);
  return created.data.pet.id;
}

describe('avisos por e-mail', () => {
  let sink;
  let stack;
  let admin;
  let anon;
  let visitor;
  let petId;

  before(async () => {
    sink = await startSmtpSink();
    stack = await startStack({
      RATE_LIMIT_SCALE: '1000',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: String(sink.port), SMTP_SECURE: 'false',
      NOTIFY_EMAIL: MODERATION_EMAIL, PUBLIC_URL: 'https://neopetcare.example',
      NOTIFY_MAX_PER_HOUR: '4'
    });
    admin = await loginAdmin(stack);
    anon = createClient(stack.base);
    // Pedir adoção exige conta: o "visitante" dos testes de adoção é uma conta logada.
    visitor = await loggedInAccount(stack, { id: 'u-visitante', name: 'Ana Souza', email: 'ana.souza@exemplo.com', password: 'senha-visitante-1' });
    petId = await createPet(admin);
  });

  after(async () => {
    await stack.stop();
    await sink.close();
  });

  test('o painel informa que os avisos estão ligados, e o e-mail de teste chega (1 de 4 do limite)', async () => {
    assert.equal((await admin.get('/api/admin/summary')).data.emailAlerts, true);
    const response = await admin.post('/api/admin/notify-test', {});
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.ok(await sink.waitFor(1));
    const mail = decodeMail(sink.messages[0].raw);
    assert.equal(mail.subject, '[NeoPetCare] E-mail de teste');
    assert.match(mail.to, new RegExp(MODERATION_EMAIL));
  });

  test('só a moderação logada pode disparar o e-mail de teste', async () => {
    const before = sink.messages.length;
    assert.ok([401, 403].includes((await anon.post('/api/admin/notify-test', {})).status));
    await sleep(150);
    assert.equal(sink.messages.length, before);
  });

  test('pedido de adoção gera aviso com resumo e link do painel, sem telefone nem mensagem', async () => {
    const before = sink.messages.length;
    const response = await visitor.post('/api/adoptions', {
      petId, name: 'Ana Souza', phone: '(38) 99999-1234', city: 'Três Marias', message: 'Texto privado da mensagem de adoção.', ...TRIAGE
    });
    assert.equal(response.status, 201);
    assert.ok(await sink.waitFor(before + 1));
    const raw = sink.messages[before];
    const mail = decodeMail(raw.raw);
    assert.equal(mail.subject, '[NeoPetCare] Novo pedido de adoção: Mel');
    assert.match(mail.body, /Ana Souza, de Três Marias, quer adotar Mel\./);
    assert.match(mail.body, /https:\/\/neopetcare\.example\/admin#adocoes/);
    assert.ok(!mail.body.includes('99999') && !mail.body.includes('Texto privado'), 'o e-mail não leva telefone nem mensagem');
    assert.ok(!raw.raw.includes('99999'), 'nem em outra parte do e-mail');
  });

  test('o destinatário é sempre o e-mail da moderação, nunca um e-mail digitado por visitante (e a doação gera aviso em reais)', async () => {
    const before = sink.messages.length;
    const donation = await anon.post('/api/donations', { name: 'João Doador', email: 'joao.doador@exemplo.com', amount: 2500 });
    assert.equal(donation.status, 201);
    assert.ok(await sink.waitFor(before + 1));
    const raw = sink.messages[before];
    const mail = decodeMail(raw.raw);
    assert.equal(mail.subject, '[NeoPetCare] Nova doação por PIX para conferir: R$ 25,00');
    assert.match(mail.body, /admin#doacoes/);
    assert.equal(raw.rcpt.length, 1);
    assert.match(raw.rcpt[0], new RegExp(MODERATION_EMAIL));
    assert.ok(!raw.raw.includes('joao.doador@exemplo.com'), 'o e-mail do doador não aparece no aviso');
  });

  test('teto por hora: depois do limite o pedido continua valendo e só o aviso deixa de sair', async () => {
    // Já saíram 3 (teste, adoção, doação). O limite é 4: a ocorrência abaixo ainda gera aviso, a seguinte não.
    const before = sink.messages.length;
    const first = await anon.post('/api/reports', { status: 'perdido', name: 'Bolt', animal: 'Cachorro', location: 'Centro, Três Marias', description: 'Cachorro preto com coleira azul.', date: new Date().toISOString().slice(0, 10), contactPhone: '38988887777', acceptPublicPhone: true });
    assert.equal(first.status, 201);
    assert.ok(await sink.waitFor(before + 1));
    const mail = decodeMail(sink.messages[before].raw);
    assert.equal(mail.subject, '[NeoPetCare] Nova ocorrência (perdido): Bolt');
    assert.match(mail.body, /admin#achados/);

    const second = await anon.post('/api/reports', { status: 'encontrado', name: 'Gato cinza', animal: 'Gato', location: 'Bairro Novo', description: 'Gato cinza muito manso.', date: new Date().toISOString().slice(0, 10), contactPhone: '38977776666', acceptPublicPhone: true });
    assert.equal(second.status, 201, 'a ocorrência é publicada normalmente');
    await sleep(500);
    assert.equal(sink.messages.length, before + 1, 'mas o 5º aviso da hora não é enviado');
    assert.match(stack.getLog(), /limite de 4 e-mails por hora/);
    assert.equal((await anon.get('/api/reports')).data.reports.length, 2);
  });
});

describe('avisos por e-mail com o servidor de e-mail fora do ar', () => {
  let stack;
  let admin;
  let anon;
  let visitor;
  let petId;

  before(async () => {
    // Porta onde ninguém escuta: toda tentativa de envio falha.
    const closed = await startSmtpSink();
    const deadPort = closed.port;
    await closed.close();
    stack = await startStack({
      RATE_LIMIT_SCALE: '1000', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(deadPort), SMTP_SECURE: 'false',
      NOTIFY_EMAIL: MODERATION_EMAIL, NOTIFY_RETRY_DELAYS_MS: '0,50,100'
    });
    admin = await loginAdmin(stack);
    anon = createClient(stack.base);
    visitor = await loggedInAccount(stack, { id: 'u-visitante', name: 'Ana Souza', email: 'ana.souza@exemplo.com', password: 'senha-visitante-1' });
    petId = await createPet(admin);
  });

  after(async () => {
    await stack.stop();
  });

  test('o visitante nunca percebe a falha: o pedido é gravado e a resposta é imediata', async () => {
    const started = Date.now();
    const response = await visitor.post('/api/adoptions', { petId, name: 'Ana Souza', phone: '38999991234', city: 'Três Marias', message: 'Quero muito adotar a Mel.', ...TRIAGE });
    assert.equal(response.status, 201);
    assert.ok(Date.now() - started < 1500, 'não esperou o e-mail');
    assert.equal((await admin.get('/api/admin/adoptions')).data.items.length, 1);
  });

  test('a falha fica registrada no log, sem senha nem dados do visitante', async () => {
    const deadline = Date.now() + 4000;
    while (!/\[avisos\] não foi possível enviar/.test(stack.getLog()) && Date.now() < deadline) await sleep(50);
    assert.match(stack.getLog(), /\[avisos\] não foi possível enviar o e-mail \(não consegui conectar ao servidor de e-mail/);
    assert.ok(!stack.getLog().includes('Ana Souza'));
    assert.equal(stack.isAppRunning(), true);
  });

  test('o botão de teste explica o motivo da falha', async () => {
    const response = await admin.post('/api/admin/notify-test', {});
    assert.equal(response.status, 502);
    assert.match(response.data.error, /não consegui conectar ao servidor de e-mail \(confira SMTP_HOST e SMTP_PORT\)/);
  });
});

describe('avisos por e-mail desligados', () => {
  let stack;
  let admin;
  let visitor;
  let petId;

  before(async () => {
    stack = await startStack({ RATE_LIMIT_SCALE: '1000' });
    admin = await loginAdmin(stack);
    visitor = await loggedInAccount(stack, { id: 'u-visitante', name: 'Ana Souza', email: 'ana.souza@exemplo.com', password: 'senha-visitante-1' });
    petId = await createPet(admin);
  });

  after(async () => {
    await stack.stop();
  });

  test('sem SMTP_HOST e NOTIFY_EMAIL tudo funciona normalmente, só sem e-mail', async () => {
    assert.equal((await admin.get('/api/admin/summary')).data.emailAlerts, false);
    const response = await visitor.post('/api/adoptions', { petId, name: 'Ana Souza', phone: '38999991234', city: 'Três Marias', message: 'Quero muito adotar a Mel.', ...TRIAGE });
    assert.equal(response.status, 201);
  });

  test('o botão de teste diz o que falta configurar', async () => {
    const response = await admin.post('/api/admin/notify-test', {});
    assert.equal(response.status, 409);
    assert.match(response.data.error, /SMTP_HOST e NOTIFY_EMAIL/);
  });
});

describe('módulo de avisos (sem servidor)', () => {
  test('só liga com servidor E destinatário válido', () => {
    assert.equal(createNotifier({ env: {} }).enabled, false);
    assert.equal(createNotifier({ env: { SMTP_HOST: 'smtp.exemplo.com' } }).enabled, false);
    assert.equal(createNotifier({ env: { NOTIFY_EMAIL: 'a@b.co' } }).enabled, false);
    assert.equal(createNotifier({ env: { SMTP_HOST: 'smtp.exemplo.com', NOTIFY_EMAIL: 'isso-nao-e-email' } }).enabled, false);
    assert.equal(createNotifier({ env: { SMTP_HOST: 'smtp.exemplo.com', NOTIFY_EMAIL: 'a@b.co' } }).enabled, true);
  });

  test('os motivos de falha viram frases acionáveis', () => {
    assert.match(friendlyReason({ code: 'EAUTH' }), /usuário ou a senha/);
    assert.match(friendlyReason({ code: 'ECONNREFUSED' }), /SMTP_HOST e SMTP_PORT/);
    assert.match(friendlyReason({ code: 'EENVELOPE' }), /NOTIFY_EMAIL/);
    assert.match(friendlyReason(new Error('algo estranho')), /recusou o envio/);
  });
});
