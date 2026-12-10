// Cria (ou atualiza) uma conta de administrador para o painel em /admin.
//
// Uso interativo:   npm run create-admin
// Sem perguntas:    defina ADMIN_NAME, ADMIN_EMAIL e ADMIN_PASSWORD no ambiente e rode o mesmo comando.
//
// Se o e-mail já existir, a conta vira admin e a senha é trocada. Serve também para recuperar o acesso.
import readline from 'node:readline';
import { pool, ensureSchema, createPasswordHash, validEmail } from '../server.js';

function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    // Enquanto muted for true, o que a pessoa digita não aparece na tela.
    rl._writeToOutput = (text) => {
      if (!muted) process.stdout.write(text);
    };
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
    muted = hidden;
  });
}

async function readCredentials() {
  const fromEnv = {
    name: (process.env.ADMIN_NAME || '').trim(),
    email: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    password: process.env.ADMIN_PASSWORD || ''
  };
  if (fromEnv.name && fromEnv.email && fromEnv.password) return fromEnv;

  const name = (await ask('Nome: ')).trim();
  const email = (await ask('E-mail: ')).trim().toLowerCase();
  const password = await ask('Senha (mínimo 10 caracteres): ', { hidden: true });
  const confirmation = await ask('Repita a senha: ', { hidden: true });
  if (password !== confirmation) throw new Error('As senhas não são iguais.');
  return { name, email, password };
}

try {
  const { name, email, password } = await readCredentials();
  if (name.length < 2 || name.length > 100) throw new Error('Informe um nome com 2 a 100 caracteres.');
  if (!validEmail(email)) throw new Error('Informe um e-mail válido.');
  if (password.length < 10 || password.length > 128) throw new Error('A senha precisa ter de 10 a 128 caracteres.');

  await ensureSchema();
  const { randomBytes } = await import('node:crypto');
  const { rows } = await pool.query(
    // Quem roda este comando é o dono do servidor: a conta já nasce confirmada, mesmo se havia um cadastro pendente com este e-mail.
    `INSERT INTO users (id, name, email, password_hash, role) VALUES ($1, $2, $3, $4, 'admin')
     ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash, role = 'admin', pending_confirmation = FALSE
     RETURNING id`,
    [randomBytes(16).toString('hex'), name, email, await createPasswordHash(password)]
  );
  // Trocou a senha? Quem estava logado com a antiga é desconectado.
  await pool.query('DELETE FROM sessions WHERE user_id = $1', [rows[0].id]);
  console.log(`Pronto. ${email} já pode entrar em /admin.`);
} catch (error) {
  console.error(`Não foi possível criar o administrador: ${error.message}`);
  if (/ECONNREFUSED|password authentication|does not exist|autentica/i.test(error.message)) {
    console.error('Confira se o PostgreSQL está rodando e se DATABASE_URL, no arquivo .env, está correta.');
  }
  process.exitCode = 1;
} finally {
  await pool.end();
}
