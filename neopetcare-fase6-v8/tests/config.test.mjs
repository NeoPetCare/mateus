// Testes das checagens de configuração (config.js). Não sobem servidor nem banco: a função recebe o ambiente.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { configWarnings } from '../config.js';

const complete = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/neopetcare',
  PUBLIC_URL: 'http://localhost:3000'
};
const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://user:pass@db:5432/neopetcare',
  PUBLIC_URL: 'https://neopetcare.example.org',
  TRUST_PROXY: 'true'
};
const mentions = (warnings, text) => warnings.some((warning) => warning.includes(text));

describe('configWarnings (checagens ao subir o servidor)', () => {
  test('desenvolvimento completo não gera aviso nenhum', () => {
    assert.deepEqual(configWarnings(complete), []);
  });

  test('produção bem configurada não gera aviso nenhum', () => {
    assert.deepEqual(configWarnings(production), []);
  });

  test('avisa quando DATABASE_URL falta, porque o driver cairia no padrão localhost', () => {
    assert.ok(mentions(configWarnings({ ...complete, DATABASE_URL: '' }), 'DATABASE_URL'));
  });

  test('em produção, avisa quando PUBLIC_URL não é https (os links de confirmação ficariam errados)', () => {
    assert.ok(mentions(configWarnings({ ...production, PUBLIC_URL: 'http://localhost:3000' }), 'PUBLIC_URL'));
    assert.ok(mentions(configWarnings({ ...production, PUBLIC_URL: '' }), 'PUBLIC_URL'));
  });

  test('em produção sem TRUST_PROXY=true, avisa que todos os visitantes podem virar um só', () => {
    const warnings = configWarnings({ ...production, TRUST_PROXY: undefined });
    assert.ok(mentions(warnings, 'TRUST_PROXY'));
  });

  test('em produção, avisa que RATE_LIMIT_SCALE e UNCONFIRMED_PURGE_MS são ignorados', () => {
    const warnings = configWarnings({ ...production, RATE_LIMIT_SCALE: '1000', UNCONFIRMED_PURGE_MS: '1' });
    assert.ok(mentions(warnings, 'RATE_LIMIT_SCALE'));
    assert.ok(mentions(warnings, 'UNCONFIRMED_PURGE_MS'));
  });

  test('fora de produção, as variáveis de teste não geram aviso', () => {
    const warnings = configWarnings({ ...complete, RATE_LIMIT_SCALE: '1000', UNCONFIRMED_PURGE_MS: '1' });
    assert.deepEqual(warnings, []);
  });

  test('SMTP_HOST sem NOTIFY_EMAIL e o contrário são avisos diferentes', () => {
    assert.ok(mentions(configWarnings({ ...complete, SMTP_HOST: 'smtp.example.org' }), 'NOTIFY_EMAIL não'));
    assert.ok(mentions(configWarnings({ ...complete, NOTIFY_EMAIL: 'equipe@example.org' }), 'SMTP_HOST não'));
  });

  test('SMTP sem login gera aviso, mas não impede o boot', () => {
    const warnings = configWarnings({ ...complete, SMTP_HOST: 'smtp.example.org', NOTIFY_EMAIL: 'equipe@example.org' });
    assert.ok(mentions(warnings, 'SMTP_USER ou SMTP_PASS'));
  });

  test('PIX pela metade (só chave ou só nome) gera aviso', () => {
    assert.ok(mentions(configWarnings({ ...complete, PIX_KEY: 'chave@example.org' }), 'PIX_RECEIVER_NAME'));
    assert.ok(mentions(configWarnings({ ...complete, PIX_RECEIVER_NAME: 'NeoPetCare' }), 'PIX_KEY'));
  });
});
