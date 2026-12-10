import test from 'node:test';
import assert from 'node:assert/strict';
import { crc16, buildPixPayload, normalizePhone, validDonationAmount, validEmail } from '../server.js';

test('crc16 bate com o vetor de teste padrão CRC-16/CCITT-FALSE', () => {
  assert.equal(crc16('123456789'), '29B1');
});

test('o código PIX tem a estrutura do BR Code e CRC válido', () => {
  const payload = buildPixPayload({ key: 'pix@neopetcare.test', receiverName: 'Neo Pet Cáre', city: 'Três Marias', amountCents: 5000 });
  assert.match(payload, /^000201010211/);
  assert.ok(payload.includes('0014br.gov.bcb.pix0119pix@neopetcare.test'), 'chave dentro do campo 26');
  assert.ok(payload.includes('540550.00'), 'valor em reais com duas casas');
  assert.ok(payload.includes('5802BR'));
  assert.ok(payload.includes('5912NEO PET CARE'), 'nome sem acento e em maiúsculas');
  assert.ok(payload.includes('6011TRES MARIAS'), 'cidade sem acento e em maiúsculas');
  assert.ok(payload.includes('62070503***'));
  const body = payload.slice(0, -4);
  assert.ok(body.endsWith('6304'));
  assert.equal(payload.slice(-4), crc16(body));
});

test('o código PIX sem valor omite o campo 54', () => {
  const payload = buildPixPayload({ key: 'a@b.co', receiverName: 'X', city: 'Y', amountCents: 0 });
  assert.ok(!payload.includes('5404'));
});

test('normalizePhone aceita formatos comuns e devolve só dígitos com 55', () => {
  assert.equal(normalizePhone('(38) 99999-0000'), '5538999990000');
  assert.equal(normalizePhone('38 3699-0000'), '553836990000');
  assert.equal(normalizePhone('+55 38 99999-0000'), '5538999990000');
  assert.equal(normalizePhone('5538999990000'), '5538999990000');
  assert.equal(normalizePhone('55 99999-0000'), '5555999990000', 'DDD 55 não é confundido com o código do país');
  assert.equal(normalizePhone('99999'), null);
  assert.equal(normalizePhone('abc'), null);
  assert.equal(normalizePhone(''), null);
});

test('validDonationAmount aceita de R$ 5,00 a R$ 5.000,00 em centavos inteiros', () => {
  assert.equal(validDonationAmount(500), true);
  assert.equal(validDonationAmount(500000), true);
  assert.equal(validDonationAmount(499), false);
  assert.equal(validDonationAmount(500001), false);
  assert.equal(validDonationAmount(1000.5), false);
  assert.equal(validDonationAmount('abc'), false);
});

test('validEmail', () => {
  assert.equal(validEmail('a@b.co'), true);
  assert.equal(validEmail('a b@c.co'), false);
  assert.equal(validEmail('semarroba'), false);
});
