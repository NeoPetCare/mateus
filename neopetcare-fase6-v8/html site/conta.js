// Página Minha conta: entrar, criar conta, confirmar o e-mail, ver os próprios pedidos e excluir a conta.
// Tudo passa pela API; a página não guarda nada no navegador além da sessão que o servidor já cuida.
import { api, ApiError, h, clear, $, toast, bindForm } from './common.js';

const boxes = {
  confirm: $('#confirm-box'),
  auth: $('#auth-box'),
  pending: $('#pending-box'),
  forgot: $('#forgot-box'),
  reset: $('#reset-box'),
  account: $('#account-box')
};

// Token do link "redefinir" fica só na memória da página: sai da barra de endereço logo ao abrir.
let resetToken = null;

function show(name) {
  for (const [key, box] of Object.entries(boxes)) box.hidden = key !== name;
}

const ADOPTION_STATUS = { novo: 'Recebido', 'em-contato': 'Em conversa com a moderação', aprovada: 'Aprovado: aguarde o contato', concluida: 'Adoção concluída', recusada: 'Não foi desta vez' };
const MESSAGE_STATUS = { nova: 'Recebida', respondida: 'Respondida por e-mail', arquivada: 'Encerrada' };
const MESSAGE_SUBJECT = {
  duvida: 'Dúvida', adocao: 'Adoção', doacao: 'Doação por PIX', ocorrencia: 'Achados e perdidos',
  parceria: 'Parceria', privacidade: 'Meus dados e privacidade', outro: 'Outro assunto'
};

const reportStatus = (item) => (item.hidden ? 'Retirado do site pela moderação' : item.resolved ? 'Reencontrado' : 'No ar, aguardando reencontro');
const formatDay = (iso) => new Date(iso).toLocaleDateString('pt-BR');

function requestCard(title, pill, ...details) {
  return h('li', { class: 'request-card' },
    h('strong', {}, title),
    h('span', { class: 'status-pill' }, pill),
    ...details.map((text) => h('p', { class: 'field-hint' }, text)));
}

function fillList(container, items, emptyText, render) {
  clear(container).append(items.length
    ? h('ul', { class: 'request-list' }, items.map(render))
    : h('p', { class: 'field-hint' }, emptyText));
}

function renderRequests(data) {
  fillList($('#requests-adoptions'), data.adoptions, 'Nenhum pedido de adoção nos últimos meses.', (item) =>
    requestCard(`Pet: ${item.pet}`, ADOPTION_STATUS[item.status] || item.status, `Enviado em ${formatDay(item.createdAt)}`, `Sua mensagem: ${item.message}`));
  fillList($('#requests-reports'), data.reports, 'Nenhuma ocorrência publicada por você nos últimos meses.', (item) =>
    requestCard(`${item.status === 'perdido' ? 'Perdido' : 'Encontrado'}: ${item.animal}`, reportStatus(item), `${item.location} · publicado em ${formatDay(item.createdAt)}`));
  fillList($('#requests-messages'), data.messages, 'Nenhuma mensagem enviada pelo contato nos últimos meses.', (item) =>
    requestCard(`Assunto: ${MESSAGE_SUBJECT[item.subject] || 'Contato'}`, MESSAGE_STATUS[item.status] || item.status, `Enviada em ${formatDay(item.createdAt)}`));
  $('#retention-note').textContent = `Mostramos os pedidos dos últimos ${data.retentionMonths} meses. Depois disso eles são apagados, como diz a Política de Privacidade.`;
}

async function showAccount(user) {
  $('#account-title').textContent = `Olá, ${user.name.split(' ')[0]}!`;
  show('account');
  try {
    renderRequests(await api('GET', '/api/account/requests'));
  } catch (error) {
    toast(error instanceof ApiError ? error.message : 'Não consegui carregar seus pedidos agora.', 'error');
  }
}

function showAuth() {
  show('auth');
}

function showPending(email) {
  $('#pending-text').textContent = `Enviamos um link de confirmação para ${email}. Abra o e-mail e clique no link para ativar sua conta.`;
  show('pending');
}

bindForm($('#signup-form'), {
  endpoint: '/api/auth/signup',
  build: (data) => ({
    name: data.get('name'),
    email: data.get('email'),
    password: data.get('password'),
    acceptPrivacy: data.get('acceptPrivacy') === 'on'
  }),
  onSuccess: (_data, form) => {
    const email = form.elements.email.value.trim();
    form.reset();
    showPending(email);
  }
});

bindForm($('#login-form'), {
  endpoint: '/api/auth/login',
  build: (data) => ({ email: data.get('email'), password: data.get('password') }),
  onSuccess: (data, form) => {
    form.reset();
    showAccount(data.user);
  }
});

bindForm($('#resend-form'), {
  endpoint: '/api/auth/resend',
  build: (data) => ({ email: data.get('email') }),
  onSuccess: (_data, form) => {
    form.reset();
    toast('Se houver uma conta aguardando confirmação com este e-mail, enviamos um novo link.');
  }
});

bindForm($('#delete-form'), {
  endpoint: '/api/account/delete',
  build: (data) => ({ password: data.get('password') }),
  onSuccess: () => {
    toast('Sua conta foi excluída.');
    showAuth();
  }
});

$('#logout').addEventListener('click', async () => {
  try {
    await api('POST', '/api/auth/logout', {});
  } catch (error) {
    // Mesmo que a rede falhe, a tela volta para o login.
  }
  toast('Você saiu da sua conta.');
  showAuth();
});

$('#pending-back').addEventListener('click', showAuth);

// Esqueci a senha: a resposta é a mesma com ou sem conta cadastrada, então a tela não diz quem tem conta.
bindForm($('#forgot-form'), {
  endpoint: '/api/auth/forgot',
  build: (data) => ({ email: data.get('email') }),
  onSuccess: (_data, form) => {
    form.reset();
    toast('Se a conta existir e já estiver confirmada, enviamos o link. Confira também a caixa de spam.');
    showAuth();
  }
});

bindForm($('#reset-form'), {
  endpoint: '/api/auth/reset',
  build: (data) => ({ token: resetToken, password: data.get('password') }),
  onSuccess: (_data, form) => {
    form.reset();
    resetToken = null;
    toast('Senha trocada. Entre com a nova senha.');
    showAuth();
  }
});

$('#forgot-open').addEventListener('click', () => show('forgot'));
$('#forgot-back').addEventListener('click', showAuth);
$('#reset-back').addEventListener('click', showAuth);

async function start() {
  const params = new URLSearchParams(window.location.search);
  const resetParam = params.get('redefinir');
  if (resetParam) {
    history.replaceState(null, '', 'conta.html');
    resetToken = resetParam;
    show('reset');
    return;
  }
  const token = params.get('confirmar');
  if (token) {
    // Tira o token da barra de endereço logo de cara, para ele não ficar no histórico nem ser copiado.
    history.replaceState(null, '', 'conta.html');
    show('confirm');
    $('#confirm-text').textContent = 'Confirmando seu e-mail…';
    try {
      const data = await api('POST', '/api/auth/confirm', { token });
      toast('E-mail confirmado. Sua conta está ativa.');
      await showAccount(data.user);
    } catch (error) {
      showAuth();
      toast(error instanceof ApiError ? error.message : 'Não foi possível confirmar agora. Tente de novo.', 'error');
    }
    return;
  }
  try {
    const { user } = await api('GET', '/api/me');
    if (user) {
      await showAccount(user);
      return;
    }
  } catch (error) {
    // Sem resposta do servidor, mostramos o login mesmo assim.
  }
  showAuth();
}

start();
