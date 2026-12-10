import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { crc16 } from '../server.js';
import { createHash } from 'node:crypto';
import { startStack, createClient, projectDir, jpegDataUri, startSmtpSink, decodeMail, loggedInAccount } from './helpers.mjs';

const ADMIN = { name: 'Moderador Teste', email: 'admin@neopetcare.test', password: 'senha-forte-123' };

// Os e-mails de conta e de newsletter saem em segundo plano: a resposta do cadastro não espera o SMTP. Por isso o
// teste lê o link do próximo e-mail ainda não lido para aquele endereço (e para aquele tipo de link), esperando até 3 s.
const readMails = new WeakSet();
async function tokenFromNextMail(sink, address, param) {
  const deadline = Date.now() + 3000;
  for (;;) {
    for (const mail of sink.messages) {
      if (readMails.has(mail) || !mail.rcpt.some((line) => line.includes(`<${address}>`))) continue;
      const match = decodeMail(mail.raw).body.match(new RegExp(`${param}=([a-f0-9]{64})`));
      if (match) {
        readMails.add(mail);
        return match[1];
      }
    }
    if (Date.now() > deadline) assert.fail(`nenhum e-mail com ${param}= chegou para ${address}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
// Dá tempo para um envio em segundo plano que NÃO deve acontecer aparecer, antes de afirmar que nada saiu.
const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

const execFileAsync = promisify(execFile);

// Precisa ser assíncrono: o banco de teste roda neste mesmo processo, e um spawnSync o travaria.
async function runCreateAdmin(stack, credentials = ADMIN) {
  try {
    const { stdout } = await execFileAsync(process.execPath, ['scripts/create-admin.js'], {
      cwd: projectDir,
      env: { ...stack.env, ADMIN_NAME: credentials.name, ADMIN_EMAIL: credentials.email, ADMIN_PASSWORD: credentials.password },
      timeout: 30_000
    });
    return { ok: true, stdout };
  } catch (error) {
    return { ok: false, stdout: error.stdout || '', stderr: error.stderr || '' };
  }
}

async function createAdminAccount(stack) {
  const result = await runCreateAdmin(stack);
  assert.ok(result.ok, `create-admin falhou: ${result.stdout}${result.stderr}`);
}

describe('API do NeoPetCare', () => {
  let stack;
  let anon;
  let admin;

  before(async () => {
    stack = await startStack({ RATE_LIMIT_SCALE: '1000' });
    await createAdminAccount(stack);
    anon = createClient(stack.base);
    admin = createClient(stack.base);
    const login = await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
    assert.equal(login.status, 200);
    assert.equal(login.data.user.role, 'admin');
  });

  after(async () => {
    await stack.stop();
  });

  test('saúde, configuração e listas vazias no começo', async () => {
    const health = await anon.get('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.schema, true);
    const config = await anon.get('/api/config');
    assert.equal(config.data.pixEnabled, true);
    assert.equal(config.data.pixReceiverName, 'Neo Pet Care');
    assert.deepEqual((await anon.get('/api/pets')).data.pets, []);
    assert.deepEqual((await anon.get('/api/wiki/articles')).data.articles, []);
    assert.deepEqual((await anon.get('/api/testimonials')).data.testimonials, []);
    const reports = (await anon.get('/api/reports')).data;
    assert.deepEqual(reports.reports, []);
    assert.equal(reports.hasMore, false);
    assert.deepEqual((await anon.get('/api/stats')).data, { petsAvailable: 0, petsAdopted: 0, reunited: 0, donatedCents: 0, donationsCount: 0 });
  });

  test('o schema pode ser aplicado de novo sem erro (idempotente)', async () => {
    // O script de criar admin aplica o schema de novo e atualiza a conta existente em vez de duplicá-la.
    const again = await runCreateAdmin(stack, { ...ADMIN, name: 'Nome Atualizado' });
    assert.ok(again.ok, again.stderr);
    const { rows } = await stack.dbQuery("SELECT name, role FROM users WHERE email = $1", [ADMIN.email]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Nome Atualizado');
    assert.equal(rows[0].role, 'admin');
    // Rodar o script de novo encerra as sessões antigas dessa conta (serve para recuperar acesso com segurança).
    assert.equal((await admin.get('/api/admin/summary')).status, 401);
    assert.equal((await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password })).status, 200);
  });

  describe('autenticação', () => {
    test('sem e-mail configurado, o cadastro fica fechado (503) em vez de criar conta que nunca confirma', async () => {
      const response = await anon.post('/api/auth/signup', { name: 'Fulano', email: 'fulano@exemplo.com', password: '12345678' });
      assert.equal(response.status, 503);
      assert.match(response.data.error, /envio de e-mail/);
      assert.equal(Number((await stack.dbQuery("SELECT COUNT(*) AS total FROM users WHERE email = 'fulano@exemplo.com'")).rows[0].total), 0);
    });

    test('login com senha errada e com e-mail inexistente dão a mesma resposta', async () => {
      const wrongPassword = await anon.post('/api/auth/login', { email: ADMIN.email, password: 'errada-errada' });
      const unknown = await anon.post('/api/auth/login', { email: 'ninguem@exemplo.com', password: 'qualquer-coisa' });
      assert.equal(wrongPassword.status, 401);
      assert.equal(unknown.status, 401);
      assert.equal(wrongPassword.data.error, unknown.data.error);
    });

    test('cookie de sessão é HttpOnly e SameSite=Strict, e /api/me devolve o papel', async () => {
      const probe = createClient(stack.base);
      const response = await probe.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
      const cookie = response.headers.get('set-cookie');
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Strict/);
      const me = await probe.get('/api/me');
      assert.equal(me.data.user.role, 'admin');
      assert.equal(me.data.user.password_hash, undefined);
      await probe.post('/api/auth/logout', {});
      assert.equal((await probe.get('/api/me')).data.user, null);
    });

    test('a sessão fica no banco só como hash, sai no logout e expira', async () => {
      const probe = createClient(stack.base);
      const response = await probe.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
      const token = decodeURIComponent(response.headers.get('set-cookie').split(';')[0].slice('sid='.length));
      const hash = createHash('sha256').update(token).digest('hex');
      const stored = await stack.dbQuery('SELECT token_hash FROM sessions WHERE token_hash IN ($1, $2)', [hash, token]);
      assert.deepEqual(stored.rows.map((row) => row.token_hash), [hash], 'o token em si nunca vai para o banco');

      await stack.dbQuery('UPDATE sessions SET expires_at = NOW() - INTERVAL \'1 minute\' WHERE token_hash = $1', [hash]);
      assert.equal((await probe.get('/api/me')).data.user, null, 'sessão vencida não vale');

      const second = createClient(stack.base);
      const login = await second.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
      const token2 = decodeURIComponent(login.headers.get('set-cookie').split(';')[0].slice('sid='.length));
      const hash2 = createHash('sha256').update(token2).digest('hex');
      assert.equal((await stack.dbQuery('SELECT 1 FROM sessions WHERE token_hash = $1', [hash2])).rows.length, 1);
      await second.post('/api/auth/logout', {});
      assert.equal((await stack.dbQuery('SELECT 1 FROM sessions WHERE token_hash = $1', [hash2])).rows.length, 0, 'logout apaga a sessão no banco');
      assert.equal((await stack.dbQuery('SELECT 1 FROM sessions WHERE token_hash = $1', [hash])).rows.length, 0, 'sessões vencidas são limpas no próximo login');
    });

    test('rotas do painel exigem login (401) e papel de admin (403)', async () => {
      assert.equal((await anon.get('/api/admin/summary')).status, 401);
      assert.equal((await anon.get('/api/admin/pets')).status, 401);
      assert.equal((await anon.post('/api/admin/pets', {})).status, 401);

      await stack.dbQuery("INSERT INTO users (id, name, email, password_hash, role) VALUES ('u-comum', 'Comum', 'comum@exemplo.com', 'x:y', 'user')");
      const { createPasswordHash } = await import('../server.js');
      await stack.dbQuery('UPDATE users SET password_hash = $1 WHERE id = $2', [await createPasswordHash('senha-comum-123'), 'u-comum']);
      const regular = createClient(stack.base);
      assert.equal((await regular.post('/api/auth/login', { email: 'comum@exemplo.com', password: 'senha-comum-123' })).status, 200);
      assert.equal((await regular.get('/api/admin/summary')).status, 403);
      assert.equal((await regular.delete('/api/admin/wiki/qualquer')).status, 403);
    });
  });

  describe('pets e adoção', () => {
    let petId;
    let petPhotos;
    let adopter;

    // Pedir adoção exige conta: os pedidos destes testes saem de uma conta logada.
    before(async () => {
      adopter = await loggedInAccount(stack, { id: 'u-adotante-pets', name: 'Ana Adotante', email: 'adotante.pets@exemplo.com', password: 'senha-adotante-pets' });
    });

    test('admin cadastra pet com fotos, e ele aparece no site', async () => {
      const created = await admin.post('/api/admin/pets', {
        name: 'Mel', species: 'gato', sex: 'femea', ageLabel: 'cerca de 1 ano', size: 'pequeno', city: 'Três Marias, MG', status: 'disponivel',
        description: 'Gata dócil, resgatada na rua e já vacinada.', photos: [jpegDataUri(1), jpegDataUri(2), jpegDataUri(3)]
      });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      petId = created.data.pet.id;
      petPhotos = created.data.pet.photos;
      assert.equal(petPhotos.length, 3);
      for (const url of petPhotos) assert.match(url, /^\/media\/[a-f0-9]{32}$/);

      const publicPets = (await anon.get('/api/pets')).data.pets;
      assert.equal(publicPets.length, 1);
      assert.equal(publicPets[0].name, 'Mel');
      assert.equal(publicPets[0].ageLabel, 'cerca de 1 ano');
      assert.deepEqual(publicPets[0].photos, petPhotos, 'a ordem enviada é a ordem devolvida');

      const photo = await fetch(stack.base + petPhotos[1]);
      assert.equal(photo.status, 200);
      assert.equal(photo.headers.get('content-type'), 'image/jpeg');
      // Foto pública: o navegador confere com o servidor antes de usar a cópia guardada (assim, ao ocultar, a cópia some).
      assert.match(photo.headers.get('cache-control'), /no-cache/);
      const etag = photo.headers.get('etag');
      assert.ok(etag, 'a foto tem ETag');
      const revalidated = await fetch(stack.base + petPhotos[1], { headers: { 'If-None-Match': etag } });
      assert.equal(revalidated.status, 304, 'com a cópia atual, o servidor responde 304 sem mandar a foto de novo');
      const bytes = Buffer.from(await photo.arrayBuffer());
      assert.deepEqual([...bytes.subarray(0, 4)], [0xff, 0xd8, 0xff, 0xe0]);
      assert.equal(bytes[10], 2, 'é a segunda foto enviada');
    });

    test('pet sem foto também é válido, e a lista de fotos vem vazia', async () => {
      const created = await admin.post('/api/admin/pets', { name: 'Bolt', species: 'cao', city: 'Três Marias, MG', status: 'oculto', description: 'Cachorro brincalhão e saudável.' });
      assert.equal(created.status, 201);
      assert.deepEqual(created.data.pet.photos, []);
      assert.equal((await admin.delete(`/api/admin/pets/${created.data.pet.id}`)).status, 200);
    });

    test('validações do cadastro de pet', async () => {
      const base = { name: 'Rex', species: 'cao', city: 'Três Marias, MG', status: 'disponivel', description: 'Cachorro brincalhão e saudável.' };
      assert.equal((await admin.post('/api/admin/pets', { ...base, name: '' })).status, 400);
      assert.equal((await admin.post('/api/admin/pets', { ...base, species: 'dragao' })).status, 400);
      assert.equal((await admin.post('/api/admin/pets', { ...base, status: 'inventado' })).status, 400);
      assert.equal((await admin.post('/api/admin/pets', { ...base, description: 'curta' })).status, 400);
      assert.equal((await admin.post('/api/admin/pets', { ...base, photos: ['data:image/png;base64,AAAA'] })).status, 400);
      const notJpeg = `data:image/jpeg;base64,${Buffer.alloc(500, 1).toString('base64')}`;
      assert.equal((await admin.post('/api/admin/pets', { ...base, photos: [notJpeg] })).status, 400);
      assert.equal((await admin.post('/api/admin/pets', { ...base, photos: 'uma-foto' })).status, 400, 'fotos precisa ser lista');
      const five = [1, 2, 3, 4, 5].map((seed) => jpegDataUri(seed));
      const tooMany = await admin.post('/api/admin/pets', { ...base, photos: five });
      assert.equal(tooMany.status, 400);
      assert.match(tooMany.data.error, /até 4 fotos/);
      assert.equal((await admin.post('/api/admin/pets', { ...base, photos: ['/media/00000000000000000000000000000000'] })).status, 400, 'pet novo não reaproveita foto existente');
      const huge = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1_000_000, 1)]).toString('base64')}`;
      assert.equal((await admin.post('/api/admin/pets', { ...base, photos: [huge] })).status, 413);
      const none = (await admin.get('/api/admin/pets')).data.items.filter((pet) => pet.name === 'Rex');
      assert.equal(none.length, 0, 'nada foi gravado pela metade');
    });

    test('interesse de adoção: valida, grava a triagem e aparece no painel', async () => {
      const valid = {
        petId, name: 'Ana Souza', phone: '(38) 99999-0000', city: 'Três Marias', message: 'Moro em casa com quintal e já tive gatos.',
        housing: 'casa-quintal', otherPets: 'gatos', hasChildren: false, familyAgrees: 'sim', acceptCommitment: true
      };
      // Sem conta, o pedido é recusado antes de qualquer validação, e nada é gravado.
      assert.equal((await anon.post('/api/adoptions', valid)).status, 401);
      assert.equal((await adopter.post('/api/adoptions', { ...valid, phone: '123' })).status, 400);
      assert.equal((await adopter.post('/api/adoptions', { ...valid, message: 'oi' })).status, 400);
      assert.equal((await adopter.post('/api/adoptions', { ...valid, petId: 'naoexiste' })).status, 409);
      // Cada pergunta da triagem é obrigatória e só aceita as opções do formulário.
      for (const [field, bad] of [['housing', undefined], ['housing', 'castelo'], ['otherPets', 'dragoes'], ['otherPets', undefined], ['hasChildren', 'sim'], ['hasChildren', undefined], ['familyAgrees', 'talvez'], ['familyAgrees', undefined], ['acceptCommitment', false], ['acceptCommitment', 'true'], ['acceptCommitment', undefined]]) {
        const response = await adopter.post('/api/adoptions', { ...valid, [field]: bad });
        assert.equal(response.status, 400, `${field}=${String(bad)} deveria ser recusado`);
      }
      assert.equal((await admin.get('/api/admin/adoptions')).data.items.length, 0, 'nada foi gravado pela metade');

      const ok = await adopter.post('/api/adoptions', valid);
      assert.equal(ok.status, 201);
      assert.equal(ok.data.pet, 'Mel');

      const list = (await admin.get('/api/admin/adoptions')).data.items;
      assert.equal(list.length, 1);
      assert.equal(list[0].phone, '5538999990000');
      assert.equal(list[0].status, 'novo');
      assert.equal(list[0].petId, petId);
      assert.deepEqual(
        { housing: list[0].housing, otherPets: list[0].otherPets, hasChildren: list[0].hasChildren, familyAgrees: list[0].familyAgrees },
        { housing: 'casa-quintal', otherPets: 'gatos', hasChildren: false, familyAgrees: 'sim' }
      );
      assert.equal((await admin.get('/api/admin/summary')).data.pending.adoptions, 1);
    });

    test('pedido antigo, de antes da triagem, continua aparecendo no painel (campos vazios)', async () => {
      await stack.dbQuery(
        "INSERT INTO adoptions (id, name, phone, city, message, pet, pet_id) VALUES ('legado01', 'Pedro Antigo', '5538988880000', 'Três Marias', 'Pedido feito na versão antiga.', 'Mel', $1)",
        [petId]
      );
      const list = (await admin.get('/api/admin/adoptions')).data.items;
      const old = list.find((item) => item.id === 'legado01');
      assert.ok(old, 'o pedido antigo aparece');
      assert.deepEqual([old.housing, old.otherPets, old.hasChildren, old.familyAgrees], [null, null, null, null]);
      await stack.dbQuery("DELETE FROM adoptions WHERE id = 'legado01'");
    });

    test('adoção concluída marca o pet como adotado e ele entra nos números', async () => {
      const [adoption] = (await admin.get('/api/admin/adoptions')).data.items;
      assert.equal((await admin.patch(`/api/admin/adoptions/${adoption.id}`, { status: 'inventado' })).status, 400);
      assert.equal((await admin.patch(`/api/admin/adoptions/${adoption.id}`, { status: 'concluida' })).status, 200);
      assert.deepEqual((await anon.get('/api/pets')).data.pets, [], 'pet adotado sai da lista pública');
      const stats = (await anon.get('/api/stats')).data;
      assert.equal(stats.petsAdopted, 1);
      assert.equal(stats.petsAvailable, 0);
    });

    test('pet reservado ou oculto: reservado aparece, oculto some, e não recebe novo interesse', async () => {
      assert.equal((await admin.patch(`/api/admin/pets/${petId}`, { status: 'reservado' })).status, 200);
      const reserved = (await anon.get('/api/pets')).data.pets;
      assert.equal(reserved[0].status, 'reservado');
      const blocked = await adopter.post('/api/adoptions', { petId, name: 'Outro', phone: '38999990000', city: 'X Y', message: 'Quero adotar, por favor.', housing: 'apartamento', otherPets: 'nao', hasChildren: true, familyAgrees: 'sim', acceptCommitment: true });
      assert.equal(blocked.status, 409);
      assert.equal((await admin.patch(`/api/admin/pets/${petId}`, { status: 'oculto' })).status, 200);
      assert.deepEqual((await anon.get('/api/pets')).data.pets, []);
      // Oculto de verdade: nem a foto abre para o público, só para o moderador.
      assert.equal((await fetch(stack.base + petPhotos[0])).status, 404);
      assert.equal((await admin.get(petPhotos[0])).status, 200);
    });

    test('edição reordena, troca e remove fotos; sem o campo, as fotos ficam como estão', async () => {
      const base = { name: 'Mel', species: 'gato', sex: 'femea', ageLabel: '1 ano', size: 'pequeno', city: 'Três Marias, MG', status: 'disponivel', description: 'Gata dócil, resgatada na rua e já vacinada.' };
      const untouched = await admin.put(`/api/admin/pets/${petId}`, base);
      assert.equal(untouched.status, 200);
      assert.deepEqual(untouched.data.pet.photos, petPhotos);

      const [first, second, third] = petPhotos;
      const edited = await admin.put(`/api/admin/pets/${petId}`, { ...base, photos: [third, jpegDataUri(9), first] });
      assert.equal(edited.status, 200, JSON.stringify(edited.data));
      const photos = edited.data.pet.photos;
      assert.equal(photos.length, 3);
      assert.equal(photos[0], third);
      assert.equal(photos[2], first);
      assert.ok(!photos.includes(second), 'a foto que ficou de fora foi apagada');
      assert.equal((await fetch(stack.base + second)).status, 404);
      const added = Buffer.from(await (await fetch(stack.base + photos[1])).arrayBuffer());
      assert.equal(added[10], 9);

      // Foto de outro pet ou repetida não vale.
      const other = (await admin.post('/api/admin/pets', { ...base, name: 'Nina', photos: [jpegDataUri(7)] })).data.pet;
      assert.equal((await admin.put(`/api/admin/pets/${petId}`, { ...base, photos: [other.photos[0]] })).status, 400);
      assert.equal((await admin.put(`/api/admin/pets/${petId}`, { ...base, photos: [first, first] })).status, 400);
      assert.equal((await fetch(stack.base + other.photos[0])).status, 200, 'a foto da outra pet continua lá');
      assert.deepEqual((await admin.get('/api/admin/pets')).data.items.find((pet) => pet.id === petId).photos, photos, 'pedido inválido não alterou nada');
      await admin.delete(`/api/admin/pets/${other.id}`);

      const emptied = await admin.put(`/api/admin/pets/${petId}`, { ...base, photos: [] });
      assert.deepEqual(emptied.data.pet.photos, []);
      assert.equal((await fetch(stack.base + first)).status, 404);
      assert.equal((await admin.put('/api/admin/pets/naoexiste', base)).status, 404);
    });

    test('excluir o pet apaga as fotos dele do banco', async () => {
      const created = await admin.post('/api/admin/pets', { name: 'Luna', species: 'cao', city: 'Três Marias, MG', status: 'disponivel', description: 'Cadela carinhosa e castrada.', photos: [jpegDataUri(4), jpegDataUri(5)] });
      const id = created.data.pet.id;
      assert.equal((await stack.dbQuery('SELECT COUNT(*)::int AS n FROM photos WHERE pet_id = $1', [id])).rows[0].n, 2);
      assert.equal((await admin.delete(`/api/admin/pets/${id}`)).status, 200);
      assert.equal((await stack.dbQuery('SELECT COUNT(*)::int AS n FROM photos WHERE pet_id = $1', [id])).rows[0].n, 0);
      assert.equal((await fetch(stack.base + created.data.pet.photos[0])).status, 404);
      assert.equal((await admin.delete(`/api/admin/pets/${id}`)).status, 404);

      assert.equal((await admin.delete(`/api/admin/pets/${petId}`)).status, 200);
      assert.equal((await admin.delete(`/api/admin/pets/${petId}`)).status, 404);
    });
  });

  describe('moderação de adoção (/moderacao)', () => {
    let thorId;
    let adopter;
    let outros;

    // Pedir adoção exige conta. A Erika (adopter) manda só o pedido dela, para o teste de "Meus pedidos" ficar limpo;
    // os outros interessados mandam da conta "outros".
    before(async () => {
      adopter = await loggedInAccount(stack, { id: 'u-adotante', name: 'Erika Nunes', email: 'erika@exemplo.com', password: 'senha-adotante-123' });
      outros = await loggedInAccount(stack, { id: 'u-outros', name: 'Outros Interessados', email: 'outros@exemplo.com', password: 'senha-outros-123' });
    });

    // Pedido com a triagem completa, enviado pela conta do cliente.
    async function pedir(client, name, phone) {
      const response = await client.post('/api/adoptions', {
        petId: thorId, name, phone, city: 'Três Marias', message: 'Moro em casa com quintal e já tive cães.',
        housing: 'casa-quintal', otherPets: 'nao', hasChildren: false, familyAgrees: 'sim', acceptCommitment: true
      });
      assert.equal(response.status, 201, JSON.stringify(response.data));
    }

    async function pedidoDe(name) {
      const { items } = (await admin.get('/api/admin/adoptions?tamanho=50')).data;
      const found = items.find((item) => item.name === name);
      assert.ok(found, `o pedido de ${name} deveria estar na fila`);
      return found;
    }

    test('pedidos novos entram na fila; aprovar não tira o pet da vitrine e novos interessados ainda entram', async () => {
      const thor = await admin.post('/api/admin/pets', { name: 'Thor', species: 'cao', size: 'grande', city: 'Três Marias, MG', status: 'disponivel', description: 'Cachorro brincalhão e saudável.' });
      assert.equal(thor.status, 201);
      thorId = thor.data.pet.id;
      await pedir(outros, 'Bruna Lima', '(38) 98888-1111');
      await pedir(outros, 'Carlos Dias', '(38) 97777-2222');
      assert.equal((await pedidoDe('Bruna Lima')).status, 'novo');

      const bruna = await pedidoDe('Bruna Lima');
      assert.equal((await admin.patch(`/api/admin/adoptions/${bruna.id}`, { status: 'aprovada' })).status, 200);
      const aprovada = await pedidoDe('Bruna Lima');
      assert.equal(aprovada.status, 'aprovada');
      assert.notEqual(aprovada.moderatedAt, null, 'a decisão fica com data');
      const vitrine = (await anon.get('/api/pets')).data.pets.find((pet) => pet.id === thorId);
      assert.equal(vitrine.status, 'disponivel', 'pedido aprovado não reserva o pet: ele segue disponível até a entrega');
      await pedir(outros, 'Diego Rocha', '(38) 96666-3333');
    });

    test('recusar guarda o motivo só para a moderação: o adotante vê a situação, nunca o motivo', async () => {
      await pedir(adopter, 'Erika Nunes', '(38) 95555-4444');

      const erika = await pedidoDe('Erika Nunes');
      const recusa = await admin.patch(`/api/admin/adoptions/${erika.id}`, { status: 'recusada', note: 'Família ainda não concorda com a adoção.' });
      assert.equal(recusa.status, 200);
      const recusada = await pedidoDe('Erika Nunes');
      assert.equal(recusada.status, 'recusada');
      assert.equal(recusada.moderationNote, 'Família ainda não concorda com a adoção.');

      const mine = (await adopter.get('/api/account/requests')).data;
      const pedido = mine.adoptions.find((item) => item.pet === 'Thor');
      assert.equal(pedido.status, 'recusada');
      assert.deepEqual(Object.keys(pedido).sort(), ['createdAt', 'id', 'message', 'pet', 'status'], 'Meus pedidos só recebe os campos do adotante');
      assert.doesNotMatch(JSON.stringify(mine), /Família ainda não concorda/, 'o motivo nunca sai para o adotante');
    });

    test('motivo longo demais é recusado; reabrir tira o motivo antigo; erros não mudam o pedido', async () => {
      const erika = await pedidoDe('Erika Nunes');
      assert.equal((await admin.patch(`/api/admin/adoptions/${erika.id}`, { status: 'recusada', note: 'x'.repeat(501) })).status, 400);
      assert.equal((await admin.patch(`/api/admin/adoptions/${erika.id}`, { status: 'inventado' })).status, 400);
      assert.equal((await admin.patch('/api/admin/adoptions/nao-existe', { status: 'aprovada' })).status, 404);
      assert.equal((await pedidoDe('Erika Nunes')).status, 'recusada', 'erros não mudam o pedido');

      assert.equal((await admin.patch(`/api/admin/adoptions/${erika.id}`, { status: 'novo' })).status, 200);
      const reaberto = await pedidoDe('Erika Nunes');
      assert.equal(reaberto.status, 'novo');
      assert.equal(reaberto.moderationNote, null, 'reabrir tira o motivo antigo');
    });

    test('concluir marca o pet como adotado, e os outros pedidos do mesmo pet continuam abertos', async () => {
      const bruna = await pedidoDe('Bruna Lima');
      assert.equal((await admin.patch(`/api/admin/adoptions/${bruna.id}`, { status: 'concluida' })).status, 200);
      assert.equal((await pedidoDe('Bruna Lima')).status, 'concluida');
      assert.equal((await pedidoDe('Carlos Dias')).status, 'novo');
      assert.equal((await pedidoDe('Diego Rocha')).status, 'novo');
      assert.equal((await anon.get('/api/pets')).data.pets.some((pet) => pet.id === thorId), false, 'o pet adotado sai da vitrine');
      const { rows } = await stack.dbQuery('SELECT status FROM pets WHERE id = $1', [thorId]);
      assert.equal(rows[0].status, 'adotado');
    });

    test('a fila filtra por situação; quem não é admin não mexe nas decisões; a página existe e não é indexada', async () => {
      const concluidas = (await admin.get('/api/admin/adoptions?status=concluida')).data.items;
      assert.ok(concluidas.every((item) => item.status === 'concluida'));
      assert.ok(concluidas.some((item) => item.name === 'Bruna Lima'));

      const carlos = await pedidoDe('Carlos Dias');
      assert.equal((await anon.patch(`/api/admin/adoptions/${carlos.id}`, { status: 'aprovada' })).status, 401);
      assert.equal((await adopter.patch(`/api/admin/adoptions/${carlos.id}`, { status: 'aprovada' })).status, 403);
      assert.equal((await pedidoDe('Carlos Dias')).status, 'novo', 'ninguém sem permissão mudou o pedido');

      const page = await fetch(`${stack.base}/moderacao`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('x-robots-tag'), /noindex/);
      assert.match(await page.text(), /id="dialog-decisao"/);
      assert.equal((await fetch(`${stack.base}/moderacao.js`)).status, 200);
    });
  });

  describe('achados e perdidos', () => {
    const report = {
      status: 'perdido', name: 'Tobias', animal: 'Cachorro', location: 'Centro, Três Marias, MG',
      description: 'Visto pela última vez perto da praça, coleira azul.', date: new Date().toISOString().slice(0, 10),
      contactPhone: '(38) 99999-1111', acceptPublicPhone: true
    };

    test('validações', async () => {
      assert.equal((await anon.post('/api/reports', { ...report, date: 'amanha' })).status, 400);
      assert.equal((await anon.post('/api/reports', { ...report, date: '2999-01-01' })).status, 400);
      assert.equal((await anon.post('/api/reports', { ...report, date: '2026-02-31' })).status, 400);
      assert.equal((await anon.post('/api/reports', { ...report, contactPhone: '' })).status, 400);
      assert.equal((await anon.post('/api/reports', { ...report, acceptPublicPhone: false })).status, 400);
      assert.equal((await anon.post('/api/reports', { ...report, animal: 'Dragão' })).status, 400);
      const tooLong = await anon.post('/api/reports', { ...report, description: 'a'.repeat(1500) });
      assert.equal(tooLong.status, 400);
      assert.match(tooLong.data.error, /no máximo 1000/);
    });

    test('publica com foto e telefone; a lista pública traz tudo para o card', async () => {
      const created = await anon.post('/api/reports', { ...report, photo: jpegDataUri(6) });
      assert.equal(created.status, 201, JSON.stringify(created.data));
      assert.match(created.data.report.photo, /^\/media\/[a-f0-9]{32}$/);
      assert.equal((await fetch(stack.base + created.data.report.photo)).status, 200);
      assert.equal(created.data.report.contactPhone, '5538999991111');
      const list = (await anon.get('/api/reports')).data;
      assert.equal(list.reports.length, 1);
      assert.equal(list.reports[0].resolved, false);
      assert.match(list.reports[0].date, /^\d{4}-\d{2}-\d{2}$/);
    });

    test('foto externa ou fora do formato é recusada (nada de rastreador)', async () => {
      assert.equal((await anon.post('/api/reports', { ...report, photo: 'https://rastreador.exemplo/x.gif' })).status, 400);
      const tooBig = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(520_000, 1)]).toString('base64')}`;
      const response = await anon.post('/api/reports', { ...report, photo: tooBig });
      assert.ok([400, 413].includes(response.status), `status ${response.status}`);
      assert.equal((await stack.dbQuery("SELECT COUNT(*)::int AS n FROM reports WHERE name = 'Tobias'")).rows[0].n, 1, 'ocorrência recusada não deixa rastro');
    });

    test('ocultar a ocorrência esconde a foto do público, e o moderador ainda vê', async () => {
      const created = await anon.post('/api/reports', { ...report, name: 'Fotogênico', photo: jpegDataUri(8) });
      const { id, photo } = created.data.report;
      const cached = await fetch(stack.base + photo);
      assert.equal(cached.status, 200);
      const etag = cached.headers.get('etag');
      assert.equal((await admin.patch(`/api/admin/reports/${id}`, { hidden: true })).status, 200);
      assert.equal((await fetch(stack.base + photo)).status, 404);
      // A cópia que o navegador já tinha não vale mais: o servidor responde 404 mesmo com o ETag antigo.
      assert.equal((await fetch(stack.base + photo, { headers: { 'If-None-Match': etag } })).status, 404);
      assert.equal((await admin.get(photo)).status, 200);
      assert.equal((await admin.patch(`/api/admin/reports/${id}`, { hidden: false })).status, 200);
      assert.equal((await fetch(stack.base + photo)).status, 200);
    });

    test('apagar de vez: a ocorrência e a foto somem do banco e do site', async () => {
      const created = await anon.post('/api/reports', { ...report, name: 'Apagável', photo: jpegDataUri(9) });
      const { id, photo } = created.data.report;
      assert.equal((await admin.delete(`/api/admin/reports/${id}`)).status, 200);
      assert.equal((await fetch(stack.base + photo)).status, 404);
      assert.equal((await admin.delete(`/api/admin/reports/${id}`)).status, 404);
      assert.equal((await anon.get('/api/reports')).data.reports.some((item) => item.id === id), false);
    });

    test('paginação: pagina, tamanho, total e hasMore', async () => {
      for (let index = 0; index < 3; index += 1) await anon.post('/api/reports', { ...report, name: `Pet ${index}` });
      const first = (await anon.get('/api/reports?tamanho=2')).data;
      assert.equal(first.reports.length, 2);
      assert.equal(first.pagina, 1);
      assert.equal(first.tamanho, 2);
      assert.equal(first.hasMore, true);
      const { total } = first;
      assert.ok(total >= 3);
      const everything = (await anon.get('/api/reports?tamanho=50')).data;
      assert.equal(everything.total, total);
      assert.equal(everything.hasMore, false);
      const middle = (await anon.get('/api/reports?tamanho=2&pagina=2')).data;
      assert.equal(middle.pagina, 2);
      assert.deepEqual(middle.reports.map((item) => item.id), everything.reports.slice(2, 4).map((item) => item.id), 'a página 2 começa onde a 1 termina');
      const last = (await anon.get(`/api/reports?tamanho=2&pagina=${Math.ceil(total / 2)}`)).data;
      assert.equal(last.hasMore, false);
      assert.equal((await anon.get('/api/reports?pagina=0')).status, 400);
      assert.equal((await anon.get('/api/reports?tamanho=0')).status, 400);
      assert.equal((await anon.get('/api/reports?pagina=abc')).status, 400);
      assert.equal((await anon.get('/api/reports?tamanho=999')).data.tamanho, 50, 'tamanho acima de 50 vira 50');
    });

    test('moderação: marcar como resolvida conta como reencontro, ocultar tira do site', async () => {
      const items = (await admin.get('/api/admin/reports')).data.items;
      const first = items[0];
      assert.equal((await admin.patch(`/api/admin/reports/${first.id}`, { resolved: true })).status, 200);
      assert.equal((await anon.get('/api/stats')).data.reunited, 1);
      assert.equal((await admin.patch(`/api/admin/reports/${first.id}`, { hidden: true })).status, 200);
      assert.equal((await anon.get('/api/stats')).data.reunited, 0, 'ocultas não contam');
      const publicIds = (await anon.get('/api/reports?tamanho=50')).data.reports.map((item) => item.id);
      assert.ok(!publicIds.includes(first.id));
      assert.equal((await admin.patch(`/api/admin/reports/${first.id}`, {})).status, 400);
    });

    test('foto antiga em base64 (formato da versão anterior) não vai para a lista', async () => {
      await stack.dbQuery(
        "INSERT INTO reports (id, status, name, animal, location, description, photo, date, contact_phone) VALUES ('old1', 'perdido', 'Antigo', 'Gato', 'Local', 'Registro da versão anterior', 'data:image/png;base64,AAAA', '2026-01-01', NULL)"
      );
      const old = (await anon.get('/api/reports?tamanho=50')).data.reports.find((item) => item.id === 'old1');
      assert.equal(old.photo, null);
      assert.equal(old.contactPhone, null);
    });
  });

  describe('doações por PIX manual', () => {
    test('valores fora da faixa e dados inválidos', async () => {
      assert.equal((await anon.post('/api/donations', { name: 'Bia', email: 'bia@exemplo.com', amount: 100 })).status, 400);
      assert.equal((await anon.post('/api/donations', { name: 'Bia', email: 'bia@exemplo.com', amount: 600000 })).status, 400);
      assert.equal((await anon.post('/api/donations', { name: 'Bia', email: 'bia@exemplo.com', amount: 10.5 })).status, 400);
      assert.equal((await anon.post('/api/donations', { name: 'B', email: 'bia@exemplo.com', amount: 5000 })).status, 400);
      assert.equal((await anon.post('/api/donations', { name: 'Bia', email: 'sem-arroba', amount: 5000 })).status, 400);
    });

    test('registra pendente, devolve o código PIX com CRC válido e não conta nos números', async () => {
      const created = await anon.post('/api/donations', { name: 'Bia Lima', email: 'bia@exemplo.com', amount: 7550 });
      assert.equal(created.status, 201);
      assert.equal(created.data.status, 'pendente');
      const { payload, key, receiverName } = created.data.pix;
      assert.equal(key, 'pix@neopetcare.test');
      assert.equal(receiverName, 'Neo Pet Care');
      assert.ok(payload.includes('540575.50'));
      assert.equal(payload.slice(-4), crc16(payload.slice(0, -4)));
      assert.equal((await anon.get('/api/stats')).data.donatedCents, 0, 'doação não confirmada não aparece');
      assert.equal((await admin.get('/api/admin/summary')).data.pending.donations, 1);
    });

    test('confirmar no painel faz o valor aparecer; cancelar tira de novo', async () => {
      const [donation] = (await admin.get('/api/admin/donations')).data.items;
      assert.equal((await admin.patch(`/api/admin/donations/${donation.id}`, { status: 'confirmada' })).status, 200);
      assert.deepEqual(
        { cents: (await anon.get('/api/stats')).data.donatedCents, count: (await anon.get('/api/stats')).data.donationsCount },
        { cents: 7550, count: 1 }
      );
      const confirmed = (await admin.get('/api/admin/donations')).data.items[0];
      assert.ok(confirmed.confirmedAt);
      assert.equal((await admin.patch(`/api/admin/donations/${donation.id}`, { status: 'cancelada' })).status, 200);
      assert.equal((await anon.get('/api/stats')).data.donatedCents, 0);
    });
  });

  describe('WikiPet, depoimentos, parceiros, voluntários e newsletter', () => {
    test('artigo só aparece depois de aprovado', async () => {
      const article = { title: 'Primeiros cuidados com filhotes', category: 'cuidados', author: 'Ana', summary: 'Mantenha o filhote aquecido e procure um veterinário.' };
      assert.equal((await anon.post('/api/wiki/articles', { ...article, category: 'invalida' })).status, 400);
      assert.equal((await anon.post('/api/wiki/articles', article)).status, 201);
      assert.deepEqual((await anon.get('/api/wiki/articles')).data.articles, []);
      const [pending] = (await admin.get('/api/admin/wiki')).data.items;
      assert.equal(pending.status, 'em-analise');
      assert.equal((await admin.patch(`/api/admin/wiki/${pending.id}`, { status: 'aprovado' })).status, 200);
      const published = (await anon.get('/api/wiki/articles')).data.articles;
      assert.equal(published.length, 1);
      assert.equal(published[0].title, article.title);
      assert.equal((await admin.delete(`/api/admin/wiki/${pending.id}`)).status, 200);
      assert.deepEqual((await anon.get('/api/wiki/articles')).data.articles, []);
    });

    test('depoimento passa pela moderação', async () => {
      assert.equal((await anon.post('/api/testimonials', { name: 'Luiza', role: 'Adotante', text: 'curto' })).status, 400);
      assert.equal((await anon.post('/api/testimonials', { name: 'Luiza', role: 'Adotante', text: 'A plataforma facilitou muito a adoção.' })).status, 201);
      assert.deepEqual((await anon.get('/api/testimonials')).data.testimonials, []);
      const [pending] = (await admin.get('/api/admin/testimonials')).data.items;
      assert.equal((await admin.patch(`/api/admin/testimonials/${pending.id}`, { status: 'aprovado' })).status, 200);
      assert.equal((await anon.get('/api/testimonials')).data.testimonials.length, 1);
    });

    test('parceiros e voluntários chegam ao painel', async () => {
      assert.equal((await anon.post('/api/partners', { organization: 'ONG Patas', partnerType: 'outra', phone: '38999990000', location: 'Três Marias, MG' })).status, 400);
      assert.equal((await anon.post('/api/partners', { organization: 'ONG Patas', partnerType: 'ong', phone: '38999990000', location: 'Três Marias, MG' })).status, 201);
      assert.equal((await anon.post('/api/volunteers', { name: 'Carlos', phone: '38988880000', city: 'Três Marias', message: 'Posso ajudar aos fins de semana.' })).status, 201);
      assert.equal((await anon.post('/api/volunteers', { name: 'Carlos', phone: '38988880000', city: 'Três Marias' })).status, 201, 'mensagem é opcional');
      const partners = (await admin.get('/api/admin/partners')).data.items;
      assert.equal(partners[0].partnerType, 'ong');
      const volunteers = (await admin.get('/api/admin/volunteers')).data.items;
      assert.equal(volunteers.length, 2);
      assert.equal((await admin.patch(`/api/admin/volunteers/${volunteers[0].id}`, { status: 'ativo' })).status, 200);
    });

    test('newsletter sem e-mail configurado responde 503 e não guarda nada (a inscrição só vale depois do link)', async () => {
      assert.equal((await anon.post('/api/newsletter', { email: 'leitor@exemplo.com', consent: true })).status, 503);
      assert.equal((await anon.post('/api/newsletter', { email: 'invalido', consent: true })).status, 400);
      assert.equal((await admin.get('/api/admin/summary')).data.totals.newsletter, 0);
      assert.deepEqual((await admin.get('/api/admin/newsletter')).data.items, []);
      assert.equal((await anon.get('/api/admin/newsletter')).status, 401, 'lista de e-mails é só do moderador');
    });
  });

  describe('proteções', () => {
    test('campo escondido preenchido (robô) finge sucesso e não grava', async () => {
      const before = (await admin.get('/api/admin/volunteers')).data.items.length;
      const response = await anon.post('/api/volunteers', { name: 'Robô', phone: '38988880000', city: 'Lugar', website: 'http://spam.exemplo' });
      assert.equal(response.status, 201);
      assert.equal((await admin.get('/api/admin/volunteers')).data.items.length, before);
    });

    test('exige JSON, recusa origem diferente e método errado', async () => {
      const wrongType = await fetch(`${stack.base}/api/newsletter`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'email=a@b.co' });
      assert.equal(wrongType.status, 415);
      const foreign = await anon.post('/api/newsletter', { email: 'x@exemplo.com' }, { Origin: 'https://site-malicioso.exemplo' });
      assert.equal(foreign.status, 403);
      // A origem certa passa; a resposta é 503 porque este servidor de teste não tem e-mail configurado.
      const sameOrigin = await anon.post('/api/newsletter', { email: 'x@exemplo.com', consent: true }, { Origin: stack.base });
      assert.equal(sameOrigin.status, 503);
      assert.equal((await anon.delete('/api/pets')).status, 405);
      assert.equal((await anon.get('/api/nao-existe')).status, 404);
    });

    test('JSON quebrado, corpo grande demais e tipos inesperados', async () => {
      const broken = await fetch(`${stack.base}/api/newsletter`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{nope' });
      assert.equal(broken.status, 400);
      const big = await fetch(`${stack.base}/api/newsletter`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'a@b.co', lixo: 'x'.repeat(30_000) }) });
      assert.equal(big.status, 413);
      const array = await fetch(`${stack.base}/api/newsletter`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[1,2]' });
      assert.equal(array.status, 400);
      assert.equal((await anon.post('/api/volunteers', { name: { $ne: 1 }, phone: 123, city: [] })).status, 400);
    });

    test('rota de status não aceita nome de tabela nem recurso desconhecido', async () => {
      assert.equal((await admin.patch('/api/admin/users/abc', { status: 'x' })).status, 404);
      assert.equal((await admin.get('/api/admin/users')).status, 404);
      assert.equal((await admin.delete('/api/admin/adoptions/abc')).status, 404);
    });

    test('arquivos estáticos: home e painel servidos, travessia de diretório bloqueada, painel sem indexação', async () => {
      const home = await fetch(`${stack.base}/`);
      assert.equal(home.status, 200);
      assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
      assert.doesNotMatch(home.headers.get('content-security-policy'), /unsafe-inline/);
      const adminPage = await fetch(`${stack.base}/admin`);
      assert.equal(adminPage.status, 200);
      assert.match(adminPage.headers.get('x-robots-tag'), /noindex/);
      for (const attempt of ['/..%2Fserver.js', '/%2e%2e/server.js', '/media/..%2F..%2Fserver.js', '/uploads/..%2F..%2Fserver.js', '/..%2F.env']) {
        const response = await fetch(`${stack.base}${attempt}`);
        assert.ok([400, 403, 404].includes(response.status), `${attempt} devolveu ${response.status}`);
        const text = await response.text();
        assert.ok(!text.includes('createServer') && !text.includes('DATABASE_URL'), `${attempt} vazou arquivo`);
      }
    });
  });
});

describe('limites de requisição e PIX desligado', () => {
  let stack;

  before(async () => {
    stack = await startStack({ PIX_KEY: '', PIX_RECEIVER_NAME: '' });
    await createAdminAccount(stack);
  });

  after(async () => {
    await stack.stop();
  });

  test('sem chave PIX configurada, a doação responde 503 em vez de inventar um código', async () => {
    const client = createClient(stack.base);
    assert.equal((await client.get('/api/config')).data.pixEnabled, false);
    assert.equal((await client.get('/api/config')).data.pixReceiverName, null);
    const response = await client.post('/api/donations', { name: 'Bia', email: 'bia@exemplo.com', amount: 5000 });
    assert.equal(response.status, 503);
  });

  test('o login é bloqueado depois de muitas tentativas', async () => {
    const client = createClient(stack.base);
    const statuses = [];
    for (let attempt = 0; attempt < 12; attempt += 1) statuses.push((await client.post('/api/auth/login', { email: ADMIN.email, password: `errada-${attempt}` })).status);
    assert.ok(statuses.includes(429), `nenhum 429 em ${statuses.join(',')}`);
    assert.equal(statuses[0], 401);
    const correct = await client.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
    assert.equal(correct.status, 429, 'depois do bloqueio nem a senha certa passa até a janela acabar');
  });

  test('publicar ocorrências tem limite por hora', async () => {
    const client = createClient(stack.base);
    const report = { status: 'perdido', name: 'Rex', animal: 'Cachorro', location: 'Centro', description: 'Cachorro marrom com coleira.', date: new Date().toISOString().slice(0, 10), contactPhone: '38999990000', acceptPublicPhone: true };
    const statuses = [];
    for (let attempt = 0; attempt < 8; attempt += 1) statuses.push((await client.post('/api/reports', report)).status);
    assert.deepEqual(statuses.slice(0, 6), [201, 201, 201, 201, 201, 201]);
    assert.equal(statuses[6], 429);
  });
});

describe('resiliência', () => {
  test('o login sobrevive a um reinício do servidor, e trocar a senha derruba as sessões antigas', async () => {
    const stack = await startStack({ RATE_LIMIT_SCALE: '1000' });
    try {
      await createAdminAccount(stack);
      const client = createClient(stack.base);
      assert.equal((await client.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password })).status, 200);
      await stack.restartApp();
      assert.equal((await client.get('/api/me')).data.user?.role, 'admin', 'continua logado depois de reiniciar');
      assert.equal((await client.get('/api/admin/summary')).status, 200);

      const changed = await runCreateAdmin(stack, { ...ADMIN, password: 'outra-senha-forte-456' });
      assert.ok(changed.ok, changed.stderr);
      assert.equal((await client.get('/api/me')).data.user, null, 'a senha mudou: sessão antiga caiu');
    } finally {
      await stack.stop();
    }
  });

  test('o servidor continua de pé quando o Postgres some e volta a responder quando ele volta', async () => {
    const stack = await startStack({ RATE_LIMIT_SCALE: '1000' });
    try {
      const client = createClient(stack.base);
      assert.equal((await client.get('/api/pets')).status, 200);
      // Derruba o banco à força, como um reinício do Postgres.
      await stack.killDatabase();
      let status = 0;
      for (let attempt = 0; attempt < 10 && status !== 503; attempt += 1) status = (await client.get('/api/pets')).status;
      assert.equal(status, 503, 'sem banco, a API responde 503');
      assert.equal((await client.get('/')).status, 200, 'a página continua sendo servida');
      assert.equal((await client.get('/api/health')).status, 503);
      assert.ok(stack.isAppRunning(), `o processo caiu:\n${stack.getLog()}`);
    } finally {
      await stack.stop();
    }
  });
});

describe('Fase 3: página Contato, mensagens no painel e páginas institucionais', () => {
  let stack;
  let anon;
  let admin;

  before(async () => {
    stack = await startStack({ RATE_LIMIT_SCALE: '1000' });
    await createAdminAccount(stack);
    anon = createClient(stack.base);
    admin = createClient(stack.base);
    const login = await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
    assert.equal(login.status, 200);
  });

  after(async () => {
    await stack.stop();
  });

  const validMessage = {
    name: 'Carla Souza',
    email: 'carla@exemplo.com',
    subject: 'adocao',
    message: 'Tenho quintal e gostaria de saber mais sobre o Thor.',
    acceptPrivacy: true
  };

  test('o formulário recusa dados inválidos e exige o aceite da privacidade', async () => {
    assert.equal((await anon.post('/api/contact', { ...validMessage, email: 'nao-e-email' })).status, 400);
    assert.equal((await anon.post('/api/contact', { ...validMessage, subject: 'qualquer' })).status, 400);
    assert.equal((await anon.post('/api/contact', { ...validMessage, message: 'curta' })).status, 400);
    const semAceite = await anon.post('/api/contact', { ...validMessage, acceptPrivacy: false });
    assert.equal(semAceite.status, 400);
    assert.match(semAceite.data.error, /Política de Privacidade/);
  });

  test('o campo-isca engana robôs: responde 201 mas não grava nada', async () => {
    assert.equal((await anon.post('/api/contact', { ...validMessage, website: 'http://spam.example' })).status, 201);
    const { data } = await admin.get('/api/admin/contacts');
    assert.equal(data.items.length, 0);
  });

  test('mensagem válida entra no painel como nova, com resposta por e-mail', async () => {
    assert.equal((await anon.post('/api/contact', validMessage)).status, 201);
    const { data } = await admin.get('/api/admin/contacts');
    assert.equal(data.items.length, 1);
    const [item] = data.items;
    assert.equal(item.status, 'nova');
    assert.equal(item.email, validMessage.email);
    assert.equal(item.subject, 'adocao');
    assert.equal((await admin.get('/api/admin/summary')).data.pending.contacts, 1);
  });

  test('visitantes não leem as mensagens', async () => {
    const response = await fetch(`${stack.base}/api/admin/contacts`);
    assert.ok(response.status === 401 || response.status === 403, `esperado 401/403, veio ${response.status}`);
  });

  test('a moderação muda a situação e apaga a mensagem; situação inválida é recusada', async () => {
    const [item] = (await admin.get('/api/admin/contacts')).data.items;
    assert.equal((await admin.patch(`/api/admin/contacts/${item.id}`, { status: 'inventado' })).status, 400);
    assert.equal((await admin.patch(`/api/admin/contacts/${item.id}`, { status: 'respondida' })).status, 200);
    assert.equal((await admin.get('/api/admin/summary')).data.pending.contacts, 0);
    assert.equal((await admin.delete(`/api/admin/contacts/${item.id}`)).status, 200);
    assert.equal((await admin.get('/api/admin/contacts')).data.items.length, 0);
  });

  test('as páginas públicas estão no ar, sem script inline, com alto contraste e link para petshop', async () => {
    for (const page of ['index.html', 'sobre.html', 'contato.html', 'conta.html', 'privacidade.html', 'petshop.html']) {
      const response = await fetch(`${stack.base}/${page}`);
      assert.equal(response.status, 200, page);
      const html = await response.text();
      assert.match(html, /<html lang="pt-BR">/, page);
      assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/, `${page} tem script inline, o que a CSP bloqueia`);
      assert.match(html, /<script src="contraste\.js"><\/script>/, `${page} sem o script de alto contraste`);
      assert.match(html, /data-contrast-toggle/, `${page} sem o botão de alto contraste`);
      assert.match(html, /<a href="petshop\.html">Petshop<\/a>/, `${page} sem o link para petshop`);
      const nav = html.match(/<nav class="main-nav"[\s\S]*?<\/nav>/)?.[0] ?? '';
      assert.doesNotMatch(nav, /Quero ajudar/, `${page} ainda tem "Quero ajudar" no cabeçalho`);
    }
    const privacy = await (await fetch(`${stack.base}/privacidade.html`)).text();
    assert.match(privacy, /Lei 13\.709\/2018/);
    const petshop = await (await fetch(`${stack.base}/petshop.html`)).text();
    assert.match(petshop, /contato\.html\?assunto=parceria/);
    const contato = await (await fetch(`${stack.base}/contato.html`)).text();
    assert.match(contato, /<option value="parceria">Parceria \(ONG, protetor, clínica ou petshop\)<\/option>/);
    const script = await fetch(`${stack.base}/contraste.js`);
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type'), /javascript/);
  });

  test('limpeza apaga só o encerrado com mais de 12 meses e preserva doações confirmadas', async () => {
    await stack.dbQuery(
      `INSERT INTO adoptions (id, name, phone, city, message, pet, status, created_at) VALUES
       ('lim-velha-ok', 'Antiga', '38999990000', 'Três Marias', 'Pedido antigo já concluído', 'Thor', 'concluida', NOW() - INTERVAL '13 months'),
       ('lim-velha-aberta', 'Aberta', '38999990000', 'Três Marias', 'Pedido antigo ainda em aberto', 'Thor', 'novo', NOW() - INTERVAL '13 months'),
       ('lim-recente', 'Recente', '38999990000', 'Três Marias', 'Pedido recente já concluído', 'Thor', 'concluida', NOW() - INTERVAL '2 months')`
    );
    await stack.dbQuery(
      `INSERT INTO donations (id, name, email, amount_cents, status, created_at) VALUES
       ('lim-don-confirmada', 'Doadora', 'doadora@exemplo.com', 1000, 'confirmada', NOW() - INTERVAL '13 months'),
       ('lim-don-cancelada', 'Cancelada', 'cancelada@exemplo.com', 1000, 'cancelada', NOW() - INTERVAL '13 months')`
    );
    const preview = await admin.get('/api/admin/cleanup');
    assert.equal(preview.status, 200);
    assert.equal(preview.data.counts.adoptions, 1);
    assert.equal(preview.data.counts.donations, 1);
    assert.equal((await fetch(`${stack.base}/api/admin/cleanup`)).status, 401);

    const done = await admin.post('/api/admin/cleanup', {});
    assert.equal(done.status, 200);
    assert.equal(done.data.deleted.adoptions, 1);
    assert.equal(done.data.deleted.donations, 1);
    const adoptions = (await stack.dbQuery("SELECT id FROM adoptions WHERE id LIKE 'lim-%' ORDER BY id")).rows.map((row) => row.id);
    assert.deepEqual(adoptions, ['lim-recente', 'lim-velha-aberta']);
    const donations = (await stack.dbQuery("SELECT id FROM donations WHERE id LIKE 'lim-%' ORDER BY id")).rows.map((row) => row.id);
    assert.deepEqual(donations, ['lim-don-confirmada']);
    assert.equal((await admin.get('/api/admin/cleanup')).data.total, 0);
  });

  test('achado reencontrado sai do site 12 meses depois de resolvido, e a limpeza apaga; o recente e o aberto continuam', async () => {
    await stack.dbQuery(
      `INSERT INTO reports (id, status, name, animal, location, description, date, resolved_at, created_at) VALUES
       ('lim-ach-velho', 'perdido', 'Velho', 'Cachorro', 'Centro', 'Reencontrado há mais de um ano.', CURRENT_DATE - 400, NOW() - INTERVAL '13 months', NOW() - INTERVAL '14 months'),
       ('lim-ach-recente', 'perdido', 'Recente', 'Gato', 'Centro', 'Reencontrado há dois meses.', CURRENT_DATE - 60, NOW() - INTERVAL '2 months', NOW() - INTERVAL '3 months'),
       ('lim-ach-aberto', 'perdido', 'Aberto', 'Cachorro', 'Centro', 'Ainda procurando, nunca resolvido.', CURRENT_DATE - 400, NULL, NOW() - INTERVAL '14 months')`
    );
    const visitor = createClient(stack.base);
    const publicIds = async () => (await visitor.get('/api/reports?tamanho=50')).data.reports.map((report) => report.id).filter((id) => id.startsWith('lim-ach-'));
    assert.deepEqual((await publicIds()).sort(), ['lim-ach-aberto', 'lim-ach-recente'], 'o resolvido há mais de 12 meses sai do site');
    const preview = await admin.get('/api/admin/cleanup');
    assert.equal(preview.data.counts.reports, 1, 'só o reencontrado há mais de 12 meses entra na limpeza');
    const done = await admin.post('/api/admin/cleanup', {});
    assert.equal(done.data.deleted.reports, 1);
    const left = (await stack.dbQuery("SELECT id FROM reports WHERE id LIKE 'lim-ach-%' ORDER BY id")).rows.map((row) => row.id);
    assert.deepEqual(left, ['lim-ach-aberto', 'lim-ach-recente']);
  });
});

describe('Fase 4: conta de visitante, meus pedidos e exclusão', () => {
  const ANA = { name: 'Ana Visitante', email: 'ana@exemplo.com', password: 'senha-forte-1', acceptPrivacy: true };
  let stack;
  let sink;
  let anon;
  let admin;
  let ana;

  before(async () => {
    sink = await startSmtpSink();
    stack = await startStack({
      RATE_LIMIT_SCALE: '1000',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(sink.port),
      SMTP_SECURE: 'false',
      NOTIFY_EMAIL: 'moderacao@neopetcare.test',
      PUBLIC_URL: 'http://site.test',
      NOTIFY_RETRY_DELAYS_MS: '0',
      UNCONFIRMED_PURGE_MS: '200'
    });
    await createAdminAccount(stack);
    anon = createClient(stack.base);
    admin = createClient(stack.base);
    ana = createClient(stack.base);
    assert.equal((await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password })).status, 200);
  });

  after(async () => {
    await stack.stop();
    await sink.close();
  });

  const sentTo = (address) => sink.messages.filter((mail) => mail.rcpt.some((line) => line.includes(`<${address}>`)));
  const linkTokenFor = (address) => tokenFromNextMail(sink, address, 'confirmar');

  test('o cadastro cria conta pendente, não entra sozinho e manda o link só para o e-mail da pessoa', async () => {
    const response = await anon.post('/api/auth/signup', ANA);
    assert.equal(response.status, 201);
    assert.equal(response.data.pendingConfirmation, true);
    assert.equal(response.headers.get('set-cookie'), null);
    assert.ok(await sink.waitFor(1), 'o e-mail de confirmação chegou (sai em segundo plano)');
    assert.equal(sentTo(ANA.email).length, 1);
    assert.equal(sentTo(ANA.email)[0].rcpt.length, 1, 'o e-mail de confirmação não vai para mais ninguém');
    const blocked = await anon.post('/api/auth/login', ANA);
    assert.equal(blocked.status, 403);
    assert.match(blocked.data.error, /Confirme seu e-mail/);
  });

  test('o link confirma a conta, entra logado e não funciona uma segunda vez', async () => {
    const token = await linkTokenFor(ANA.email);
    const confirmed = await ana.post('/api/auth/confirm', { token });
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.data.user.email, ANA.email);
    // Um visitante sem login (anon) não consegue reaproveitar o mesmo link.
    assert.equal((await anon.post('/api/auth/confirm', { token })).status, 400);
    const returning = createClient(stack.base);
    assert.equal((await returning.post('/api/auth/login', ANA)).status, 200);
  });

  test('link inválido ou expirado é recusado', async () => {
    assert.equal((await anon.post('/api/auth/confirm', { token: 'a'.repeat(64) })).status, 400);
    assert.equal((await anon.post('/api/auth/confirm', { token: 'nao-e-token' })).status, 400);
    const bia = 'bia@exemplo.com';
    const beforeBia = sink.messages.length;
    assert.equal((await anon.post('/api/auth/signup', { name: 'Bia Visitante', email: bia, password: 'senha-forte-2', acceptPrivacy: true })).status, 201);
    // O token só existe depois que o e-mail de confirmação é gerado em segundo plano: espera por ele antes de mexer na validade.
    assert.ok(await sink.waitFor(beforeBia + 1), 'o e-mail de confirmação sai em segundo plano');
    assert.equal((await anon.post('/api/auth/signup', { name: 'Sem Aceite', email: 'sem@exemplo.com', password: 'senha-forte-3' })).status, 400);
    await stack.dbQuery("UPDATE account_tokens SET expires_at = NOW() - INTERVAL '1 minute' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [bia]);
    assert.equal((await anon.post('/api/auth/confirm', { token: await linkTokenFor(bia) })).status, 400);
  });

  test('cadastro repetido responde igual e não manda outro e-mail; reenviar só vale para conta pendente', async () => {
    assert.equal((await anon.post('/api/auth/signup', ANA)).status, 201);
    await settle();
    assert.equal(sentTo(ANA.email).length, 1);
    const before = sink.messages.length;
    assert.equal((await anon.post('/api/auth/resend', { email: 'bia@exemplo.com' })).status, 200);
    assert.ok(await sink.waitFor(before + 1), 'o reenvio para a conta pendente sai em segundo plano');
    assert.equal(sentTo('bia@exemplo.com').length, 2);
    assert.equal((await anon.post('/api/auth/resend', { email: ANA.email })).status, 200, 'conta já confirmada: resposta igual');
    await settle();
    assert.equal(sentTo(ANA.email).length, 1, 'e nenhum e-mail saiu para ela');
  });

  test('Meus pedidos mostra só o que foi enviado com esta conta', async () => {
    assert.equal((await anon.get('/api/account/requests')).status, 401);
    const pet = (await admin.post('/api/admin/pets', { name: 'Thor', species: 'cao', city: 'Três Marias, MG', status: 'disponivel', description: 'Filhote dócil e já vermifugado.', photos: [jpegDataUri(1)] })).data.pet;
    const adoption = { petId: pet.id, phone: '38988887777', city: 'Três Marias', message: 'Quero muito adotar o Thor.', housing: 'sitio', otherPets: 'caes-gatos', hasChildren: true, familyAgrees: 'moro-sozinho', acceptCommitment: true };
    assert.equal((await anon.post('/api/adoptions', { ...adoption, name: ANA.name })).status, 401, 'sem conta, não existe pedido');
    assert.equal((await ana.post('/api/adoptions', { ...adoption, name: ANA.name })).status, 201);
    const carla = await loggedInAccount(stack, { id: 'u-carla', name: 'Carla Anônima', email: 'carla@exemplo.com', password: 'senha-carla-123' });
    assert.equal((await carla.post('/api/adoptions', { ...adoption, name: 'Carla Anônima', phone: '38977776666' })).status, 201);
    const today = new Date().toISOString().slice(0, 10);
    assert.equal((await ana.post('/api/reports', { status: 'perdido', name: ANA.name, animal: 'Cachorro', location: 'Centro', description: 'Cachorro marrom com coleira.', date: today, contactPhone: '38988887777', acceptPublicPhone: true })).status, 201);
    assert.equal((await ana.post('/api/contact', { name: ANA.name, email: ANA.email, subject: 'adocao', message: 'Tenho quintal e gostaria de saber mais sobre o Thor.', acceptPrivacy: true })).status, 201);
    const { data } = await ana.get('/api/account/requests');
    assert.equal(data.adoptions.length, 1);
    assert.equal(data.adoptions[0].pet, 'Thor');
    assert.equal(data.reports.length, 1);
    assert.equal(data.messages.length, 1);
    assert.equal(data.retentionMonths, 12);
    assert.ok(!JSON.stringify(data).includes('Carla'), 'pedido de outra conta não aparece na conta de Ana');
  });

  test('excluir a conta exige a senha, encerra a sessão e deixa o pedido sem vínculo', async () => {
    assert.equal((await ana.post('/api/account/delete', { password: 'errada-errada' })).status, 401);
    assert.equal((await ana.get('/api/me')).data.user.email, ANA.email);
    assert.equal((await ana.post('/api/account/delete', { password: ANA.password })).status, 200);
    assert.equal((await ana.get('/api/me')).data.user, null);
    assert.equal((await ana.post('/api/auth/login', ANA)).status, 401);
    const left = await stack.dbQuery("SELECT user_id FROM adoptions WHERE name = 'Ana Visitante'");
    assert.equal(left.rows.length, 1);
    assert.equal(left.rows[0].user_id, null);
  });

  test('contas nunca confirmadas são apagadas depois de 7 dias, na próxima vez que alguém se cadastra', async () => {
    await stack.dbQuery("INSERT INTO users (id, name, email, password_hash, pending_confirmation, created_at) VALUES ('velha-pendente', 'Velha Pendente', 'velha@exemplo.com', 'nao-usada', TRUE, NOW() - INTERVAL '8 days')");
    assert.equal((await anon.post('/api/auth/signup', { name: 'Nova Pessoa', email: 'nova@exemplo.com', password: 'senha-forte-4', acceptPrivacy: true })).status, 201);
    assert.equal(Number((await stack.dbQuery("SELECT COUNT(*) AS total FROM users WHERE email = 'velha@exemplo.com'")).rows[0].total), 0);
  });

  test('a limpeza de contas não confirmadas roda sozinha, sem ninguém se cadastrar', async () => {
    await stack.dbQuery("INSERT INTO users (id, name, email, password_hash, pending_confirmation, created_at) VALUES ('sozinha-pendente', 'Sozinha Pendente', 'sozinha@exemplo.com', 'nao-usada', TRUE, NOW() - INTERVAL '8 days')");
    const deadline = Date.now() + 5000;
    let total = 1;
    while (total > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      total = Number((await stack.dbQuery("SELECT COUNT(*) AS total FROM users WHERE email = 'sozinha@exemplo.com'")).rows[0].total);
    }
    assert.equal(total, 0, 'a limpeza periódica apagou a conta sem nenhum cadastro novo');
  });

  test('a conta de moderação não pode ser excluída por esta rota', async () => {
    assert.equal((await admin.post('/api/account/delete', { password: ADMIN.password })).status, 403);
    assert.equal((await admin.get('/api/admin/summary')).status, 200);
  });

  test('criar o administrador com um e-mail que tinha cadastro pendente deixa a conta confirmada', async () => {
    const owner = { name: 'Dono Pendente', email: 'dono@exemplo.com', password: 'senha-do-dono-1', acceptPrivacy: true };
    assert.equal((await anon.post('/api/auth/signup', owner)).status, 201);
    assert.equal((await anon.post('/api/auth/login', { email: owner.email, password: owner.password })).status, 403, 'antes, a conta está pendente');
    const result = await runCreateAdmin(stack, { name: owner.name, email: owner.email, password: 'senha-do-dono-2' });
    assert.ok(result.ok, result.stderr);
    const login = createClient(stack.base);
    const entered = await login.post('/api/auth/login', { email: owner.email, password: 'senha-do-dono-2' });
    assert.equal(entered.status, 200, 'o administrador entra sem precisar confirmar o e-mail de novo');
    assert.equal(entered.data.user.role, 'admin');
  });

  test('a moderação apaga de vez o que pediram para apagar: adoção, parceiro, voluntário e ocorrência', async () => {
    const pet = (await admin.post('/api/admin/pets', { name: 'Apagável', species: 'gato', city: 'Três Marias, MG', status: 'disponivel', description: 'Gatinho criado só para o teste de exclusão.' })).data.pet;
    const quem = await loggedInAccount(stack, { id: 'u-quem-pede', name: 'Quem Pede', email: 'quem.pede@exemplo.com', password: 'senha-quem-pede-1' });
    const adoption = await quem.post('/api/adoptions', { petId: pet.id, name: 'Quem Pede', phone: '38999990000', city: 'Três Marias', message: 'Quero adotar, por favor.', housing: 'apartamento', otherPets: 'nao', hasChildren: false, familyAgrees: 'sim', acceptCommitment: true });
    assert.equal(adoption.status, 201);
    assert.equal((await anon.post('/api/partners', { organization: 'ONG Apagável', partnerType: 'ong', phone: '38999990001', location: 'Três Marias, MG' })).status, 201);
    assert.equal((await anon.post('/api/volunteers', { name: 'Voluntária Apagável', phone: '38999990002', city: 'Três Marias' })).status, 201);
    const report = await anon.post('/api/reports', { status: 'perdido', name: 'Gatinho Apagável', animal: 'Gato', location: 'Centro, Três Marias', description: 'Gatinho perdido, teste de exclusão.', date: new Date().toISOString().slice(0, 10), contactPhone: '38999990003', acceptPublicPhone: true, photo: jpegDataUri(4) });
    assert.equal(report.status, 201);

    const listed = async (resource) => (await admin.get(`/api/admin/${resource}`)).data.items;
    const ids = {
      adoptions: (await listed('adoptions')).find((item) => item.name === 'Quem Pede').id,
      partners: (await listed('partners')).find((item) => item.organization === 'ONG Apagável').id,
      volunteers: (await listed('volunteers')).find((item) => item.name === 'Voluntária Apagável').id,
      reports: report.data.report.id
    };
    assert.equal((await anon.delete(`/api/admin/adoptions/${ids.adoptions}`)).status, 401, 'visitante não apaga nada do painel');
    for (const [resource, id] of Object.entries(ids)) {
      assert.equal((await admin.delete(`/api/admin/${resource}/${id}`)).status, 200, resource);
      assert.equal((await admin.delete(`/api/admin/${resource}/${id}`)).status, 404, `${resource} já apagado`);
    }
    assert.equal((await fetch(stack.base + report.data.report.photo)).status, 404, 'a foto da ocorrência foi junto');
    assert.equal((await listed('adoptions')).some((item) => item.id === ids.adoptions), false);
    assert.equal((await listed('partners')).some((item) => item.id === ids.partners), false);
    assert.equal((await listed('volunteers')).some((item) => item.id === ids.volunteers), false);
  });
});

describe('Fase 4: esqueci a senha', () => {
  const CARLA = { name: 'Carla Esquecida', email: 'carla@exemplo.com', password: 'senha-antiga-1', acceptPrivacy: true };
  let stack;
  let sink;
  let anon;
  let carla;

  before(async () => {
    sink = await startSmtpSink();
    stack = await startStack({
      RATE_LIMIT_SCALE: '1000',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(sink.port),
      SMTP_SECURE: 'false',
      NOTIFY_EMAIL: 'moderacao@neopetcare.test',
      PUBLIC_URL: 'http://site.test',
      NOTIFY_RETRY_DELAYS_MS: '0'
    });
    anon = createClient(stack.base);
    carla = createClient(stack.base);
    assert.equal((await anon.post('/api/auth/signup', CARLA)).status, 201);
    assert.equal((await carla.post('/api/auth/confirm', { token: await tokenFromMail(CARLA.email, 'confirmar') })).status, 200);
  });

  after(async () => {
    await stack.stop();
    await sink.close();
  });

  const sentTo = (address) => sink.messages.filter((mail) => mail.rcpt.some((line) => line.includes(`<${address}>`)));
  const tokenFromMail = (address, param) => tokenFromNextMail(sink, address, param);
  // Pede a troca e espera o e-mail chegar antes de ler o link.
  const requestReset = async (email) => {
    const count = sink.messages.length;
    assert.equal((await anon.post('/api/auth/forgot', { email })).status, 200);
    assert.ok(await sink.waitFor(count + 1), 'o e-mail de troca chegou');
    return tokenFromMail(email, 'redefinir');
  };

  test('pedir a troca responde igual com ou sem conta, e só manda o link para a conta confirmada', async () => {
    const count = sink.messages.length;
    const known = await anon.post('/api/auth/forgot', { email: CARLA.email });
    const unknown = await anon.post('/api/auth/forgot', { email: 'ninguem@exemplo.com' });
    assert.equal(known.status, 200);
    assert.equal(unknown.status, 200);
    assert.deepEqual(known.data, unknown.data, 'a resposta não revela quem tem conta');
    assert.ok(await sink.waitFor(count + 1), 'o link chegou');
    assert.equal(sink.messages.length, count + 1, 'só um e-mail, e só para a conta que existe');
    assert.equal(sentTo(CARLA.email).slice(-1)[0].rcpt.length, 1);
  });

  test('conta ainda não confirmada não recebe link de troca', async () => {
    const dani = { name: 'Dani Pendente', email: 'dani@exemplo.com', password: 'senha-dani-1', acceptPrivacy: true };
    assert.equal((await anon.post('/api/auth/signup', dani)).status, 201);
    // A confirmação do cadastro sai em segundo plano: espera ela chegar antes de contar o que a troca manda.
    assert.ok(await sink.waitFor(sink.messages.length + 1), 'a confirmação do cadastro chegou');
    const count = sink.messages.length;
    assert.equal((await anon.post('/api/auth/forgot', { email: dani.email })).status, 200);
    await settle();
    assert.equal(sink.messages.length, count, 'nenhum e-mail foi enviado');
  });

  test('o link troca a senha, derruba as sessões abertas e não serve uma segunda vez', async () => {
    assert.ok((await carla.get('/api/me')).data.user, 'antes da troca, Carla ainda está logada');
    const token = await tokenFromMail(CARLA.email, 'redefinir');
    assert.equal((await anon.post('/api/auth/reset', { token, password: 'senha-nova-2' })).status, 200);
    assert.equal((await anon.post('/api/auth/login', { email: CARLA.email, password: CARLA.password })).status, 401, 'a senha antiga deixou de valer');
    assert.equal((await createClient(stack.base).post('/api/auth/login', { email: CARLA.email, password: 'senha-nova-2' })).status, 200);
    assert.equal((await carla.get('/api/me')).data.user, null, 'a sessão antiga foi derrubada');
    assert.equal((await anon.post('/api/auth/reset', { token, password: 'senha-nova-3' })).status, 400, 'o mesmo link não serve duas vezes');
  });

  test('link inválido, senha curta e link vencido são recusados; senha curta não gasta o link', async () => {
    assert.equal((await anon.post('/api/auth/reset', { token: 'nao-e-token', password: 'senha-nova-4' })).status, 400);
    const token = await requestReset(CARLA.email);
    assert.equal((await anon.post('/api/auth/reset', { token, password: 'curta' })).status, 400, 'senha curta é recusada');
    assert.equal((await anon.post('/api/auth/reset', { token, password: 'senha-nova-4' })).status, 200, 'o mesmo link ainda vale depois do erro');
    const expired = await requestReset(CARLA.email);
    await stack.dbQuery("UPDATE account_tokens SET expires_at = NOW() - INTERVAL '1 minute' WHERE purpose = 'redefinir-senha'");
    assert.equal((await anon.post('/api/auth/reset', { token: expired, password: 'senha-nova-5' })).status, 400, 'link vencido é recusado');
  });
});

describe('Newsletter com dupla confirmação, aceite e saída', () => {
  let stack;
  let sink;
  let anon;
  let admin;

  before(async () => {
    sink = await startSmtpSink();
    stack = await startStack({
      RATE_LIMIT_SCALE: '1000',
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(sink.port),
      SMTP_SECURE: 'false',
      NOTIFY_EMAIL: 'moderacao@neopetcare.test',
      PUBLIC_URL: 'http://site.test',
      NOTIFY_RETRY_DELAYS_MS: '0',
      UNCONFIRMED_PURGE_MS: '200'
    });
    await createAdminAccount(stack);
    anon = createClient(stack.base);
    admin = createClient(stack.base);
    assert.equal((await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password })).status, 200);
  });

  after(async () => {
    await stack.stop();
    await sink.close();
  });

  const row = async (email) => (await stack.dbQuery('SELECT consent_at, confirmed_at, confirmation_requested_at FROM newsletter WHERE email = $1', [email])).rows[0] ?? null;
  const inList = async (email) => Number((await stack.dbQuery('SELECT COUNT(*) AS total FROM newsletter WHERE email = $1 AND confirmed_at IS NOT NULL', [email])).rows[0].total);
  const sentTo = (address) => sink.messages.filter((mail) => mail.rcpt.some((line) => line.includes(`<${address}>`)));
  const tokenFromMail = (address) => tokenFromNextMail(sink, address, 'confirmar-newsletter');
  const confirm = (token) => anon.post('/api/newsletter/confirmar', { token });
  const totalConfirmed = async () => (await admin.get('/api/admin/summary')).data.totals.newsletter;

  test('sem a caixa marcada, o e-mail não é guardado e nenhum e-mail sai', async () => {
    assert.equal((await anon.post('/api/newsletter', { email: 'semaceite@exemplo.com' })).status, 400);
    assert.equal((await anon.post('/api/newsletter', { email: 'semaceite@exemplo.com', consent: false })).status, 400);
    assert.equal(await row('semaceite@exemplo.com'), null);
    await settle();
    assert.equal(sink.messages.length, 0);
  });

  test('com a caixa marcada, o e-mail fica pendente, recebe o link e ainda não conta na lista', async () => {
    assert.equal((await anon.post('/api/newsletter', { email: 'ana.news@exemplo.com', consent: true })).status, 201);
    assert.ok(await sink.waitFor(1), 'o link de confirmação chegou (sai em segundo plano)');
    const pending = await row('ana.news@exemplo.com');
    assert.ok(pending.consent_at, 'a data da caixa foi guardada');
    assert.ok(pending.confirmation_requested_at, 'o pedido de confirmação ficou com data: começa o prazo de 30 dias');
    assert.equal(pending.confirmed_at, null, 'ainda não confirmado');
    assert.equal(sentTo('ana.news@exemplo.com').length, 1);
    assert.equal(sentTo('ana.news@exemplo.com')[0].rcpt.length, 1, 'o link não vai para mais ninguém');
    assert.equal(await totalConfirmed(), 0, 'pendente não entra na contagem');
  });

  test('o link confirma a inscrição, vale uma vez e a contagem sobe', async () => {
    const token = await tokenFromMail('ana.news@exemplo.com');
    assert.equal((await confirm(token)).status, 200);
    assert.ok((await row('ana.news@exemplo.com')).confirmed_at, 'a data da confirmação foi guardada');
    assert.equal((await confirm(token)).status, 400, 'o mesmo link não serve de novo');
    assert.equal(await totalConfirmed(), 1);
    assert.equal((await confirm('a'.repeat(64))).status, 400);
    assert.equal((await confirm('nao-e-token')).status, 400);
  });

  test('quem já confirmou não recebe outro link, e a resposta é igual', async () => {
    const before = sink.messages.length;
    const again = await anon.post('/api/newsletter', { email: 'ana.news@exemplo.com', consent: true });
    assert.equal(again.status, 201);
    assert.equal(again.data.pendingConfirmation, true);
    await settle();
    assert.equal(sink.messages.length, before, 'nenhum e-mail novo');
    assert.equal(await inList('ana.news@exemplo.com'), 1);
  });

  test('link vencido não confirma; um novo cadastro gera um link novo', async () => {
    assert.equal((await anon.post('/api/newsletter', { email: 'vencido@exemplo.com', consent: true })).status, 201);
    const old = await tokenFromMail('vencido@exemplo.com');
    await stack.dbQuery("UPDATE newsletter SET confirm_expires_at = NOW() - INTERVAL '1 minute' WHERE email = 'vencido@exemplo.com'");
    assert.equal((await confirm(old)).status, 400, 'link vencido é recusado');
    assert.equal(await inList('vencido@exemplo.com'), 0);
    assert.equal((await anon.post('/api/newsletter', { email: 'vencido@exemplo.com', consent: true })).status, 201);
    const fresh = await tokenFromMail('vencido@exemplo.com');
    assert.notEqual(fresh, old);
    assert.equal((await confirm(fresh)).status, 200);
    assert.equal(await inList('vencido@exemplo.com'), 1);
  });

  test('cadastro antigo sem aceite não entra sozinho; o pedido do painel manda o link e não repete para quem tem link válido', async () => {
    await stack.dbQuery("INSERT INTO newsletter (email) VALUES ('antigo@exemplo.com')");
    assert.equal((await row('antigo@exemplo.com')).consent_at, null, 'cadastro antigo não tem aceite registrado');
    assert.equal(await inList('antigo@exemplo.com'), 0, 'e não entra na lista');
    const before = sink.messages.length;
    const asked = await admin.post('/api/admin/newsletter/pedir-confirmacao', {});
    assert.equal(asked.status, 200);
    assert.deepEqual(asked.data, { ok: true, enviados: 1, falhas: 0, restantes: 0 }, 'só o antigo ainda não confirmou');
    const requested = (await stack.dbQuery("SELECT confirmation_requested_at FROM newsletter WHERE email = 'antigo@exemplo.com'")).rows[0];
    assert.ok(requested.confirmation_requested_at, 'o pedido do painel também grava a data, e o prazo de 30 dias começa nele');
    assert.ok(await sink.waitFor(before + 1), 'o pedido chegou');
    assert.equal(sentTo('antigo@exemplo.com').length, 1);
    const again = await admin.post('/api/admin/newsletter/pedir-confirmacao', {});
    assert.equal(again.data.enviados, 0, 'quem tem link válido não recebe outro pedido');
    assert.equal((await confirm(await tokenFromMail('antigo@exemplo.com'))).status, 200);
    assert.equal(await inList('antigo@exemplo.com'), 1);
  });

  test('o painel separa confirmados e aguardando, e mostra a data do aceite', async () => {
    await anon.post('/api/newsletter', { email: 'pendente@exemplo.com', consent: true });
    await tokenFromMail('pendente@exemplo.com');
    const aguardando = (await admin.get('/api/admin/newsletter?situacao=aguardando')).data.items.map((item) => item.email);
    assert.deepEqual(aguardando, ['pendente@exemplo.com']);
    const confirmados = (await admin.get('/api/admin/newsletter?situacao=confirmados')).data.items.map((item) => item.email).sort();
    assert.deepEqual(confirmados, ['ana.news@exemplo.com', 'antigo@exemplo.com', 'vencido@exemplo.com']);
    const items = (await admin.get('/api/admin/newsletter')).data.items;
    assert.ok(items.some((item) => item.email === 'ana.news@exemplo.com' && item.consentAt && item.confirmedAt));
  });

  test('sair não exige login e responde igual, esteja o e-mail na lista ou não', async () => {
    const gone = await anon.post('/api/newsletter/sair', { email: 'ana.news@exemplo.com' });
    const never = await anon.post('/api/newsletter/sair', { email: 'ninguem@exemplo.com' });
    assert.equal(gone.status, 200);
    assert.deepEqual(gone.data, never.data);
    assert.equal(await inList('ana.news@exemplo.com'), 0);
  });

  test('o painel tira e-mails da lista; quem não é moderação não tira', async () => {
    const stranger = createClient(stack.base);
    assert.equal((await stranger.post('/api/admin/newsletter/remover', { email: 'antigo@exemplo.com' })).status, 401);
    assert.equal((await admin.post('/api/admin/newsletter/remover', { email: 'antigo@exemplo.com' })).status, 200);
    assert.equal(await inList('antigo@exemplo.com'), 0);
    assert.equal((await admin.post('/api/admin/newsletter/remover', { email: 'antigo@exemplo.com' })).status, 404);
  });

  test('pedido de confirmação parado há 30 dias é apagado; confirmado, dentro do prazo e sem pedido nenhum ficam', async () => {
    await stack.dbQuery("INSERT INTO newsletter (email, confirmation_requested_at) VALUES ('parado@exemplo.com', NOW() - INTERVAL '31 days'), ('no-prazo@exemplo.com', NOW() - INTERVAL '29 days')");
    await stack.dbQuery("INSERT INTO newsletter (email, confirmation_requested_at, confirmed_at) VALUES ('confirmou@exemplo.com', NOW() - INTERVAL '90 days', NOW() - INTERVAL '60 days')");
    await stack.dbQuery("INSERT INTO newsletter (email) VALUES ('sem-pedido@exemplo.com')");
    const deadline = Date.now() + 5000;
    while ((await row('parado@exemplo.com')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(await row('parado@exemplo.com'), null, 'a limpeza periódica apagou o pedido parado');
    assert.ok(await row('no-prazo@exemplo.com'), 'dentro dos 30 dias, continua na tabela');
    assert.ok(await row('confirmou@exemplo.com'), 'quem confirmou não some por esta regra');
    assert.ok(await row('sem-pedido@exemplo.com'), 'sem pedido nenhum não tem prazo: fica até o painel pedir a confirmação');
  });
});

// Revisão: os e-mails de conta têm limite por endereço (3 por hora) e teto por tipo: confirmação e troca de senha
// têm contas separadas, então um surto de cadastros não impede a troca de senha de ninguém.
// Este servidor roda SEM RATE_LIMIT_SCALE, de propósito: os limites reais precisam aparecer aqui.
describe('Revisão: limites de e-mail de conta (com teto por tipo)', () => {
  const ANA = { name: 'Ana Limite', email: 'ana.limite@exemplo.com', password: 'senha-forte-1', acceptPrivacy: true };
  const BIA = { name: 'Bia Limite', email: 'bia.limite@exemplo.com', password: 'senha-forte-2', acceptPrivacy: true };
  let stack;
  let sink;
  let anon;

  before(async () => {
    sink = await startSmtpSink();
    stack = await startStack({
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(sink.port),
      SMTP_SECURE: 'false',
      NOTIFY_EMAIL: 'moderacao@neopetcare.test',
      PUBLIC_URL: 'http://site.test',
      NOTIFY_RETRY_DELAYS_MS: '0',
      NOTIFY_ACCOUNT_MAX_PER_HOUR: '1'
    });
    anon = createClient(stack.base);
  });

  after(async () => {
    await stack.stop();
    await sink.close();
  });

  const sentTo = (address) => sink.messages.filter((mail) => mail.rcpt.some((line) => line.includes(`<${address}>`)));
  const tokenFromMail = (address, param) => tokenFromNextMail(sink, address, param);

  test('o teto de envio por hora (1 neste teste) deixa passar um e-mail; o excedente responde igual e não manda nada', async () => {
    assert.equal((await anon.post('/api/auth/signup', ANA)).status, 201, 'primeiro cadastro: envia a confirmação (o teto de 1 foi usado)');
    assert.ok(await sink.waitFor(1), 'a confirmação chegou');
    assert.equal((await anon.post('/api/auth/signup', ANA)).status, 201, 'repetido responde igual e não envia nada');
    const before = sink.messages.length;
    const capped = await anon.post('/api/auth/resend', { email: ANA.email });
    assert.equal(capped.status, 200, 'o reenvio responde igual mesmo com o teto cheio: quem chama não fica sabendo');
    await settle();
    assert.equal(sink.messages.length, before, 'o teto recusou o envio, e nada saiu');
    assert.equal((await anon.post('/api/auth/resend', { email: ANA.email })).status, 429, 'a quarta tentativa para o mesmo endereço é barrada antes de tudo');
  });

  test('cadastro com o teto cheio responde igual e fica pendente: a conta existe e o reenvio ainda pode mandar o link', async () => {
    const response = await anon.post('/api/auth/signup', BIA);
    assert.equal(response.status, 201, 'a resposta não revela que o envio falhou');
    const { rows } = await stack.dbQuery('SELECT pending_confirmation FROM users WHERE email = $1', [BIA.email]);
    assert.equal(rows[0]?.pending_confirmation, true, 'a conta fica pendente, à espera do reenvio');
  });

  test('o teto de confirmações não bloqueia a troca de senha: o link de redefinição chega mesmo assim', async () => {
    assert.equal((await anon.post('/api/auth/confirm', { token: await tokenFromMail(ANA.email, 'confirmar') })).status, 200);
    const count = sink.messages.length;
    assert.equal((await anon.post('/api/auth/forgot', { email: ANA.email })).status, 200);
    assert.ok(await sink.waitFor(count + 1), 'o e-mail de troca de senha chegou, apesar do teto de confirmações');
    const reset = await anon.post('/api/auth/reset', { token: await tokenFromMail(ANA.email, 'redefinir'), password: 'senha-nova-99' });
    assert.equal(reset.status, 200);
    assert.equal((await anon.post('/api/auth/login', { email: ANA.email, password: 'senha-nova-99' })).status, 200);
  });
});

describe('Revisão: validades calculadas pelo relógio do banco', () => {
  // A sessão entra no banco com NOW() + 24 h e é conferida com NOW(). Se alguém voltar a usar o relógio do Node,
  // esta conta deixa de bater quando as duas máquinas tiverem horas diferentes.
  test('a sessão vale 24 horas contadas a partir do banco', async () => {
    const stack = await startStack({});
    try {
      await createAdminAccount(stack);
      const admin = createClient(stack.base);
      const login = await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password });
      assert.equal(login.status, 200);
      const { rows } = await stack.dbQuery('SELECT EXTRACT(EPOCH FROM (expires_at - NOW())) AS seconds FROM sessions');
      const seconds = Number(rows[0].seconds);
      assert.ok(seconds > 86_300 && seconds <= 86_400, `validade da sessão deveria ser ~86400 s, veio ${seconds}`);
    } finally {
      await stack.stop();
    }
  });
});
