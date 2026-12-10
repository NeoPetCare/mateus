import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startStack, createClient, projectDir } from './helpers.mjs';

// Fase 6: paginação (pagina/tamanho) e filtros das listas públicas (pets, achados, WikiPet) e do painel.
const ADMIN = { name: 'Moderadora Listas', email: 'listas@neopetcare.test', password: 'senha-forte-456' };
const execFileAsync = promisify(execFile);
const today = new Date().toISOString().slice(0, 10);

function report(overrides) {
  return { status: 'perdido', name: 'Pet', animal: 'Cachorro', location: 'Centro, Três Marias', description: 'Cachorro de porte médio.', date: today, contactPhone: '38988887777', acceptPublicPhone: true, ...overrides };
}

const names = (items) => items.map((item) => item.name).sort();

describe('Listas paginadas e filtros (Fase 6)', () => {
  let stack;
  let anon;
  let admin;

  before(async () => {
    stack = await startStack({ RATE_LIMIT_SCALE: '1000' });
    await execFileAsync(process.execPath, ['scripts/create-admin.js'], {
      cwd: projectDir,
      env: { ...stack.env, ADMIN_NAME: ADMIN.name, ADMIN_EMAIL: ADMIN.email, ADMIN_PASSWORD: ADMIN.password },
      timeout: 30_000
    });
    anon = createClient(stack.base);
    admin = createClient(stack.base);
    assert.equal((await admin.post('/api/auth/login', { email: ADMIN.email, password: ADMIN.password })).status, 200);

    // Achados: 3 perdidos e 2 encontrados. Um deles tem "%" e "_" no texto, para provar o escape dos filtros.
    const reports = [
      report({ name: 'Bolinha', description: 'Coleira vermelha.', location: 'Centro, Três Marias' }),
      report({ name: 'Mimi', animal: 'Gato', description: 'Gata cinza.', location: 'Bairro Novo' }),
      report({ name: 'Thor', description: 'Pelo 100% preto, mancha_branca no peito.', location: 'Centro, Três Marias' }),
      report({ status: 'encontrado', name: 'Sem nome', animal: 'Gato', description: 'Gato encontrado na praça.', location: 'Bairro Novo' }),
      report({ status: 'encontrado', name: 'Pardal', animal: 'Cachorro', description: 'Cão sem coleira.', location: 'Vila Nova' })
    ];
    for (const item of reports) assert.equal((await anon.post('/api/reports', item)).status, 201);

    const pets = [
      { name: 'Mia', species: 'gato', size: 'pequeno', ageBand: 'filhote', city: 'Três Marias, MG', status: 'disponivel', description: 'Gatinha carinhosa e vacinada.' },
      { name: 'Rex', species: 'cao', size: 'grande', ageBand: 'adulto', city: 'Três Marias, MG', status: 'disponivel', description: 'Cão dócil e castrado.' },
      { name: 'Nina', species: 'gato', size: 'medio', ageBand: 'idoso', city: 'Abaeté, MG', status: 'disponivel', description: 'Gata idosa, muito calma.' },
      { name: 'Lia', species: 'gato', size: 'pequeno', ageBand: 'jovem', city: 'Três Marias, MG', status: 'reservado', description: 'Gatinha reservada para uma família.' },
      { name: 'Oculta', species: 'cao', size: 'pequeno', ageBand: 'jovem', city: 'Três Marias, MG', status: 'oculto', description: 'Cão que não deve aparecer no site.' }
    ];
    for (const pet of pets) assert.equal((await admin.post('/api/admin/pets', pet)).status, 201);

    const articles = [
      { title: 'Primeiros cuidados com filhotes', category: 'cuidados', author: 'Ana', summary: 'Mantenha o filhote aquecido.' },
      { title: 'Vacinas essenciais', category: 'saude', author: 'Bruno', summary: 'Calendário vacinal do cão e do gato.' },
      { title: 'Seus direitos ao adotar', category: 'direitos', author: 'Carla', summary: 'O que perguntar antes de levar um animal.' }
    ];
    for (const article of articles) assert.equal((await anon.post('/api/wiki/articles', article)).status, 201);
    const pending = (await admin.get('/api/admin/wiki?tamanho=50')).data.items;
    assert.equal(pending.length, 3);
    for (const item of pending) assert.equal((await admin.patch(`/api/admin/wiki/${item.id}`, { status: 'aprovado' })).status, 200);
  });

  after(async () => {
    await stack.stop();
  });

  describe('paginação', () => {
    test('sem parâmetros: página 1, tamanho 12, total e hasMore', async () => {
      const body = (await anon.get('/api/reports')).data;
      assert.equal(body.pagina, 1);
      assert.equal(body.tamanho, 12);
      assert.equal(body.total, 5);
      assert.equal(body.reports.length, 5);
      assert.equal(body.hasMore, false);
    });

    test('páginas de 2 cobrem tudo, sem repetir item', async () => {
      const pages = [];
      for (let pagina = 1; pagina <= 3; pagina += 1) pages.push((await anon.get(`/api/reports?tamanho=2&pagina=${pagina}`)).data);
      assert.deepEqual(pages.map((page) => page.reports.length), [2, 2, 1]);
      assert.deepEqual(pages.map((page) => page.hasMore), [true, true, false]);
      assert.equal(new Set(pages.flatMap((page) => page.reports.map((item) => item.id))).size, 5);
    });

    test('página além do fim volta vazia, sem erro', async () => {
      const body = (await anon.get('/api/reports?pagina=9')).data;
      assert.deepEqual(body.reports, []);
      assert.equal(body.hasMore, false);
      assert.equal(body.total, 5);
    });

    test('tamanho acima de 50 vira 50', async () => {
      assert.equal((await anon.get('/api/reports?tamanho=500')).data.tamanho, 50);
    });

    test('pagina e tamanho inválidos respondem 400', async () => {
      for (const query of ['pagina=0', 'pagina=-1', 'pagina=abc', 'pagina=1.5', 'tamanho=0', 'tamanho=x']) {
        assert.equal((await anon.get(`/api/reports?${query}`)).status, 400, query);
      }
    });
  });

  describe('filtros de achados e perdidos', () => {
    test('tipo separa perdidos e encontrados; valor fora da lista responde 400', async () => {
      const lost = (await anon.get('/api/reports?tipo=perdido')).data;
      assert.equal(lost.total, 3);
      assert.ok(lost.reports.every((item) => item.status === 'perdido'));
      const found = (await anon.get('/api/reports?tipo=encontrado')).data;
      assert.equal(found.total, 2);
      assert.ok(found.reports.every((item) => item.status === 'encontrado'));
      assert.equal((await anon.get('/api/reports?tipo=qualquer')).status, 400);
    });

    test('cidade procura no local, sem diferenciar maiúsculas', async () => {
      const body = (await anon.get('/api/reports?cidade=MARIAS')).data;
      assert.deepEqual(names(body.reports), ['Bolinha', 'Thor']);
    });

    test('texto procura em nome, animal, local e descrição', async () => {
      assert.deepEqual(names((await anon.get('/api/reports?texto=gato')).data.reports), ['Mimi', 'Sem nome']);
    });

    test('texto com _ e % é literal, não coringa', async () => {
      assert.deepEqual(names((await anon.get('/api/reports?texto=_')).data.reports), ['Thor'], 'o _ não pode casar com qualquer letra');
      assert.deepEqual(names((await anon.get('/api/reports?texto=%25')).data.reports), ['Thor'], 'o % não pode casar com tudo');
    });

    test('desde usa data real no formato AAAA-MM-DD', async () => {
      assert.equal((await anon.get(`/api/reports?desde=${today}`)).data.total, 5);
      assert.equal((await anon.get('/api/reports?desde=2999-01-01')).data.total, 0);
      assert.equal((await anon.get('/api/reports?desde=2026-02-31')).status, 400);
      assert.equal((await anon.get('/api/reports?desde=ontem')).status, 400);
    });

    test('filtros combinam entre si', async () => {
      const body = (await anon.get('/api/reports?tipo=perdido&cidade=marias')).data;
      assert.deepEqual(names(body.reports), ['Bolinha', 'Thor']);
    });

    test('texto com mais de 100 caracteres responde 400', async () => {
      assert.equal((await anon.get(`/api/reports?texto=${'a'.repeat(101)}`)).status, 400);
    });
  });

  describe('filtros de pets (público)', () => {
    test('lista pública mostra disponíveis e reservados, nunca os ocultos', async () => {
      const body = (await anon.get('/api/pets')).data;
      assert.deepEqual(names(body.pets), ['Lia', 'Mia', 'Nina', 'Rex']);
      assert.equal(body.total, 4);
    });

    test('espécie, porte e faixa de idade filtram; a faixa vem em ageBand', async () => {
      assert.deepEqual(names((await anon.get('/api/pets?especie=gato')).data.pets), ['Lia', 'Mia', 'Nina']);
      assert.deepEqual(names((await anon.get('/api/pets?porte=grande')).data.pets), ['Rex']);
      assert.deepEqual(names((await anon.get('/api/pets?faixa=idoso')).data.pets), ['Nina']);
      const combined = (await anon.get('/api/pets?faixa=filhote&especie=gato')).data.pets;
      assert.deepEqual(names(combined), ['Mia']);
      assert.equal(combined[0].ageBand, 'filhote');
    });

    test('cidade procura por trecho', async () => {
      assert.deepEqual(names((await anon.get('/api/pets?cidade=marias')).data.pets), ['Lia', 'Mia', 'Rex']);
    });

    test('valores de filtro fora da lista respondem 400', async () => {
      assert.equal((await anon.get('/api/pets?especie=dragao')).status, 400);
      assert.equal((await anon.get('/api/pets?faixa=bebe')).status, 400);
      assert.equal((await anon.get('/api/pets?porte=enorme')).status, 400);
    });

    test('paginação também vale para pets', async () => {
      const first = (await anon.get('/api/pets?tamanho=3')).data;
      assert.equal(first.pets.length, 3);
      assert.equal(first.hasMore, true);
      const second = (await anon.get('/api/pets?tamanho=3&pagina=2')).data;
      assert.equal(second.pets.length, 1);
      assert.equal(second.hasMore, false);
    });

    test('faixa de idade inválida no cadastro responde 400', async () => {
      const bad = await admin.post('/api/admin/pets', { name: 'Teste', species: 'cao', size: 'pequeno', ageBand: 'bebê', city: 'Três Marias, MG', status: 'disponivel', description: 'Cadastro de teste da faixa de idade.' });
      assert.equal(bad.status, 400);
    });
  });

  describe('WikiPet (público)', () => {
    test('lista pública mostra os artigos aprovados', async () => {
      assert.equal((await anon.get('/api/wiki/articles')).data.total, 3);
    });

    test('categoria e texto filtram; categoria fora da lista responde 400', async () => {
      const saude = (await anon.get('/api/wiki/articles?categoria=saude')).data.articles;
      assert.deepEqual(saude.map((item) => item.title), ['Vacinas essenciais']);
      assert.equal((await anon.get('/api/wiki/articles?categoria=xyz')).status, 400);
      assert.equal((await anon.get('/api/wiki/articles?texto=filhotes')).data.total, 1);
      assert.equal((await anon.get('/api/wiki/articles?texto=carla')).data.total, 1, 'o texto também procura no autor');
    });
  });

  describe('painel do moderador', () => {
    test('listas do painel exigem sessão de moderador', async () => {
      assert.equal((await anon.get('/api/admin/pets')).status, 401);
    });

    test('a lista do painel vem paginada e inclui os ocultos', async () => {
      const body = (await admin.get('/api/admin/pets')).data;
      assert.equal(body.total, 5);
      assert.equal(body.items.length, 5);
      assert.equal(body.pagina, 1);
      assert.equal(body.tamanho, 12);
      assert.equal(body.hasMore, false);
      assert.ok(body.items.some((pet) => pet.name === 'Oculta'));
    });

    test('status filtra pela situação; situação fora da lista responde 400', async () => {
      assert.deepEqual(names((await admin.get('/api/admin/pets?status=oculto')).data.items), ['Oculta']);
      assert.equal((await admin.get('/api/admin/pets?status=inventado')).status, 400);
      assert.equal((await admin.get('/api/admin/reports?status=novo')).status, 400, 'achados não têm situação no painel');
    });

    test('texto procura nas colunas de busca, sem diferenciar maiúsculas', async () => {
      assert.deepEqual(names((await admin.get('/api/admin/pets?texto=abaet')).data.items), ['Nina']);
      assert.deepEqual(names((await admin.get('/api/admin/pets?texto=MIA')).data.items), ['Mia']);
      assert.equal((await admin.get('/api/admin/reports?texto=bolinha')).data.total, 1);
      assert.equal((await admin.get('/api/admin/wiki?texto=vacinas')).data.total, 1);
      assert.equal((await admin.get('/api/admin/wiki?status=aprovado')).data.total, 3);
    });

    test('paginação no painel: última página traz o restante', async () => {
      const body = (await admin.get('/api/admin/pets?tamanho=2&pagina=3')).data;
      assert.equal(body.items.length, 1);
      assert.equal(body.total, 5);
      assert.equal(body.hasMore, false);
      assert.equal((await admin.get('/api/admin/reports?tamanho=2')).data.hasMore, true);
    });

    test('situação dos achados no painel: em aberto, reencontrados e ocultos', async () => {
      const [bolinha] = (await admin.get('/api/admin/reports?texto=bolinha')).data.items;
      const [thor] = (await admin.get('/api/admin/reports?texto=thor')).data.items;
      assert.equal((await admin.patch(`/api/admin/reports/${bolinha.id}`, { resolved: true })).status, 200);
      assert.equal((await admin.patch(`/api/admin/reports/${thor.id}`, { hidden: true })).status, 200);
      assert.deepEqual(names((await admin.get('/api/admin/reports?situacao=reencontrados')).data.items), ['Bolinha']);
      assert.deepEqual(names((await admin.get('/api/admin/reports?situacao=ocultas')).data.items), ['Thor']);
      assert.deepEqual(names((await admin.get('/api/admin/reports?situacao=abertas')).data.items), ['Mimi', 'Pardal', 'Sem nome']);
      assert.equal((await admin.get('/api/admin/reports?situacao=xyz')).status, 400);
    });

    test('listas vazias e situações válidas funcionam com total zero', async () => {
      const adoptions = (await admin.get('/api/admin/adoptions?status=novo')).data;
      assert.deepEqual(adoptions.items, []);
      assert.equal(adoptions.total, 0);
      assert.equal((await admin.get('/api/admin/adoptions?status=xyz')).status, 400);
      assert.equal((await admin.get('/api/admin/newsletter?texto=ninguem')).data.total, 0);
    });

    test('nome herdado do objeto (constructor, __proto__) responde 404, não 500', async () => {
      assert.equal((await admin.get('/api/admin/constructor')).status, 404);
      assert.equal((await admin.get('/api/admin/__proto__')).status, 404);
      assert.equal((await admin.patch('/api/admin/constructor/abc', { status: 'novo' })).status, 404);
      assert.equal((await admin.delete('/api/admin/constructor/abc')).status, 404);
    });
  });
});
