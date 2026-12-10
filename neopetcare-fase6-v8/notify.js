// Avisos por e-mail para a moderação (Fase 2).
//
// Como funciona:
// - Quando chega um pedido de adoção, uma doação ou uma ocorrência, o servidor chama notify().
// - O envio acontece em segundo plano: quem está no site nunca espera o e-mail nem vê erro dele.
// - Se o servidor de e-mail falhar, tentamos mais duas vezes (depois de 5 s e de 30 s) e registramos no log.
//   O painel continua sendo a fonte da verdade: o e-mail é só um empurrão para você abrir o painel.
//
// Decisões de segurança:
// - O destinatário vem SÓ do .env (NOTIFY_EMAIL). Nenhum dado digitado por visitantes escolhe para quem o e-mail vai.
// - O e-mail leva só o resumo (nome, cidade, pet) e o link do painel. Telefone e mensagem ficam no painel,
//   porque e-mail viaja por vários servidores e dado pessoal não deve ir além do necessário (LGPD).
// - Há um teto de envios por hora, para que um ataque de formulários não encha a sua caixa de entrada.
import nodemailer from 'nodemailer';

const RETRY_DELAYS_MS = [0, 5_000, 30_000];

function oneLine(text, max = 120) {
  return String(text ?? '').replace(/[\u0000-\u001F\u007F]+/g, ' ').trim().slice(0, max);
}

function isLocalHost(host) {
  return ['localhost', '127.0.0.1', '::1'].includes(host);
}

export function createNotifier({ env = process.env, log = console } = {}) {
  // NOTIFY_RETRY_DELAYS_MS existe só para os testes automáticos não esperarem 30 s. Em produção, deixe sem definir.
  const retryDelays = env.NOTIFY_RETRY_DELAYS_MS ? env.NOTIFY_RETRY_DELAYS_MS.split(',').map(Number) : RETRY_DELAYS_MS;
  const host = (env.SMTP_HOST || '').trim();
  const recipient = (env.NOTIFY_EMAIL || '').trim();
  const user = (env.SMTP_USER || '').trim();
  const pass = env.SMTP_PASS || '';
  const port = Number(env.SMTP_PORT || (env.SMTP_SECURE === 'false' ? 587 : 465));
  const secure = env.SMTP_SECURE ? env.SMTP_SECURE === 'true' : port === 465;
  const from = (env.SMTP_FROM || '').trim() || (user ? `NeoPetCare <${user}>` : 'NeoPetCare <avisos@localhost>');
  const publicUrl = (env.PUBLIC_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/+$/, '');
  const maxPerHour = Number(env.NOTIFY_MAX_PER_HOUR || 30);
  const enabled = Boolean(host && recipient && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient));

  let transport = null;
  function getTransport() {
    transport ??= nodemailer.createTransport({
      host,
      port,
      secure,
      auth: user ? { user, pass } : undefined,
      // Com senha, só aceitamos falar com um servidor remoto se a conexão for criptografada.
      requireTLS: Boolean(user) && !secure && !isLocalHost(host),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000
    });
    return transport;
  }

  const sentAt = [];
  function underHourlyCap() {
    const cutoff = Date.now() - 3_600_000;
    while (sentAt.length && sentAt[0] < cutoff) sentAt.shift();
    return sentAt.length < maxPerHour;
  }

  function buildMessage({ subject, lines = [], section }) {
    const link = section ? `${publicUrl}/admin#${section}` : `${publicUrl}/admin`;
    const text = [...lines.map((line) => oneLine(line, 300)), '', `Abra o painel: ${link}`, '', '—', 'Aviso automático do NeoPetCare. Para parar de receber, apague NOTIFY_EMAIL do arquivo .env.'].join('\n');
    return { from, to: recipient, subject: `[NeoPetCare] ${oneLine(subject, 150)}`, text };
  }

  async function deliver(message) {
    await getTransport().sendMail(message);
    sentAt.push(Date.now());
  }

  // Dispara e esquece: nunca lança erro e nunca atrasa a resposta ao visitante.
  function notify(event) {
    if (!enabled) return;
    if (!underHourlyCap()) {
      log.warn?.(`[avisos] limite de ${maxPerHour} e-mails por hora atingido; este aviso não foi enviado (o pedido está no painel).`);
      return;
    }
    const message = buildMessage(event);
    (async () => {
      for (let attempt = 0; attempt < retryDelays.length; attempt += 1) {
        if (retryDelays[attempt]) await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]).unref?.());
        try {
          await deliver(message);
          return;
        } catch (error) {
          if (attempt === retryDelays.length - 1) log.error?.(`[avisos] não foi possível enviar o e-mail (${friendlyReason(error)}).`);
        }
      }
    })();
  }

  // Usado pelo botão "Enviar e-mail de teste" do painel: espera o envio de verdade e devolve o motivo se falhar.
  async function sendTest() {
    if (!enabled) throw new Error('Os avisos por e-mail estão desligados: faltam SMTP_HOST e NOTIFY_EMAIL no arquivo .env.');
    try {
      await deliver(buildMessage({ subject: 'E-mail de teste', lines: ['Se você recebeu esta mensagem, os avisos do NeoPetCare estão funcionando.'] }));
    } catch (error) {
      throw new Error(friendlyReason(error));
    }
  }

  // E-mails para o PRÓPRIO visitante (confirmar a conta). Diferente dos avisos acima, o destinatário aqui é
  // o endereço que a pessoa digitou e que já passou pela validação. Por isso há um teto separado e o erro
  // volta para quem fez a ação, que precisa saber que o e-mail não saiu.
  // Um teto para cada tipo de e-mail ('confirmar', 'redefinir' e 'newsletter'): cadastros em massa não esgotam a troca de senha.
  const accountCap = Number(env.NOTIFY_ACCOUNT_MAX_PER_HOUR || 60);
  const sentAccountAt = { confirmar: [], redefinir: [], newsletter: [] };
  const accountsEnabled = Boolean(host);

  async function sendToAccount({ to, subject, lines, link, kind = 'confirmar' }) {
    if (!accountsEnabled) throw new Error('O envio de e-mail não está configurado (faltam SMTP_HOST e SMTP_USER no .env).');
    const sent = sentAccountAt[kind];
    if (!sent) throw new Error(`Tipo de e-mail desconhecido: ${kind}`);
    const cutoff = Date.now() - 3_600_000;
    while (sent.length && sent[0] < cutoff) sent.shift();
    if (sent.length >= accountCap) throw new Error('Muitos e-mails foram enviados na última hora. Tente de novo mais tarde.');
    const text = [...lines, '', link, '', '—', 'NeoPetCare, Três Marias, MG. Se você não pediu este e-mail, pode ignorá-lo.'].join('\n');
    try {
      await getTransport().sendMail({ from, to, subject: `[NeoPetCare] ${oneLine(subject, 150)}`, text });
    } catch (error) {
      throw new Error(friendlyReason(error));
    }
    sent.push(Date.now());
  }

  return {
    enabled,
    accountsEnabled,
    notify,
    sendTest,
    sendToAccount,
    status: () => ({ enabled, accountsEnabled }),
    close: () => transport?.close?.()
  };
}

// Traduz o erro técnico do SMTP para algo que dá para agir sem ser especialista.
export function friendlyReason(error) {
  const code = error?.code || '';
  if (code === 'EAUTH') return 'o servidor de e-mail recusou o usuário ou a senha (SMTP_USER e SMTP_PASS)';
  if (['ECONNECTION', 'ESOCKET', 'ETIMEDOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EDNS'].includes(code)) return 'não consegui conectar ao servidor de e-mail (confira SMTP_HOST e SMTP_PORT)';
  if (code === 'ETLS' || /tls|ssl/i.test(String(error?.message))) return 'a conexão segura com o servidor de e-mail falhou (confira SMTP_PORT e SMTP_SECURE)';
  if (code === 'EENVELOPE') return 'o endereço de destino ou de origem foi recusado (confira NOTIFY_EMAIL e SMTP_FROM)';
  return 'o servidor de e-mail recusou o envio';
}
