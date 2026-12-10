// Página de moderação de adoções: aprovar, recusar (com motivo interno), concluir e reabrir.
// Usa a mesma sessão de administrador do painel. O motivo da recusa é só do moderador: o adotante nunca o vê.
import { api, ApiError, h, icon, $, $$, toast, bindForm, setupDialog, openDialog, formatPhone, whatsappLink, timeAgo, formatDate } from './common.js';

const PAGE_SIZE = 20;
const HOUSING_LABELS = { 'casa-quintal': 'Casa com quintal', 'casa-sem-quintal': 'Casa sem quintal', apartamento: 'Apartamento', sitio: 'Sítio ou chácara' };
const OTHER_PETS_LABELS = { nao: 'Sem outros animais', caes: 'Tem cães', gatos: 'Tem gatos', 'caes-gatos': 'Tem cães e gatos', outros: 'Tem outros animais' };
const FAMILY_LABELS = { sim: 'Família concorda', 'moro-sozinho': 'Mora sozinho(a)', 'ainda-nao': 'Família ainda não concorda' };
const STATUS_LABELS = { novo: 'Novo', 'em-contato': 'Em contato', aprovada: 'Aprovada', concluida: 'Adoção concluída', recusada: 'Recusada' };
// Cor do selo: o novo chama atenção (coral); recusada é neutra; aprovada e concluída seguem o verde padrão.
const TAG_CLASS = { novo: 'tag-lost', recusada: 'tag-muted' };
const UNEXPECTED = 'O servidor respondeu de um jeito inesperado. Tente de novo em instantes.';

const state = { status: 'novo', pagina: 1, hasMore: false, token: 0, user: null };

// ---------------------------------------------------------------------------
// Montagem dos cartões
// ---------------------------------------------------------------------------

// Triagem do pedido. Pedidos antigos, sem as respostas, mostram um aviso em vez de ficarem em branco.
function triageChips(item) {
  if (!item.housing) return h('p', { class: 'row-meta' }, 'Pedido feito antes do formulário completo: sem as respostas de triagem.');
  const chips = [
    [HOUSING_LABELS[item.housing] || item.housing, false],
    [OTHER_PETS_LABELS[item.otherPets] || item.otherPets, false],
    [item.hasChildren ? 'Tem crianças em casa' : 'Sem crianças em casa', false],
    [FAMILY_LABELS[item.familyAgrees] || item.familyAgrees, item.familyAgrees === 'ainda-nao']
  ];
  return h('ul', { class: 'chips triage', 'aria-label': 'Respostas da triagem' },
    chips.map(([text, warn]) => h('li', { class: warn ? 'chip-warn' : '' }, warn ? icon('alert') : null, text)));
}

function contactLine(item) {
  const greeting = `Olá, ${item.name}! Aqui é do NeoPetCare. Recebemos seu interesse em adotar ${item.pet}.`;
  return h('p', { class: 'row-meta' },
    h('strong', {}, formatPhone(item.phone)),
    ` · ${item.city} · `,
    h('a', { href: whatsappLink(item.phone, greeting), target: '_blank', rel: 'noopener' }, 'Abrir conversa no WhatsApp'));
}

function when(createdAt) {
  return h('time', { class: 'when', datetime: createdAt, title: new Date(createdAt).toLocaleString('pt-BR') }, `${timeAgo(createdAt)} · ${formatDate(createdAt)}`);
}

function button(label, kind, onClick) {
  return h('button', { class: `button ${kind}`, type: 'button', onclick: onClick }, label);
}

function card(item) {
  const actions = [];
  if (item.status === 'novo' || item.status === 'em-contato') {
    actions.push(button('Aprovar', 'button-coral', () => mudar(item, 'aprovada', 'Pedido aprovado. Agora é combinar a entrega.')));
    actions.push(button('Recusar', 'button-outline', () => recusar(item)));
  }
  if (item.status === 'aprovada') {
    actions.push(button('Concluir adoção', 'button-coral', () => concluir(item)));
    actions.push(button('Recusar', 'button-outline', () => recusar(item)));
    actions.push(button('Voltar para novo', 'button-outline', () => mudar(item, 'novo', 'Pedido voltou para Novo.')));
  }
  if (item.status === 'recusada') {
    actions.push(button('Reabrir pedido', 'button-outline', () => mudar(item, 'novo', 'Pedido reaberto.')));
  }
  return h('article', { class: `row-card ${item.status === 'novo' ? 'is-new' : ''}`.trim(), 'data-id': item.id },
    h('div', { class: 'row-main' },
      h('div', { class: 'row-title' },
        h('h3', {}, `${item.name} quer adotar ${item.pet}`),
        h('span', { class: `tag ${TAG_CLASS[item.status] || ''}`.trim() }, STATUS_LABELS[item.status] || item.status)),
      contactLine(item),
      triageChips(item),
      h('p', { class: 'row-text' }, item.message),
      item.moderationNote ? h('p', { class: 'row-note' }, h('strong', {}, 'Motivo (só você vê): '), item.moderationNote) : null,
      when(item.createdAt)),
    h('div', { class: 'row-actions' },
      actions.length ? actions : h('p', { class: 'row-meta' }, 'Adoção concluída: o pet já aparece como Adotado.')));
}

function emptyState(status) {
  const text = status === 'novo'
    ? 'Quando alguém pedir para adotar um pet, o pedido aparece aqui.'
    : 'Nenhum pedido nesta situação.';
  return h('div', { class: 'state' },
    h('div', { class: 'state-icon' }, icon('paw')),
    h('h3', {}, 'Nenhum pedido aqui'),
    h('p', {}, text));
}

function errorState(message) {
  return h('div', { class: 'state' },
    h('h3', {}, 'Não conseguimos carregar agora'),
    h('p', {}, message),
    h('div', { class: 'state-actions' }, h('button', { class: 'button button-outline', type: 'button', onclick: () => carregar() }, 'Tentar de novo')));
}

// ---------------------------------------------------------------------------
// Dados
// ---------------------------------------------------------------------------

async function carregar({ append = false } = {}) {
  const token = ++state.token;
  if (!append) {
    state.pagina = 1;
    $('#lista').replaceChildren(h('p', { class: 'row-meta' }, 'Carregando pedidos…'));
  }
  const params = new URLSearchParams({ pagina: String(state.pagina), tamanho: String(PAGE_SIZE) });
  if (state.status) params.set('status', state.status);
  let body;
  try {
    body = await api('GET', `/api/admin/adoptions?${params}`);
  } catch (error) {
    if (token !== state.token) return;
    if (append) state.pagina -= 1;
    if (error instanceof ApiError && error.status === 401) return showLogin('Sua sessão terminou. Entre de novo para continuar.');
    const message = error instanceof ApiError ? error.message : 'Algo deu errado. Tente de novo.';
    if (append) toast(message, 'error');
    else $('#lista').replaceChildren(errorState(message));
    return;
  }
  if (token !== state.token) return;
  if (!Array.isArray(body?.items)) {
    if (append) state.pagina -= 1;
    if (append) toast(UNEXPECTED, 'error');
    else $('#lista').replaceChildren(errorState(UNEXPECTED));
    return;
  }
  const lista = $('#lista');
  if (append) {
    lista.append(...body.items.map(card));
  } else if (!body.items.length) {
    lista.replaceChildren(emptyState(state.status));
  } else {
    lista.replaceChildren(...body.items.map(card));
  }
  state.hasMore = Boolean(body.hasMore);
  $('#mais').hidden = !state.hasMore;
  const situacao = $('#filtro-situacao').selectedOptions[0]?.textContent || '';
  $('#resumo').textContent = `${body.total} ${body.total === 1 ? 'pedido' : 'pedidos'} · ${situacao}`;
}

async function mudar(item, status, mensagem, note) {
  // O motivo só é enviado quando a decisão tem um (recusa). Outras mudanças limpam o motivo anterior.
  const body = { status };
  if (note !== undefined) body.note = note;
  const feito = await run(() => api('PATCH', `/api/admin/adoptions/${item.id}`, body), mensagem);
  if (feito) await carregar();
}

function recusar(item) {
  return perguntar({
    title: `Recusar o interesse de ${item.name}?`,
    text: 'O adotante vê “Não foi desta vez” em Meus pedidos. O motivo abaixo fica só com você.',
    okLabel: 'Recusar pedido',
    nota: item.moderationNote || ''
  }).then((decisao) => {
    if (decisao) return mudar(item, 'recusada', 'Pedido recusado.', decisao.note);
  });
}

function concluir(item) {
  return perguntar({
    title: 'Concluir a adoção?',
    text: `${item.pet} passa a ficar como “Adotado” e entra na contagem de adoções do site.`,
    okLabel: 'Concluir adoção'
  }).then((confirmado) => {
    if (confirmado) return mudar(item, 'concluida', 'Adoção concluída. O pet agora aparece como Adotado.');
  });
}

// Janela de confirmação. Com `nota` (texto inicial), mostra o campo de motivo. Devolve null se cancelar.
function perguntar({ title, text, okLabel, nota = null }) {
  const dialog = $('#dialog-decisao');
  $('#decisao-title').textContent = title;
  $('#decisao-text').textContent = text;
  const campo = $('#decisao-nota-campo');
  const area = $('#decisao-nota');
  campo.hidden = nota === null;
  area.value = nota ?? '';
  const ok = $('#decisao-ok');
  ok.textContent = okLabel;
  return new Promise((resolve) => {
    let accepted = false;
    ok.onclick = () => {
      accepted = true;
      dialog.close();
    };
    dialog.addEventListener('close', () => {
      resolve(accepted ? { note: campo.hidden ? undefined : area.value.trim() } : null);
    }, { once: true });
    openDialog(dialog);
  });
}

// Executa uma ação e mostra o aviso de sucesso ou o erro. Devolve true/false.
async function run(task, okMessage) {
  try {
    await task();
    if (okMessage) toast(okMessage);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) showLogin('Sua sessão terminou. Entre de novo para continuar.');
    else toast(error instanceof ApiError ? error.message : 'Algo deu errado. Tente de novo.', 'error');
    return false;
  }
}

// ---------------------------------------------------------------------------
// Entrada, sessão e eventos
// ---------------------------------------------------------------------------

function showLogin(message = '') {
  state.user = null;
  state.token += 1;
  $('#app').hidden = true;
  $('#login-view').hidden = false;
  const box = $('.form-error', $('#login-form'));
  box.textContent = message;
  box.hidden = !message;
  document.title = 'Entrar | Moderar adoções';
  $('input[name="email"]', $('#login-form')).focus();
}

function enter(user) {
  state.user = user;
  $('#login-view').hidden = true;
  $('#app').hidden = false;
  $('#user-name').textContent = user.name || user.email;
  document.title = 'Moderar adoções | NeoPetCare';
  carregar();
}

function setup() {
  for (const dialog of $$('dialog.dialog')) setupDialog(dialog);
  bindForm($('#login-form'), {
    endpoint: '/api/auth/login',
    build: (data) => ({ email: data.get('email'), password: data.get('password') }),
    onSuccess: async ({ user }) => {
      if (user.role !== 'admin') {
        await api('POST', '/api/auth/logout', {}).catch(() => {});
        throw new ApiError(403, 'Esta conta não tem acesso à moderação.');
      }
      $('#login-form').reset();
      enter(user);
    }
  });
  $('#logout').addEventListener('click', async () => {
    await api('POST', '/api/auth/logout', {}).catch(() => {});
    history.replaceState(null, '', location.pathname);
    showLogin();
  });
  $('#filtro-situacao').addEventListener('change', (event) => {
    state.status = event.target.value;
    carregar();
  });
  $('#mais').addEventListener('click', () => {
    state.pagina += 1;
    carregar({ append: true });
  });
}

async function start() {
  setup();
  try {
    const { user } = await api('GET', '/api/me');
    if (user && user.role === 'admin') enter(user);
    else showLogin(user ? 'Esta conta não tem acesso à moderação.' : '');
  } catch (error) {
    showLogin(error.message);
  }
}

start();
