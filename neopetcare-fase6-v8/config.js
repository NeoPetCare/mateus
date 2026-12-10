// Checagens de configuração feitas ao subir o servidor.
//
// Esta função é pura: recebe o ambiente e devolve uma lista de avisos em português.
// Lista vazia = nada a avisar. Ela NÃO derruba o servidor: o site continua no ar e o aviso
// fica no log para quem opera. Quem quiser acrescentar uma regra deve escrever o aviso
// de forma que quem lê o log saiba o que corrigir no arquivo .env.

export function configWarnings(env = process.env) {
  const warnings = [];
  const has = (name) => Boolean((env[name] || '').trim());
  const production = env.NODE_ENV === 'production';
  const publicUrl = (env.PUBLIC_URL || '').trim();

  if (!has('DATABASE_URL')) {
    warnings.push('DATABASE_URL não definido: o servidor vai tentar o endereço padrão do driver (localhost:5432).');
  }

  if (production) {
    if (!publicUrl.startsWith('https://')) {
      warnings.push('Em produção, PUBLIC_URL deve ser o endereço https do site: os links de confirmação e de troca de senha apontam para ele.');
    }
    if (env.TRUST_PROXY !== 'true') {
      warnings.push('Em produção sem TRUST_PROXY=true: se houver proxy na frente (Render, Railway, Nginx), todos os visitantes contam como um só nos limites de requisição.');
    }
    if (has('RATE_LIMIT_SCALE')) {
      warnings.push('RATE_LIMIT_SCALE é só para os testes automáticos e está sendo ignorado em produção.');
    }
    if (has('UNCONFIRMED_PURGE_MS')) {
      warnings.push('UNCONFIRMED_PURGE_MS é só para os testes automáticos e está sendo ignorado em produção.');
    }
  }

  if (has('SMTP_HOST') && !has('NOTIFY_EMAIL')) {
    warnings.push('SMTP_HOST está preenchido, mas NOTIFY_EMAIL não: os avisos de pedidos continuam desligados.');
  }
  if (!has('SMTP_HOST') && has('NOTIFY_EMAIL')) {
    warnings.push('NOTIFY_EMAIL está preenchido, mas SMTP_HOST não: nenhum e-mail será enviado.');
  }
  if (has('SMTP_HOST') && !(has('SMTP_USER') && has('SMTP_PASS'))) {
    warnings.push('SMTP_HOST sem SMTP_USER ou SMTP_PASS: o envio só funciona se o servidor de e-mail aceitar envio sem login.');
  }

  if (has('PIX_KEY') !== has('PIX_RECEIVER_NAME')) {
    warnings.push('Para abrir as doações por PIX, preencha PIX_KEY e PIX_RECEIVER_NAME juntos. Sem os dois, o site mostra "PIX em breve".');
  }

  return warnings;
}
