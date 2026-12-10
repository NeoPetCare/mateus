// Painel da moderação do NeoPetCare. Só administradores entram; a API confere o papel a cada chamada.
import {
  api, ApiError, h, icon, clear, $, $$, formatBRL, formatPhone, whatsappLink, formatDate, timeAgo,
  PET_LABELS, toast, setupDialog, openDialog, bindForm, resizeImage
} from './common.js';

const state = {
  user: null,
  summary: null,
  section: 'resumo',
  list: null,
  restoreFocus: false,
  loadToken: 0,
  editingPet: null,
  photos: []
};

const MAX_PHOTOS = 4;
// Tamanho de cada página das listas do painel (o servidor aceita até 50).
const ADMIN_PAGE = 20;

// ---------------------------------------------------------------------------
// Seções
// ---------------------------------------------------------------------------

const SECTIONS = [
  { id: 'resumo', label: 'Resumo', icon: 'sparkle' },
  { id: 'pets', label: 'Pets', icon: 'paw', resource: 'pets' },
  { id: 'adocoes', label: 'Adoções', icon: 'heart', resource: 'adoptions', pendingKey: 'adoptions', pendingStatus: 'novo' },
  { id: 'doacoes', label: 'Doações', icon: 'check', resource: 'donations', pendingKey: 'donations', pendingStatus: 'pendente' },
  { id: 'achados', label: 'Achados e perdidos', icon: 'pin', resource: 'reports' },
  { id: 'wikipet', label: 'WikiPet', icon: 'sparkle', resource: 'wiki', pendingKey: 'wiki', pendingStatus: 'em-analise' },
  { id: 'depoimentos', label: 'Depoimentos', icon: 'chat', resource: 'testimonials', pendingKey: 'testimonials', pendingStatus: 'em-analise' },
  { id: 'parceiros', label: 'Parceiros', icon: 'hand', resource: 'partners', pendingKey: 'partners', pendingStatus: 'novo' },
  { id: 'voluntarios', label: 'Voluntários', icon: 'hand', resource: 'volunteers', pendingKey: 'volunteers', pendingStatus: 'novo' },
  { id: 'mensagens', label: 'Mensagens', icon: 'chat', resource: 'contacts', pendingKey: 'contacts', pendingStatus: 'nova' },
  { id: 'newsletter', label: 'Newsletter', icon: 'chat', resource: 'newsletter' }
];
const sectionById = (id) => SECTIONS.find((section) => section.id === id);

const WIKI_CATEGORIES = { saude: 'Saúde', cuidados: 'Cuidados', adocao: 'Adoção', direitos: 'Direitos' };
const PARTNER_TYPES = { ong: 'ONG ou protetor', clinica: 'Clínica veterinária' };
const HOUSING_LABELS = { 'casa-quintal': 'Casa com quintal', 'casa-sem-quintal': 'Casa sem quintal', apartamento: 'Apartamento', sitio: 'Sítio ou chácara' };
const OTHER_PETS_LABELS = { nao: 'Sem outros animais', caes: 'Tem cães', gatos: 'Tem gatos', 'caes-gatos': 'Tem cães e gatos', outros: 'Tem outros animais' };
const FAMILY_LABELS = { sim: 'Família concorda', 'moro-sozinho': 'Mora sozinho(a)', 'ainda-nao': 'Família ainda não concorda' };

// Etiquetas da triagem do pedido de adoção. Pedidos antigos (sem as respostas) mostram um aviso em vez de ficarem em branco.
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

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function showView(name) {
  $('#login-view').hidden = name !== 'login';
  $('#app').hidden = name !== 'app';
}

function showLogin(message = '') {
  state.user = null;
  state.summary = null;
  showView('login');
  const box = $('.form-error', $('#login-form'));
  box.textContent = message;
  box.hidden = !message;
  document.title = 'Entrar | Painel NeoPetCare';
  $('input[name="email"]', $('#login-form')).focus();
}

function handleError(error) {
  if (error instanceof ApiError && error.status === 401) {
    showLogin('Sua sessão terminou. Entre de novo para continuar.');
    return;
  }
  toast(error instanceof ApiError ? error.message : 'Algo deu errado. Tente de novo.', 'error');
}

// Executa uma ação do painel: mostra o aviso de sucesso ou o erro, e devolve true/false.
async function run(task, okMessage) {
  try {
    await task();
    if (okMessage) toast(okMessage);
    return true;
  } catch (error) {
    handleError(error);
    return false;
  }
}

function confirmAction({ title, text, okLabel = 'Confirmar', danger = false }) {
  const dialog = $('#dialog-confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  const ok = $('#confirm-ok');
  ok.textContent = okLabel;
  ok.className = `button ${danger ? 'button-coral' : ''}`.trim();
  return new Promise((resolve) => {
    let accepted = false;
    ok.onclick = () => {
      accepted = true;
      dialog.close();
    };
    dialog.addEventListener('close', () => resolve(accepted), { once: true });
    openDialog(dialog);
  });
}

function contactLinks(phone, greeting) {
  if (!phone) return null;
  return h('span', { class: 'contact' },
    h('strong', {}, formatPhone(phone)),
    h('a', { class: 'mini-link', href: whatsappLink(phone, greeting), target: '_blank', rel: 'noopener noreferrer' }, icon('chat'), 'WhatsApp', h('span', { class: 'sr-only' }, ' (abre em outra aba)')),
    h('a', { class: 'mini-link', href: `tel:+${phone}` }, icon('phone'), 'Ligar'));
}

// Apagar de vez um registro (para atender quem pede a exclusão dos dados). Sempre pede confirmação.
function deleteButton(resource, item, what) {
  return h('button', {
    class: 'button button-outline button-small danger', type: 'button',
    onclick: async () => {
      const ok = await confirmAction({
        title: `Apagar ${what}?`,
        text: 'Os dados saem do painel e do site de vez. Use isso quando a pessoa pedir a exclusão dos dados ou o registro estiver errado. Não dá para desfazer.',
        okLabel: 'Apagar', danger: true
      });
      if (ok && await run(() => api('DELETE', `/api/admin/${resource}/${item.id}`), 'Registro apagado.')) await refresh();
    }
  }, icon('trash'), 'Apagar');
}

function statusTag(text, kind = '') {
  return h('span', { class: `tag ${kind ? `tag-${kind}` : ''}`.trim() }, text);
}

function when(createdAt) {
  return h('time', { class: 'when', datetime: createdAt, title: new Date(createdAt).toLocaleString('pt-BR') }, `${timeAgo(createdAt)} · ${formatDate(createdAt)}`);
}

// Menu de situação: troca o status pela API e recarrega a lista.
function statusSelect(resource, item, options, { label, confirmChange } = {}) {
  const select = h('select', { 'aria-label': label || 'Situação' },
    options.map(([value, text]) => h('option', { value, selected: item.status === value }, text)));
  select.addEventListener('change', async () => {
    const next = select.value;
    if (confirmChange) {
      const check = confirmChange(next);
      if (check && !(await confirmAction(check))) {
        select.value = item.status;
        return;
      }
    }
    const done = await run(() => api('PATCH', `/api/admin/${resource}/${item.id}`, { status: next }), 'Situação atualizada.');
    if (done) await refresh();
    else select.value = item.status;
  });
  return h('label', { class: 'status-select' }, h('span', {}, 'Situação'), select);
}

function emptyState(title, text, actions = []) {
  return h('div', { class: 'state' },
    h('div', { class: 'state-icon' }, icon('paw')),
    h('h3', {}, title),
    text ? h('p', {}, text) : null,
    actions.length ? h('div', { class: 'state-actions' }, actions) : null);
}

// Busca, situação e páginas das listas. O servidor filtra e pagina; aqui só se monta a barra e se guarda a escolha.
function debounce(fn, wait = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

// Parâmetros da lista aberta. Filtro vazio fica fora da URL: o servidor ignora filtro ausente.
function listQuery() {
  const { pagina, status, situacao, texto } = state.list;
  const params = new URLSearchParams({ pagina: String(pagina), tamanho: String(ADMIN_PAGE) });
  if (status) params.set('status', status);
  if (situacao) params.set('situacao', situacao);
  if (texto) params.set('texto', texto);
  return params.toString();
}

function listToolbar(section) {
  const search = h('input', {
    id: 'list-search', type: 'search', maxlength: '100', value: state.list.texto,
    placeholder: 'Nome, cidade, telefone…', autocomplete: 'off', 'aria-label': `Buscar em ${section.label}`
  });
  search.addEventListener('input', debounce(() => {
    state.list.texto = search.value.trim();
    state.list.pagina = 1;
    state.restoreFocus = true;
    loadSection({ keepScroll: true });
  }));
  const children = [h('label', { class: 'list-field list-search' }, h('span', {}, 'Buscar'), search)];
  const choice = LIST_CHOICES[section.resource];
  if (choice) {
    const select = h('select', { id: 'list-choice', 'aria-label': choice.label },
      choice.options.map(([value, text]) => h('option', { value, selected: state.list[choice.param] === value }, text)));
    select.addEventListener('change', () => {
      state.list[choice.param] = select.value;
      state.list.pagina = 1;
      loadSection({ keepScroll: true });
    });
    children.push(h('label', { class: 'list-field' }, h('span', {}, choice.label), select));
  }
  return h('div', { class: 'admin-toolbar' }, children);
}

// Paginador: anterior, próxima e a posição no total. Ao trocar de página, sobe ao topo do painel.
function pager(body) {
  if (!body.total) return null;
  const pages = Math.max(1, Math.ceil(body.total / body.tamanho));
  const go = (pagina) => {
    state.list.pagina = pagina;
    loadSection().then(() => $('#painel')?.scrollIntoView({ block: 'start' }));
  };
  return h('nav', { class: 'pager', 'aria-label': 'Páginas da lista' },
    h('span', { class: 'pager-status' }, `Página ${body.pagina} de ${pages} · ${body.total} ${body.total === 1 ? 'registro' : 'registros'}`),
    h('button', { class: 'button button-outline button-small', type: 'button', disabled: body.pagina <= 1, onclick: () => go(body.pagina - 1) }, 'Anterior'),
    h('button', { class: 'button button-outline button-small', type: 'button', disabled: !body.hasMore, onclick: () => go(body.pagina + 1) }, 'Próxima'));
}

// ---------------------------------------------------------------------------
// Navegação
// ---------------------------------------------------------------------------

function renderNav() {
  const nav = clear($('#app-nav'));
  for (const section of SECTIONS) {
    const pending = section.pendingKey ? state.summary?.pending?.[section.pendingKey] || 0 : 0;
    nav.append(h('a', { href: `#${section.id}`, 'aria-current': section.id === state.section ? 'page' : null },
      icon(section.icon), h('span', {}, section.label),
      pending ? h('span', { class: 'badge' }, String(pending), h('span', { class: 'sr-only' }, pending === 1 ? ' pendente' : ' pendentes')) : null));
  }
}

async function loadSummary() {
  try {
    state.summary = await api('GET', '/api/admin/summary');
  } catch (error) {
    handleError(error);
  }
  renderNav();
}

async function refresh() {
  await Promise.all([loadSummary(), loadSection({ keepScroll: true })]);
}

async function loadSection({ keepScroll = false } = {}) {
  const section = sectionById(state.section) || SECTIONS[0];
  const token = ++state.loadToken;
  const content = $('#panel-content');
  const scroll = window.scrollY;
  document.title = `${section.label} | Painel NeoPetCare`;
  renderNav();

  if (section.id === 'resumo') {
    if (!state.summary) await loadSummary();
    if (token !== state.loadToken) return;
    clear(content).append(renderSummary());
    return;
  }

  // Trocar de seção volta aos filtros padrão. Seções com situação começam na pendente, como antes.
  if (!state.list || state.list.section !== section.id) {
    state.list = { section: section.id, pagina: 1, status: section.pendingStatus || '', situacao: '', texto: '' };
  }
  if (!keepScroll) clear(content).append(h('h1', { class: 'panel-title', tabindex: '-1' }, section.label), h('div', { class: 'skeleton' }));
  let body;
  try {
    body = await api('GET', `/api/admin/${section.resource}?${listQuery()}`);
  } catch (error) {
    if (token !== state.loadToken) return;
    if (error instanceof ApiError && error.status === 401) return handleError(error);
    clear(content).append(
      h('h1', { class: 'panel-title', tabindex: '-1' }, section.label),
      h('div', { class: 'state' }, h('h3', {}, 'Não conseguimos carregar'), h('p', {}, error.message),
        h('button', { class: 'button', type: 'button', onclick: () => loadSection() }, 'Tentar de novo')));
    return;
  }
  if (token !== state.loadToken) return;
  const { items } = body;
  // Apagou o último item da última página: volta uma página, em vez de mostrar uma lista vazia.
  if (!items.length && body.pagina > 1) {
    state.list.pagina = body.pagina - 1;
    return loadSection({ keepScroll });
  }
  // A situação padrão da seção (ex.: "Novo") não é filtro escolhido: sem registros, a seção mostra a sua própria
  // mensagem de "ainda não há nada". Busca ou situação diferente da padrão mostra "Nada combina com o filtro".
  const defaultStatus = section.pendingStatus || '';
  const narrowed = Boolean(state.list.texto || state.list.situacao || (state.list.status && state.list.status !== defaultStatus));
  const view = !items.length && narrowed
    ? [h('div', { class: 'panel-head' }, h('h1', { class: 'panel-title', tabindex: '-1' }, section.label)),
      emptyState('Nada combina com o filtro', 'Troque a situação ou a busca para ver outros registros.')]
    : RENDERERS[section.id](items, section);
  // A barra aparece com registros, com filtro e nas seções com situação, para a pessoa trocar a situação e ver os demais.
  const showControls = items.length > 0 || narrowed || Boolean(section.pendingStatus);
  // Alguns blocos são opcionais (null); append(null) escreveria a palavra "null" na tela.
  const [first, ...rest] = view.filter(Boolean);
  clear(content).append(...[first, showControls ? listToolbar(section) : null, ...rest, showControls ? pager(body) : null].filter(Boolean));
  if (state.restoreFocus) {
    state.restoreFocus = false;
    const input = $('#list-search');
    input?.focus();
    input?.setSelectionRange?.(input.value.length, input.value.length);
  }
  if (keepScroll) window.scrollTo(0, scroll);
}

function route() {
  const id = location.hash.slice(1);
  state.section = sectionById(id) ? id : 'resumo';
  loadSection().then(() => {
    if (document.activeElement === document.body || !$('#app').contains(document.activeElement)) {
      $('.panel-title')?.focus({ preventScroll: true });
    }
  });
}

// ---------------------------------------------------------------------------
// Resumo
// ---------------------------------------------------------------------------

function renderSummary() {
  const summary = state.summary;
  const first = state.user.name.split(' ')[0];
  const nodes = [h('h1', { class: 'panel-title', tabindex: '-1' }, `Olá, ${first}`)];
  if (!summary) {
    nodes.push(h('p', { class: 'lead' }, 'Não foi possível carregar os números agora.'));
    return h('div', {}, nodes);
  }
  const labels = [
    ['adoptions', 'adocoes', 'Interesses de adoção novos'],
    ['donations', 'doacoes', 'Doações para conferir no extrato'],
    ['wiki', 'wikipet', 'Artigos para revisar'],
    ['testimonials', 'depoimentos', 'Depoimentos para revisar'],
    ['partners', 'parceiros', 'Parceiros novos'],
    ['volunteers', 'voluntarios', 'Voluntários novos'],
    ['contacts', 'mensagens', 'Mensagens novas']
  ];
  const total = labels.reduce((sum, [key]) => sum + summary.pending[key], 0);
  nodes.push(h('p', { class: 'lead' }, total ? `Você tem ${total} ${total === 1 ? 'item esperando' : 'itens esperando'} a sua atenção.` : 'Tudo em dia por aqui. Nada está esperando você.'));

  const cards = labels.filter(([key]) => summary.pending[key] > 0).map(([key, id, text]) =>
    h('a', { class: 'todo-card', href: `#${id}` }, h('strong', {}, String(summary.pending[key])), h('span', {}, text), icon('arrow')));
  if (cards.length) nodes.push(h('div', { class: 'todo-grid' }, cards));

  const steps = [];
  if (summary.totals.petsActive === 0) {
    steps.push(h('li', {}, h('div', {}, h('strong', {}, 'Cadastre o primeiro pet'), h('p', {}, 'Com foto e a história verdadeira. É o que faz a home deixar de mostrar a tela de “em breve”.')),
      h('a', { class: 'button button-small', href: '#pets' }, 'Ir para Pets')));
  }
  if (!summary.pixEnabled) {
    steps.push(h('li', {}, h('div', {}, h('strong', {}, 'Abra as doações por PIX'), h('p', {}, 'Defina PIX_KEY e PIX_RECEIVER_NAME no arquivo .env e reinicie o servidor. Até lá, o site mostra “PIX em breve”.'))));
  }
  if (steps.length) nodes.push(h('section', { class: 'panel-box' }, h('h2', {}, 'Primeiros passos'), h('ol', { class: 'next-steps' }, steps)));

  nodes.push(h('section', { class: 'panel-box' }, h('h2', {}, 'Em números'),
    h('dl', { class: 'totals' },
      h('div', {}, h('dt', {}, 'Pets no site'), h('dd', {}, String(summary.totals.petsActive))),
      h('div', {}, h('dt', {}, 'Ocorrências em aberto'), h('dd', {}, String(summary.totals.reportsOpen))),
      h('div', {}, h('dt', {}, 'E-mails na newsletter'), h('dd', {}, String(summary.totals.newsletter))),
      h('div', {}, h('dt', {}, 'PIX'), h('dd', {}, summary.pixEnabled ? 'Ligado' : 'Desligado')),
      h('div', {}, h('dt', {}, 'Avisos por e-mail'), h('dd', {}, summary.emailAlerts ? 'Ligado' : 'Desligado')))));
  nodes.push(emailAlertsBox(summary));
  nodes.push(cleanupBox());
  return h('div', {}, nodes);
}

// Limpeza de registros antigos: conta o que já passou do prazo da Política de Privacidade e só apaga com confirmação.
function cleanupBox() {
  const status = h('p', { class: 'row-meta', role: 'status' }, 'Conferindo…');
  const action = h('div', {});
  const box = h('section', { class: 'panel-box' }, h('h2', {}, 'Limpeza de registros antigos'),
    h('p', {}, 'Apaga só o que já foi encerrado e tem mais de 12 meses, como a Política de Privacidade descreve. Doações confirmadas nunca são apagadas, porque são o registro do dinheiro recebido.'),
    status, action);
  const show = (data) => {
    const details = data.rules.filter((rule) => data.counts[rule.key] > 0).map((rule) => `${data.counts[rule.key]} ${rule.label}`);
    status.textContent = data.total ? `${data.total} ${data.total === 1 ? 'registro pronto' : 'registros prontos'} para apagar: ${details.join(', ')}.` : 'Nada para apagar agora.';
    action.replaceChildren();
    if (!data.total) return;
    action.append(h('button', {
      class: 'button button-outline danger button-small', type: 'button',
      onclick: async () => {
        const ok = await confirmAction({ title: 'Apagar registros antigos?', text: `Serão apagados ${data.total} registros encerrados há mais de ${data.months} meses. Não dá para desfazer.`, okLabel: 'Apagar', danger: true });
        if (!ok) return;
        if (await run(() => api('POST', '/api/admin/cleanup', {}), 'Registros antigos apagados.')) await refresh();
      }
    }, 'Apagar registros antigos'));
  };
  api('GET', '/api/admin/cleanup').then(show).catch((error) => {
    if (error instanceof ApiError && error.status === 401) return handleError(error);
    status.textContent = 'Não foi possível conferir agora. Recarregue a página.';
  });
  return box;
}

// Avisos por e-mail: mostra o estado e deixa testar a configuração sem esperar um pedido de verdade.
function emailAlertsBox(summary) {
  if (!summary.emailAlerts) {
    return h('section', { class: 'panel-box' }, h('h2', {}, 'Avisos por e-mail'),
      h('p', {}, 'Desligados. Quando alguém pedir para adotar, gerar um PIX ou publicar uma ocorrência, você só vê no painel.'),
      h('p', { class: 'row-meta' }, 'Para ligar, preencha SMTP_HOST, SMTP_USER, SMTP_PASS e NOTIFY_EMAIL no arquivo .env e reinicie o servidor. O passo a passo está no README.'));
  }
  const result = h('p', { class: 'row-meta', role: 'status' });
  const button = h('button', {
    class: 'button button-outline button-small', type: 'button',
    onclick: async () => {
      button.disabled = true;
      result.textContent = 'Enviando…';
      try {
        await api('POST', '/api/admin/notify-test', {});
        result.textContent = 'Enviado. Confira a sua caixa de entrada (e o spam, na primeira vez).';
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return handleError(error);
        result.textContent = error instanceof ApiError ? error.message : 'Algo deu errado. Tente de novo.';
      } finally {
        button.disabled = false;
      }
    }
  }, icon('chat'), 'Enviar e-mail de teste');
  return h('section', { class: 'panel-box' }, h('h2', {}, 'Avisos por e-mail'),
    h('p', {}, 'Ligados. Você recebe um e-mail quando chega um pedido de adoção, uma doação ou uma ocorrência. O e-mail traz só o resumo e o link do painel; telefone e mensagem ficam aqui.'),
    h('div', {}, button), result);
}

// ---------------------------------------------------------------------------
// Pets
// ---------------------------------------------------------------------------

const PET_STATUS_OPTIONS = [['disponivel', 'Disponível'], ['reservado', 'Reservado'], ['adotado', 'Adotado'], ['oculto', 'Oculto']];

// Filtro de cada lista: o parâmetro da API (status ou situacao), o rótulo e as opções. Valor vazio = todas.
const LIST_CHOICES = {
  pets: { param: 'status', label: 'Situação', options: [['', 'Todas'], ...PET_STATUS_OPTIONS] },
  adoptions: { param: 'status', label: 'Situação', options: [['', 'Todas'], ['novo', 'Novo'], ['em-contato', 'Em contato'], ['aprovada', 'Aprovada'], ['concluida', 'Adoção concluída'], ['recusada', 'Recusada']] },
  donations: { param: 'status', label: 'Situação', options: [['', 'Todas'], ['pendente', 'Pendente'], ['confirmada', 'Confirmada'], ['cancelada', 'Cancelada']] },
  wiki: { param: 'status', label: 'Situação', options: [['', 'Todos'], ['em-analise', 'Em análise'], ['aprovado', 'Publicado']] },
  testimonials: { param: 'status', label: 'Situação', options: [['', 'Todos'], ['em-analise', 'Em análise'], ['aprovado', 'Publicado']] },
  partners: { param: 'status', label: 'Situação', options: [['', 'Todos'], ['novo', 'Novo'], ['em-contato', 'Em contato'], ['ativo', 'Parceiro ativo'], ['descartado', 'Descartado']] },
  volunteers: { param: 'status', label: 'Situação', options: [['', 'Todos'], ['novo', 'Novo'], ['em-contato', 'Em contato'], ['ativo', 'Voluntário ativo'], ['descartado', 'Descartado']] },
  contacts: { param: 'status', label: 'Situação', options: [['', 'Todas'], ['nova', 'Nova'], ['respondida', 'Respondida'], ['arquivada', 'Arquivada']] },
  reports: { param: 'situacao', label: 'Situação', options: [['', 'Todas'], ['abertas', 'Em aberto'], ['reencontrados', 'Reencontrados'], ['ocultas', 'Ocultas']] },
  newsletter: { param: 'situacao', label: 'Situação', options: [['', 'Todos'], ['confirmados', 'Confirmados'], ['aguardando', 'Aguardando confirmação']] }
};

function petsView(items) {
  const header = h('div', { class: 'panel-head' },
    h('h1', { class: 'panel-title', tabindex: '-1' }, 'Pets'),
    h('button', { class: 'button', type: 'button', onclick: (event) => openPetEditor(null, event.currentTarget) }, icon('plus'), 'Novo pet'));
  if (!items.length) {
    return [header, emptyState('Nenhum pet cadastrado', 'Cadastre o primeiro pet com foto e a história verdadeira. Ele aparece na home assim que estiver como “Disponível”.',
      [h('button', { class: 'button', type: 'button', onclick: (event) => openPetEditor(null, event.currentTarget) }, icon('plus'), 'Cadastrar o primeiro pet')])];
  }
  const cards = items.map((pet) =>
    h('article', { class: 'row-card has-photo' },
      h('div', { class: 'row-photo' }, pet.photos[0] ? h('img', { src: pet.photos[0], alt: `Capa de ${pet.name}`, loading: 'lazy', width: '160', height: '120' }) : h('span', { class: 'photo-empty' }, icon('paw'))),
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' }, h('h3', {}, pet.name), statusTag(PET_LABELS.status[pet.status], pet.status === 'disponivel' ? '' : 'reservado')),
        h('p', { class: 'row-meta' }, [PET_LABELS.species(pet), pet.ageLabel, PET_LABELS.size[pet.size], pet.city].filter(Boolean).join(' · ')),
        h('p', { class: 'row-text clamp' }, pet.description),
        h('p', { class: 'row-meta' }, pet.photos.length === 1 ? '1 foto' : `${pet.photos.length} fotos`, pet.photos.length === 0 ? ' · sem foto aparece um ícone no site' : '')),
      h('div', { class: 'row-actions' },
        statusSelect('pets', pet, PET_STATUS_OPTIONS, { label: `Situação de ${pet.name}` }),
        h('button', { class: 'button button-outline button-small', type: 'button', onclick: (event) => openPetEditor(pet, event.currentTarget) }, icon('edit'), 'Editar'),
        h('button', { class: 'button button-outline button-small danger', type: 'button', onclick: () => deletePet(pet) }, icon('trash'), 'Excluir'))));
  return [header, h('div', { class: 'row-list' }, cards)];
}

async function deletePet(pet) {
  const ok = await confirmAction({
    title: `Excluir ${pet.name}?`,
    text: 'O pet e as fotos dele são apagados de vez. Os pedidos de adoção continuam na lista. Se só quer tirar do site, use a situação “Oculto”.',
    okLabel: 'Excluir', danger: true
  });
  if (!ok) return;
  if (await run(() => api('DELETE', `/api/admin/pets/${pet.id}`), 'Pet excluído.')) await refresh();
}

function renderPhotoList() {
  const list = clear($('#pet-photo-list'));
  state.photos.forEach((photo, index) => {
    const move = (delta) => {
      const target = index + delta;
      [state.photos[index], state.photos[target]] = [state.photos[target], state.photos[index]];
      renderPhotoList();
    };
    list.append(h('li', {},
      h('img', { src: photo.url || photo.dataUri, alt: `Foto ${index + 1}${index === 0 ? ', a capa' : ''}`, width: '96', height: '96' }),
      h('span', { class: 'photo-name' }, index === 0 ? 'Capa' : `Foto ${index + 1}`),
      h('span', { class: 'photo-tools' },
        h('button', { type: 'button', class: 'icon-button', disabled: index === 0, 'aria-label': `Mover a foto ${index + 1} para antes`, onclick: () => move(-1) }, icon('up')),
        h('button', { type: 'button', class: 'icon-button', disabled: index === state.photos.length - 1, 'aria-label': `Mover a foto ${index + 1} para depois`, onclick: () => move(1) }, icon('down')),
        h('button', { type: 'button', class: 'icon-button danger', 'aria-label': `Remover a foto ${index + 1}`, onclick: () => { state.photos.splice(index, 1); renderPhotoList(); } }, icon('trash')))));
  });
  const full = state.photos.length >= MAX_PHOTOS;
  $('#pet-photo-add').hidden = full;
  $('#pet-photo-hint').textContent = full ? `Limite de ${MAX_PHOTOS} fotos atingido.` : `${state.photos.length} de ${MAX_PHOTOS} fotos. Elas são reduzidas automaticamente antes de enviar.`;
}

function openPetEditor(pet, opener) {
  const form = $('#pet-form');
  form.reset();
  state.editingPet = pet;
  state.photos = pet ? pet.photos.map((url) => ({ url })) : [];
  $('#pet-dialog-title').textContent = pet ? `Editar ${pet.name}` : 'Novo pet';
  $('.form-error', form).hidden = true;
  if (pet) {
    for (const key of ['name', 'species', 'sex', 'ageLabel', 'size', 'ageBand', 'description', 'city', 'status']) {
      form.elements[key].value = pet[key] ?? '';
    }
  } else {
    form.elements.city.value = 'Três Marias, MG';
  }
  renderPhotoList();
  openDialog($('#dialog-pet'), opener);
}

function setupPetEditor() {
  const form = $('#pet-form');
  const input = $('#pet-photo-input');
  input.addEventListener('change', async () => {
    const files = [...input.files].slice(0, MAX_PHOTOS - state.photos.length);
    const hint = $('#pet-photo-hint');
    hint.textContent = 'Preparando as fotos…';
    for (const file of files) {
      try {
        state.photos.push({ dataUri: await resizeImage(file, { maxSide: 1400, maxBytes: 800_000 }) });
      } catch (error) {
        toast(error.message, 'error');
      }
    }
    input.value = '';
    renderPhotoList();
  });

  bindForm(form, {
    method: () => (state.editingPet ? 'PUT' : 'POST'),
    endpoint: () => (state.editingPet ? `/api/admin/pets/${state.editingPet.id}` : '/api/admin/pets'),
    build: (data) => ({
      name: data.get('name'), species: data.get('species'), sex: data.get('sex'), ageLabel: data.get('ageLabel'),
      size: data.get('size'), ageBand: data.get('ageBand'), description: data.get('description'), city: data.get('city'), status: data.get('status'),
      photos: state.photos.map((photo) => photo.url || photo.dataUri)
    }),
    onSuccess: async () => {
      const wasNew = !state.editingPet;
      $('#dialog-pet').close();
      toast(wasNew ? 'Pet cadastrado. Ele já aparece na home.' : 'Pet atualizado.');
      await refresh();
    }
  });
}

// ---------------------------------------------------------------------------
// Listas com situação (adoções, doações, parceiros, voluntários)
// ---------------------------------------------------------------------------

function listPage(section, title, items, renderItem, { empty, intro } = {}) {
  const head = h('div', { class: 'panel-head' }, h('h1', { class: 'panel-title', tabindex: '-1' }, title));
  if (!items.length) return [head, emptyState(empty.title, empty.text)];
  return [head, intro || null, h('div', { class: 'row-list' }, items.map(renderItem))];
}

function adoptionsView(items, section) {
  // A moderação completa (aprovar, recusar com motivo, concluir) fica na página /moderacao; aqui a situação também pode ser trocada.
  const options = [['novo', 'Novo'], ['em-contato', 'Em contato'], ['aprovada', 'Aprovada'], ['concluida', 'Adoção concluída'], ['recusada', 'Recusada']];
  return listPage(section, 'Interesses de adoção', items, (item) =>
    h('article', { class: `row-card ${item.status === 'novo' ? 'is-new' : ''}` },
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' }, h('h3', {}, `${item.name} quer adotar ${item.pet}`), statusTag(options.find(([value]) => value === item.status)?.[1] || item.status, item.status === 'novo' ? 'lost' : '')),
        h('p', { class: 'row-meta' }, contactLinks(item.phone, `Olá, ${item.name}! Aqui é do NeoPetCare. Recebemos seu interesse em adotar ${item.pet}.`), ` · ${item.city}`),
        triageChips(item),
        h('p', { class: 'row-text' }, item.message),
        when(item.createdAt)),
      h('div', { class: 'row-actions' },
        statusSelect('adoptions', item, options, {
          label: `Situação do interesse de ${item.name}`,
          confirmChange: (next) => (next === 'concluida' ? { title: 'Concluir a adoção?', text: `${item.pet} passa a ficar como “Adotado” e entra na contagem de adoções do site.`, okLabel: 'Concluir adoção' } : null)
        }),
        deleteButton('adoptions', item, `o interesse de ${item.name}`))),
  { empty: { title: 'Nenhum interesse de adoção ainda', text: 'Quando alguém pedir para adotar um pet, o pedido aparece aqui com telefone e mensagem.' } });
}

function donationsView(items, section) {
  const options = [['pendente', 'Pendente'], ['confirmada', 'Confirmada'], ['cancelada', 'Cancelada']];
  const confirmed = items.filter((item) => item.status === 'confirmada');
  const total = confirmed.reduce((sum, item) => sum + item.amountCents, 0);
  const intro = h('div', { class: 'panel-box slim' },
    h('p', {}, h('strong', {}, formatBRL(total)), ` em ${confirmed.length} ${confirmed.length === 1 ? 'doação confirmada' : 'doações confirmadas'}. Só estas contam nos números públicos.`),
    h('p', { class: 'row-meta' }, 'Confirme uma doação só depois de ver o valor no extrato do banco.'),
    state.summary && !state.summary.pixEnabled ? h('p', { class: 'notice-inline' }, 'O PIX está desligado no site (faltam PIX_KEY e PIX_RECEIVER_NAME no .env).') : null);
  return listPage(section, 'Doações por PIX', items, (item) =>
    h('article', { class: `row-card ${item.status === 'pendente' ? 'is-new' : ''}` },
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' }, h('h3', {}, `${formatBRL(item.amountCents)} de ${item.name}`), statusTag(options.find(([value]) => value === item.status)[1], item.status === 'pendente' ? 'lost' : item.status === 'cancelada' ? 'reservado' : '')),
        h('p', { class: 'row-meta' }, h('a', { class: 'mini-link', href: `mailto:${encodeURIComponent(item.email)}` }, item.email)),
        h('p', { class: 'row-meta' }, 'Gerada ', when(item.createdAt), item.confirmedAt ? ` · confirmada em ${formatDate(item.confirmedAt)}` : '')),
      h('div', { class: 'row-actions' },
        item.status === 'pendente'
          ? h('button', {
            class: 'button button-small', type: 'button',
            onclick: async () => {
              const ok = await confirmAction({ title: 'Confirmar o recebimento?', text: `Confirme só se o valor de ${formatBRL(item.amountCents)} já apareceu no extrato do banco. Depois disso ele entra nos números públicos do site.`, okLabel: 'Sim, recebi' });
              if (ok && await run(() => api('PATCH', `/api/admin/donations/${item.id}`, { status: 'confirmada' }), 'Doação confirmada.')) await refresh();
            }
          }, icon('check'), 'Confirmar recebimento')
          : null,
        statusSelect('donations', item, options, {
          label: `Situação da doação de ${item.name}`,
          confirmChange: (next) => (next === 'confirmada' ? { title: 'Confirmar o recebimento?', text: `Confirme só se o valor de ${formatBRL(item.amountCents)} já apareceu no extrato.`, okLabel: 'Sim, recebi' } : null)
        }))),
  { intro, empty: { title: 'Nenhuma doação registrada', text: 'Quando alguém gerar um código PIX pelo site, a doação aparece aqui como pendente até você conferir o extrato.' } });
}

function partnersView(items, section) {
  const options = [['novo', 'Novo'], ['em-contato', 'Em contato'], ['ativo', 'Parceiro ativo'], ['descartado', 'Descartado']];
  return listPage(section, 'Parceiros (ONGs, protetores e clínicas)', items, (item) =>
    h('article', { class: `row-card ${item.status === 'novo' ? 'is-new' : ''}` },
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' }, h('h3', {}, item.organization), statusTag(PARTNER_TYPES[item.partnerType] || item.partnerType, 'cuidados')),
        h('p', { class: 'row-meta' }, contactLinks(item.phone, `Olá! Aqui é do NeoPetCare. Recebemos o interesse de ${item.organization} em ser parceiro.`), ` · ${item.location}`),
        when(item.createdAt)),
      h('div', { class: 'row-actions' },
        statusSelect('partners', item, options, { label: `Situação de ${item.organization}` }),
        deleteButton('partners', item, `o cadastro de ${item.organization}`))),
  { empty: { title: 'Nenhum parceiro ainda', text: 'ONGs, protetores e clínicas que preencherem o formulário da home aparecem aqui.' } });
}

const CONTACT_SUBJECT_LABELS = { duvida: 'Dúvida', adocao: 'Adoção', doacao: 'Doação por PIX', ocorrencia: 'Achados e perdidos', parceria: 'Parceria', privacidade: 'Meus dados e privacidade', outro: 'Outro assunto' };

function contactsView(items, section) {
  const options = [['nova', 'Nova'], ['respondida', 'Respondida'], ['arquivada', 'Arquivada']];
  return listPage(section, 'Mensagens do site', items, (item) =>
    h('article', { class: `row-card ${item.status === 'nova' ? 'is-new' : ''}` },
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' }, h('h3', {}, item.name), h('small', {}, CONTACT_SUBJECT_LABELS[item.subject] || item.subject)),
        h('p', { class: 'row-meta' }, h('a', { class: 'mini-link', href: `mailto:${encodeURIComponent(item.email)}?subject=${encodeURIComponent('Sua mensagem ao NeoPetCare')}` }, icon('chat'), item.email)),
        h('p', { class: 'row-text' }, item.message),
        when(item.createdAt)),
      h('div', { class: 'row-actions' },
        statusSelect('contacts', item, options, { label: `Situação da mensagem de ${item.name}` }),
        h('button', { class: 'button button-outline button-small danger', type: 'button', onclick: () => deleteContact(item) }, icon('trash'), 'Apagar'))),
  { empty: { title: 'Nenhuma mensagem ainda', text: 'Quem escrever pela página Contato aparece aqui, com o e-mail para você responder.' } });
}

async function deleteContact(item) {
  const ok = await confirmAction({
    title: `Apagar a mensagem de ${item.name}?`,
    text: 'O texto e o e-mail de quem escreveu são apagados de vez. Use isso também quando alguém pedir a exclusão dos dados. Não dá para desfazer.',
    okLabel: 'Apagar', danger: true
  });
  if (!ok) return;
  if (await run(() => api('DELETE', `/api/admin/contacts/${item.id}`), 'Mensagem apagada.')) await refresh();
}

function volunteersView(items, section) {
  const options = [['novo', 'Novo'], ['em-contato', 'Em contato'], ['ativo', 'Voluntário ativo'], ['descartado', 'Descartado']];
  return listPage(section, 'Voluntários', items, (item) =>
    h('article', { class: `row-card ${item.status === 'novo' ? 'is-new' : ''}` },
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' }, h('h3', {}, item.name)),
        h('p', { class: 'row-meta' }, contactLinks(item.phone, `Olá, ${item.name}! Aqui é do NeoPetCare. Obrigado por querer ser voluntário!`), ` · ${item.city}`),
        item.message ? h('p', { class: 'row-text' }, item.message) : null,
        when(item.createdAt)),
      h('div', { class: 'row-actions' },
        statusSelect('volunteers', item, options, { label: `Situação de ${item.name}` }),
        deleteButton('volunteers', item, `o cadastro de ${item.name}`))),
  { empty: { title: 'Nenhum voluntário ainda', text: 'Quem se cadastrar como voluntário na home aparece aqui, com telefone e cidade.' } });
}

// ---------------------------------------------------------------------------
// Conteúdo para aprovar (WikiPet e depoimentos)
// ---------------------------------------------------------------------------

function moderationView(resource, title, emptyText, describe) {
  return (items, section) => listPage(section, title, items, (item) => {
    const approved = item.status === 'aprovado';
    return h('article', { class: `row-card ${approved ? '' : 'is-new'}` },
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' }, h('h3', {}, describe.heading(item)), statusTag(approved ? 'Publicado' : 'Em análise', approved ? '' : 'lost')),
        h('p', { class: 'row-meta' }, describe.meta(item)),
        h('p', { class: 'row-text' }, describe.body(item)),
        when(item.createdAt)),
      h('div', { class: 'row-actions' },
        approved
          ? h('button', { class: 'button button-outline button-small', type: 'button', onclick: async () => { if (await run(() => api('PATCH', `/api/admin/${resource}/${item.id}`, { status: 'em-analise' }), 'Tirado do ar.')) await refresh(); } }, 'Tirar do ar')
          : h('button', { class: 'button button-small', type: 'button', onclick: async () => { if (await run(() => api('PATCH', `/api/admin/${resource}/${item.id}`, { status: 'aprovado' }), 'Publicado no site.')) await refresh(); } }, icon('check'), 'Aprovar e publicar'),
        h('button', {
          class: 'button button-outline button-small danger', type: 'button',
          onclick: async () => {
            const ok = await confirmAction({ title: 'Excluir de vez?', text: 'Isso apaga o texto e não dá para desfazer.', okLabel: 'Excluir', danger: true });
            if (ok && await run(() => api('DELETE', `/api/admin/${resource}/${item.id}`), 'Excluído.')) await refresh();
          }
        }, icon('trash'), 'Excluir')));
  }, { empty: { title: 'Nada por aqui ainda', text: emptyText } });
}

// ---------------------------------------------------------------------------
// Achados e perdidos
// ---------------------------------------------------------------------------

function reportsView(items) {
  const head = h('div', { class: 'panel-head' }, h('h1', { class: 'panel-title', tabindex: '-1' }, 'Achados e perdidos'));
  if (!items.length) return [head, emptyState('Nenhuma ocorrência', 'As ocorrências publicadas pela comunidade aparecem aqui. Elas vão ao ar na hora; você pode ocultar o que for impróprio.')];
  const patch = async (item, body, message) => { if (await run(() => api('PATCH', `/api/admin/reports/${item.id}`, body), message)) await refresh(); };
  const cards = items.map((item) =>
    h('article', { class: `row-card has-photo ${item.hidden ? 'is-hidden' : ''}` },
      h('div', { class: 'row-photo' }, item.photo ? h('img', { src: item.photo, alt: `Foto de ${item.name}`, loading: 'lazy', width: '160', height: '120' }) : h('span', { class: 'photo-empty' }, icon('paw'))),
      h('div', { class: 'row-main' },
        h('div', { class: 'row-title' },
          h('h3', {}, item.name, ' ', h('small', {}, item.animal)),
          statusTag(item.status === 'perdido' ? 'Perdido' : 'Encontrado', item.status === 'perdido' ? 'lost' : 'found'),
          item.resolved ? statusTag('Reencontrado', 'resolved') : null,
          item.hidden ? statusTag('Oculta no site', 'reservado') : null),
        h('p', { class: 'row-meta' }, icon('pin'), ` ${item.location} · ${formatDate(`${item.date}T12:00:00`)}`),
        h('p', { class: 'row-text' }, item.description),
        h('p', { class: 'row-meta' }, contactLinks(item.contactPhone, `Olá! Vi a publicação sobre ${item.name} no NeoPetCare.`))),
      h('div', { class: 'row-actions' },
        h('button', { class: 'button button-outline button-small', type: 'button', onclick: () => patch(item, { resolved: !item.resolved }, item.resolved ? 'Reaberta.' : 'Marcada como reencontrada. Entra na contagem de reencontros.') }, item.resolved ? 'Reabrir' : 'Marcar como reencontrado'),
        h('button', { class: 'button button-outline button-small', type: 'button', onclick: () => patch(item, { hidden: !item.hidden }, item.hidden ? 'Ocorrência voltou ao site.' : 'Ocorrência ocultada do site.') }, item.hidden ? 'Mostrar no site' : 'Ocultar do site'),
        deleteButton('reports', item, `a ocorrência de ${item.name}`))));
  return [head, h('div', { class: 'row-list' }, cards)];
}

// ---------------------------------------------------------------------------
// Newsletter
// ---------------------------------------------------------------------------

// Situação de cada e-mail: confirmado pelo link, aguardando confirmação, ou cadastro antigo sem aceite registrado.
function newsletterStatus(item) {
  if (item.confirmedAt) return h('span', { class: 'row-meta' }, 'Confirmado em ', when(item.confirmedAt));
  if (item.consentAt) return h('span', { class: 'row-meta' }, 'Aguardando confirmação · aceite ', when(item.consentAt));
  return h('span', { class: 'row-meta' }, 'Aguardando confirmação · cadastro antigo, sem aceite registrado');
}

// Resumo do envio em lote de pedidos de confirmação (até 50 por clique).
function confirmationRequestsMessage({ enviados, falhas, restantes }) {
  if (!enviados && !falhas) return 'Ninguém aguardando confirmação agora.';
  const parts = [`${enviados} pedido${enviados === 1 ? '' : 's'} de confirmação enviado${enviados === 1 ? '' : 's'}.`];
  if (falhas) parts.push(`${falhas} não saíram: veja o log do servidor e tente de novo.`);
  if (restantes) parts.push(`Faltam ${restantes}: clique de novo para enviar o próximo lote.`);
  return parts.join(' ');
}

function newsletterView(items) {
  const head = h('div', { class: 'panel-head' }, h('h1', { class: 'panel-title', tabindex: '-1' }, 'Newsletter'));
  if (!items.length) return [head, emptyState('Nenhum e-mail cadastrado', 'Quem deixar o e-mail no rodapé da home recebe um link para confirmar. Os confirmados aparecem aqui.')];
  // Só quem confirmou pelo link entra na cópia para envio.
  const confirmed = items.filter((item) => item.confirmedAt).map((item) => item.email);
  const pending = items.length - confirmed.length;
  const copyConfirmed = h('button', {
    class: 'button button-outline button-small', type: 'button',
    onclick: async () => {
      if (!confirmed.length) {
        toast('Nenhum e-mail confirmado nesta página.', 'error');
        return;
      }
      try {
        await navigator.clipboard.writeText(confirmed.join(', '));
        toast(`${confirmed.length} ${confirmed.length === 1 ? 'e-mail copiado' : 'e-mails copiados'}.`);
      } catch (error) {
        toast('Não foi possível copiar. Selecione a lista e copie.', 'error');
      }
    }
  }, icon('copy'), 'Copiar confirmados desta página');
  const askAll = h('button', {
    class: 'button button-outline button-small', type: 'button',
    onclick: async () => {
      const ok = await confirmAction({ title: 'Pedir confirmação a quem falta?', text: 'Enviamos um link de confirmação a cada e-mail que ainda não confirmou, até 50 por vez. Quem recebeu um link ainda válido não recebe outro.', okLabel: 'Enviar pedidos' });
      if (!ok) return;
      let resposta = null;
      await run(async () => { resposta = await api('POST', '/api/admin/newsletter/pedir-confirmacao', {}); });
      if (resposta) toast(confirmationRequestsMessage(resposta), resposta.falhas ? 'error' : 'ok');
    }
  }, 'Pedir confirmação aos que faltam');
  return [
    head,
    h('div', { class: 'panel-box slim' },
      h('p', {}, h('strong', {}, `${confirmed.length} confirmado${confirmed.length === 1 ? '' : 's'}`), ` · ${pending} aguardando confirmação nesta página.`),
      h('p', { class: 'row-meta' }, 'Use esta lista só para avisar de novidades do NeoPetCare, e só para quem confirmou pelo link. Ao enviar, coloque os e-mails em cópia oculta.'),
      h('div', { class: 'row-actions' }, copyConfirmed, askAll)),
    h('ul', { class: 'email-list' }, items.map((item) => h('li', {},
      h('span', {}, item.email),
      newsletterStatus(item),
      h('button', {
        class: 'button button-outline button-small danger', type: 'button',
        onclick: async () => {
          const ok = await confirmAction({ title: 'Tirar este e-mail da lista?', text: `${item.email} deixa de receber as novidades. Não dá para desfazer.`, okLabel: 'Tirar da lista', danger: true });
          if (ok && await run(() => api('POST', '/api/admin/newsletter/remover', { email: item.email }), 'E-mail tirado da lista.')) await refresh();
        }
      }, icon('trash'), 'Tirar da lista'))))
  ];
}

const RENDERERS = {
  pets: petsView,
  adocoes: adoptionsView,
  doacoes: donationsView,
  achados: reportsView,
  wikipet: moderationView('wiki', 'WikiPet: artigos', 'Artigos escritos pela comunidade chegam aqui para você revisar antes de irem ao ar.', {
    heading: (item) => item.title,
    meta: (item) => `${WIKI_CATEGORIES[item.category] || item.category} · por ${item.author}`,
    body: (item) => item.summary
  }),
  depoimentos: moderationView('testimonials', 'Depoimentos', 'Depoimentos enviados pelo site chegam aqui para você revisar antes de irem ao ar.', {
    heading: (item) => item.name,
    meta: (item) => item.role,
    body: (item) => `“${item.text}”`
  }),
  parceiros: partnersView,
  voluntarios: volunteersView,
  mensagens: contactsView,
  newsletter: newsletterView
};

// ---------------------------------------------------------------------------
// Entrada, saída e partida
// ---------------------------------------------------------------------------

async function enter(user) {
  state.user = user;
  $('#user-name').textContent = user.name;
  showView('app');
  await loadSummary();
  route();
}

function setupLogin() {
  const form = $('#login-form');
  bindForm(form, {
    endpoint: '/api/auth/login',
    build: (data) => ({ email: data.get('email'), password: data.get('password') }),
    onSuccess: async ({ user }) => {
      if (user.role !== 'admin') {
        await api('POST', '/api/auth/logout', {}).catch(() => {});
        throw new ApiError(403, 'Esta conta não tem acesso ao painel.');
      }
      form.reset();
      await enter(user);
    }
  });
  $('#logout').addEventListener('click', async () => {
    await api('POST', '/api/auth/logout', {}).catch(() => {});
    history.replaceState(null, '', location.pathname);
    showLogin();
  });
}

async function start() {
  for (const dialog of $$('dialog.dialog')) setupDialog(dialog);
  setupLogin();
  setupPetEditor();
  window.addEventListener('hashchange', () => {
    if (state.user) route();
  });
  try {
    const { user } = await api('GET', '/api/me');
    if (user && user.role === 'admin') await enter(user);
    else showLogin(user ? 'Esta conta não tem acesso ao painel.' : '');
  } catch (error) {
    showLogin(error.message);
  }
}

start();
