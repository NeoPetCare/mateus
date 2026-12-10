// Home do NeoPetCare. Tudo o que aparece vem da API: se não há dado real, a tela mostra um estado vazio honesto.
import {
  api, ApiError, h, icon, clear, $, $$, formatBRL, formatPhone, whatsappLink, timeAgo, todayISO,
  PET_LABELS, toast, setupDialog, openDialog, bindForm, maskPhoneInput, resizeImage
} from './common.js';

const state = {
  config: { pixEnabled: false, pixReceiverName: null, city: 'Três Marias, MG' },
  stats: null,
  pets: [], petSpecies: 'todos', petSize: '', petAge: '', petCity: '', petPage: 0, petHasMore: false, petToken: 0,
  reports: [], reportPage: 0, reportHasMore: false, reportStatus: 'todos', reportQuery: '', reportToken: 0,
  articles: [], wikiCategory: 'todos', wikiQuery: '', wikiPage: 0, wikiHasMore: false, wikiToken: 0,
  testimonials: [], testimonialsShown: 6
};

// Tamanho de cada página das listas públicas (o servidor aceita até 50).
const LIST_PAGE = 12;
const WIKI_CATEGORIES = { saude: 'Saúde', cuidados: 'Cuidados', adocao: 'Adoção', direitos: 'Direitos' };

// Monta a query de uma lista. Valor vazio não vai para a URL: filtro ausente é ignorado pelo servidor.
function listQuery(params) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== '' && value !== null && value !== undefined) search.set(key, String(value));
  }
  return search.toString();
}

// ---------------------------------------------------------------------------
// Pedaços reutilizáveis
// ---------------------------------------------------------------------------

function showState(container, { iconName = 'paw', title, text, actions = [] }) {
  clear(container).append(
    h('div', { class: 'state' },
      h('div', { class: 'state-icon' }, icon(iconName)),
      h('h3', {}, title),
      text ? h('p', {}, text) : null,
      actions.length ? h('div', { class: 'state-actions' }, actions) : null)
  );
}

function showError(container, message, retry) {
  showState(container, {
    iconName: 'alert',
    title: 'Não conseguimos carregar agora',
    text: message,
    actions: [h('button', { class: 'button', type: 'button', onclick: retry }, 'Tentar de novo')]
  });
}

function showSkeletons(container, count = 3) {
  clear(container).append(...Array.from({ length: count }, () => h('div', { class: 'skeleton', 'aria-hidden': 'true' })));
}

function errorText(error) {
  return error instanceof ApiError ? error.message : 'Tente de novo em instantes.';
}

function scrollToId(id) {
  document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' });
}

function filterChips(container, options, current, onPick) {
  clear(container).append(
    ...options.map(({ value, label, count }) =>
      h('button', {
        class: 'filter', type: 'button', 'aria-pressed': String(value === current),
        onclick: () => onPick(value)
      }, label, count !== undefined ? h('span', { class: 'count' }, `(${count})`) : null))
  );
}

// ---------------------------------------------------------------------------
// Configuração e números
// ---------------------------------------------------------------------------

async function loadConfig() {
  try {
    state.config = { ...state.config, ...(await api('GET', '/api/config')) };
  } catch (error) {
    // Sem configuração, o PIX fica como "em breve": é o lado seguro.
  }
}

async function loadStats() {
  try {
    state.stats = await api('GET', '/api/stats');
  } catch (error) {
    state.stats = null;
  }
  renderStats();
  renderImpact();
}

function renderStats() {
  const root = $('#stats');
  const note = $('#hero-note');
  const stats = state.stats;
  if (!stats) {
    root.hidden = true;
    note.textContent = '';
    return;
  }
  root.hidden = false;
  const total = stats.petsAvailable + stats.petsAdopted + stats.reunited + stats.donationsCount;
  if (stats.petsAvailable > 0) {
    note.textContent = stats.petsAvailable === 1 ? `1 pet esperando um lar em ${state.config.city}.` : `${stats.petsAvailable} pets esperando um lar em ${state.config.city}.`;
  } else {
    note.textContent = `Estamos começando em ${state.config.city}. Os primeiros pets chegam em breve.`;
  }
  if (!total) {
    root.dataset.count = '0';
    clear(root).append(
      h('p', { class: 'stats-empty' }, 'Estamos começando.', h('span', {}, 'Os números do NeoPetCare aparecem aqui conforme os primeiros pets, reencontros e doações forem confirmados.'))
    );
    return;
  }
  const item = (iconName, value, label) => h('div', { class: 'stat' }, h('span', { class: 'stat-icon' }, icon(iconName)), h('div', {}, h('strong', {}, value), h('small', {}, label)));
  // Só entra na faixa o que já aconteceu: um "0" não ajuda ninguém. (A seção Transparência mostra tudo, inclusive os zeros.)
  const plural = (n, one, many) => (n === 1 ? one : many);
  const items = [
    stats.petsAvailable > 0 && item('paw', String(stats.petsAvailable), plural(stats.petsAvailable, 'Pet esperando um lar', 'Pets esperando um lar')),
    stats.petsAdopted > 0 && item('heart', String(stats.petsAdopted), plural(stats.petsAdopted, 'Adoção concluída', 'Adoções concluídas')),
    stats.reunited > 0 && item('pin', String(stats.reunited), plural(stats.reunited, 'Reencontro', 'Reencontros')),
    stats.donatedCents > 0 && item('check', formatBRL(stats.donatedCents), 'Em doações confirmadas')
  ].filter(Boolean);
  root.dataset.count = String(items.length);
  clear(root).append(...items);
}

function renderImpact() {
  const numbers = $('#impact-numbers');
  const receiver = $('#impact-receiver');
  const stats = state.stats;
  clear(numbers);
  if (stats) {
    const box = (value, label) => h('div', { class: 'impact-number' }, h('strong', {}, value), h('span', {}, label));
    numbers.append(
      box(formatBRL(stats.donatedCents), 'Em doações confirmadas'),
      box(String(stats.donationsCount), stats.donationsCount === 1 ? 'Doação confirmada' : 'Doações confirmadas'),
      box(String(stats.petsAdopted), stats.petsAdopted === 1 ? 'Adoção concluída' : 'Adoções concluídas')
    );
  }
  clear(receiver);
  if (state.config.pixEnabled && state.config.pixReceiverName) {
    receiver.append('As doações por PIX são recebidas por ', h('strong', {}, state.config.pixReceiverName), '. Confira esse nome antes de confirmar o seu pagamento.');
  } else {
    receiver.textContent = 'As doações por PIX ainda não estão abertas. Quando abrirem, o nome de quem recebe aparece aqui.';
  }
}

// ---------------------------------------------------------------------------
// Pets
// ---------------------------------------------------------------------------

// Pets: filtro e paginação acontecem no servidor (/api/pets). O site manda só os filtros escolhidos.
function petFiltersActive() {
  return state.petSpecies !== 'todos' || state.petSize !== '' || state.petAge !== '' || state.petCity.trim() !== '';
}

// Lista que chega fora do formato esperado vira erro com "Tentar de novo". Sem isso, o cartão de carregamento ficava na tela.
const UNEXPECTED_RESPONSE = 'O servidor respondeu de um jeito inesperado. Tente de novo em instantes.';
function listBroken(grid, more, append, retry) {
  more.disabled = false;
  if (append) toast(UNEXPECTED_RESPONSE, 'error');
  else showError(grid, UNEXPECTED_RESPONSE, retry);
}

async function loadPets({ append = false } = {}) {
  const grid = $('#pet-grid');
  const more = $('#pet-more');
  const token = ++state.petToken;
  if (!append) {
    showSkeletons(grid, 4);
    state.pets = [];
  }
  const pagina = append ? state.petPage + 1 : 1;
  more.disabled = true;
  let data;
  try {
    data = await api('GET', `/api/pets?${listQuery({
      especie: state.petSpecies === 'todos' ? '' : state.petSpecies,
      porte: state.petSize,
      faixa: state.petAge,
      cidade: state.petCity.trim(),
      pagina,
      tamanho: LIST_PAGE
    })}`);
  } catch (error) {
    if (token !== state.petToken) return;
    if (append) toast(errorText(error), 'error');
    else showError(grid, errorText(error), () => loadPets());
    more.disabled = false;
    return;
  }
  if (token !== state.petToken) return;
  if (!Array.isArray(data?.pets)) return listBroken(grid, more, append, () => loadPets());
  state.pets = state.pets.concat(data.pets);
  state.petPage = data.pagina;
  state.petHasMore = data.hasMore;
  more.disabled = false;
  renderPets();
}

function renderPets() {
  const grid = $('#pet-grid');
  const active = petFiltersActive();
  $('#pet-toolbar').hidden = !active && !state.pets.length;
  $('#pet-more').hidden = !state.petHasMore;
  if (!active && !state.pets.length) {
    showState(grid, {
      title: 'Os primeiros pets estão chegando',
      text: 'Ainda não há pets cadastrados para adoção. Cada cadastro é feito pela equipe, com foto e história de verdade. Deixe seu e-mail e avisamos quando o primeiro chegar.',
      actions: [
        h('a', { class: 'button', href: '#novidades' }, 'Receber aviso por e-mail'),
        h('a', { class: 'button button-outline', href: '#participe' }, 'Sou ONG ou protetor')
      ]
    });
    return;
  }
  filterChips($('#pet-filters'), [
    { value: 'todos', label: 'Todos' },
    { value: 'cao', label: 'Cães' },
    { value: 'gato', label: 'Gatos' },
    { value: 'outro', label: 'Outros' }
  ], state.petSpecies, (value) => {
    state.petSpecies = value;
    loadPets();
  });
  if (!state.pets.length) {
    showState(grid, { iconName: 'search', title: 'Nenhum pet com esses filtros', text: 'Tente outra espécie, porte ou idade, ou limpe a cidade.' });
    return;
  }
  clear(grid).append(...state.pets.map(petCard));
}

function petPhoto(pet, index = 0) {
  const url = pet.photos?.[index];
  if (!url) return h('span', { class: 'photo-empty' }, icon('paw'));
  return h('img', { src: url, alt: index === 0 ? `Foto de ${pet.name}` : `Foto ${index + 1} de ${pet.name}`, loading: 'lazy', decoding: 'async', width: '640', height: '480' });
}

function petMetaLine(pet) {
  return [PET_LABELS.species(pet), pet.ageLabel, PET_LABELS.size[pet.size]].filter(Boolean).join(' · ');
}

function petCard(pet) {
  const reserved = pet.status === 'reservado';
  const open = (event) => openPet(pet, event.currentTarget);
  return h('article', { class: 'pet-card' },
    h('button', { class: 'pet-photo', type: 'button', onclick: open, 'aria-label': `Ver fotos e detalhes de ${pet.name}` },
      petPhoto(pet),
      h('span', { class: `tag ${reserved ? 'tag-reservado' : ''}` }, PET_LABELS.status[pet.status]),
      pet.photos.length > 1 ? h('span', { class: 'photo-count' }, `${pet.photos.length} fotos`) : null),
    h('div', { class: 'pet-body' },
      h('h3', {}, pet.name),
      h('p', { class: 'pet-meta' }, petMetaLine(pet)),
      h('p', { class: 'pet-city' }, icon('pin'), pet.city),
      h('p', { class: 'pet-desc' }, pet.description),
      h('div', { class: 'pet-actions' },
        h('button', { class: 'button button-outline', type: 'button', onclick: open }, 'Conhecer'),
        reserved
          ? h('button', { class: 'button', type: 'button', disabled: true }, 'Reservado')
          : h('button', { class: 'button', type: 'button', onclick: (event) => openAdoption(pet, event.currentTarget) }, icon('heart'), 'Quero adotar')))
  );
}

function openPet(pet, opener) {
  const dialog = $('#dialog-pet');
  $('#pet-title').textContent = pet.name;
  $('#pet-detail-meta').textContent = PET_LABELS.status[pet.status];
  clear($('#pet-detail-chips')).append(
    ...[PET_LABELS.species(pet), pet.ageLabel, PET_LABELS.size[pet.size], pet.city].filter(Boolean).map((text) => h('li', {}, text))
  );
  $('#pet-detail-description').textContent = pet.description;

  const main = clear($('#pet-gallery-main'));
  const thumbs = clear($('#pet-gallery-thumbs'));
  const show = (index) => {
    clear(main).append(petPhoto(pet, index));
    for (const [position, button] of $$('button', thumbs).entries()) button.setAttribute('aria-current', String(position === index));
  };
  if (pet.photos.length > 1) {
    pet.photos.forEach((url, index) => {
      thumbs.append(h('button', { type: 'button', 'aria-label': `Ver foto ${index + 1} de ${pet.photos.length}`, onclick: () => show(index) }, h('img', { src: url, alt: '', loading: 'lazy' })));
    });
  }
  show(0);

  const adopt = $('#pet-detail-adopt');
  const reserved = pet.status === 'reservado';
  adopt.disabled = reserved;
  $('span', adopt).textContent = reserved ? `${pet.name} está reservado` : `Quero adotar ${pet.name}`;
  adopt.onclick = () => {
    dialog.close();
    openAdoption(pet, opener);
  };
  openDialog(dialog, opener);
}

// ---------------------------------------------------------------------------
// Adoção
// ---------------------------------------------------------------------------

function setupAdoption() {
  const form = $('#adoption-form');
  bindForm(form, {
    endpoint: '/api/adoptions',
    build: (data) => ({
      petId: form.dataset.petId,
      name: data.get('name'), phone: data.get('phone'), city: data.get('city'), message: data.get('message'), website: data.get('website'),
      housing: data.get('housing'), otherPets: data.get('otherPets'), hasChildren: data.get('hasChildren') === 'sim',
      familyAgrees: data.get('familyAgrees'), acceptCommitment: data.get('acceptCommitment') === 'on'
    }),
    onSuccess: (response) => {
      form.hidden = true;
      $('#adoption-done-text').textContent = `A moderação do NeoPetCare vai entrar em contato pelo telefone que você informou para conversar sobre ${response.pet || form.dataset.petName}.`;
      const done = $('#adoption-done');
      done.hidden = false;
      $('h3', done).setAttribute('tabindex', '-1');
      $('h3', done).focus();
    }
  });
}

// Pedir adoção exige conta: sem login, o diálogo mostra o aviso com o link para a conta, no lugar do formulário.
async function openAdoption(pet, opener) {
  const form = $('#adoption-form');
  const signedIn = await visitorIsSignedIn();
  form.reset();
  form.hidden = !signedIn;
  $('#adoption-login').hidden = signedIn;
  $('#adoption-done').hidden = true;
  $('.form-error', form).hidden = true;
  form.dataset.petId = pet.id;
  form.dataset.petName = pet.name;
  $('#adoption-pet-name').textContent = pet.name;
  openDialog($('#dialog-adoption'), opener);
}

// Se não der para checar (sem rede), deixa o formulário: o servidor responde 401 caso a conta não esteja logada.
async function visitorIsSignedIn() {
  try {
    const { user } = await api('GET', '/api/me');
    return Boolean(user);
  } catch (error) {
    return true;
  }
}

// ---------------------------------------------------------------------------
// Achados e perdidos
// ---------------------------------------------------------------------------

async function loadReports({ append = false } = {}) {
  const grid = $('#report-grid');
  const more = $('#report-more');
  const token = ++state.reportToken;
  if (!append) {
    showSkeletons(grid, 3);
    state.reports = [];
  }
  const pagina = append ? state.reportPage + 1 : 1;
  more.disabled = true;
  let data;
  try {
    data = await api('GET', `/api/reports?${listQuery({
      tipo: state.reportStatus === 'todos' ? '' : state.reportStatus,
      texto: state.reportQuery.trim(),
      pagina,
      tamanho: LIST_PAGE
    })}`);
  } catch (error) {
    if (token !== state.reportToken) return;
    if (append) toast(errorText(error), 'error');
    else showError(grid, errorText(error), () => loadReports());
    more.disabled = false;
    return;
  }
  if (token !== state.reportToken) return;
  if (!Array.isArray(data?.reports)) return listBroken(grid, more, append, () => loadReports());
  state.reports = state.reports.concat(data.reports);
  state.reportPage = data.pagina;
  state.reportHasMore = data.hasMore;
  more.disabled = false;
  renderReports();
}

function renderReports() {
  const grid = $('#report-grid');
  const active = state.reportStatus !== 'todos' || state.reportQuery.trim() !== '';
  $('#report-more').hidden = !state.reportHasMore;

  filterChips($('#report-filters'), [
    { value: 'todos', label: 'Todos' },
    { value: 'perdido', label: 'Perdidos' },
    { value: 'encontrado', label: 'Encontrados' }
  ], state.reportStatus, (value) => {
    state.reportStatus = value;
    loadReports();
  });

  if (!state.reports.length) {
    if (active) {
      showState(grid, { iconName: 'search', title: 'Nada encontrado', text: 'Nenhuma ocorrência combina com a busca. Tente outros termos ou limpe o filtro.' });
      return;
    }
    showState(grid, {
      iconName: 'pin',
      title: 'Nenhuma ocorrência publicada ainda',
      text: 'Perdeu ou encontrou um animal? Publique aqui: a ocorrência aparece na hora e a comunidade ajuda a divulgar.',
      actions: [h('button', { class: 'button', type: 'button', onclick: (event) => openReport(event.currentTarget) }, icon('plus'), 'Publicar ocorrência')]
    });
    return;
  }
  clear(grid).append(...state.reports.map(reportCard));
}

function reportCard(report) {
  const lost = report.status === 'perdido';
  const phone = report.contactPhone;
  const hello = `Olá! Vi a publicação sobre ${report.name} no NeoPetCare.`;
  return h('article', { class: 'report-card' },
    h('div', { class: 'report-photo' },
      report.photo
        ? h('img', { src: report.photo, alt: `Foto de ${report.name}`, loading: 'lazy', decoding: 'async', width: '640', height: '400' })
        : h('span', { class: 'photo-empty' }, icon('paw')),
      h('div', { class: 'report-badges' },
        h('span', { class: `tag ${lost ? 'tag-lost' : 'tag-found'}` }, lost ? 'Perdido' : 'Encontrado'),
        report.resolved ? h('span', { class: 'tag tag-resolved' }, 'Reencontrado') : null)),
    h('div', { class: 'report-body' },
      h('div', { class: 'report-head' },
        h('h3', {}, report.name, ' ', h('small', {}, report.animal)),
        h('span', { class: 'report-when' }, timeAgo(report.date))),
      h('p', { class: 'report-place' }, icon('pin'), report.location),
      h('p', { class: 'report-desc' }, report.description),
      phone
        ? h('div', { class: 'report-contact' },
          h('span', { class: 'phone' }, formatPhone(phone)),
          h('a', { class: 'button button-outline', href: `tel:+${phone}`, 'aria-label': `Ligar para ${formatPhone(phone)}` }, icon('phone'), 'Ligar'),
          h('a', { class: 'button', href: whatsappLink(phone, hello), target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Chamar no WhatsApp (abre em outra aba)' }, icon('chat'), 'WhatsApp'))
        : null)
  );
}

let reportPhoto = null;

function setReportPhoto(dataUri) {
  reportPhoto = dataUri;
  const preview = $('#report-photo-preview');
  preview.hidden = !dataUri;
  if (dataUri) preview.src = dataUri;
  else preview.removeAttribute('src');
  $('#report-photo-remove').hidden = !dataUri;
  $('#report-photo-label').textContent = dataUri ? 'Trocar foto' : 'Escolher foto';
}

function setupReport() {
  const form = $('#report-form');
  const input = $('#report-photo');
  const hint = $('#report-photo-hint');
  const hintDefault = hint.textContent;
  const date = $('input[name="date"]', form);
  date.max = todayISO();
  date.min = '2020-01-01';

  input.addEventListener('change', async () => {
    const [file] = input.files;
    if (!file) return;
    hint.textContent = 'Preparando a foto…';
    try {
      setReportPhoto(await resizeImage(file, { maxSide: 1000, maxBytes: 450_000 }));
      hint.textContent = hintDefault;
    } catch (error) {
      setReportPhoto(null);
      hint.textContent = error.message;
    }
    input.value = '';
  });
  $('#report-photo-remove').addEventListener('click', () => setReportPhoto(null));

  bindForm(form, {
    endpoint: '/api/reports',
    build: (data) => ({
      status: data.get('status'), name: data.get('name'), animal: data.get('animal'), date: data.get('date'),
      location: data.get('location'), description: data.get('description'), contactPhone: data.get('contactPhone'),
      acceptPublicPhone: data.get('acceptPublicPhone') === 'on', website: data.get('website'),
      photo: reportPhoto || undefined
    }),
    onSuccess: (response) => {
      $('#dialog-report').close();
      if (response.report) {
        // Filtros voltam ao padrão e a lista recarrega da primeira página: a ocorrência nova aparece no topo.
        state.reportStatus = 'todos';
        state.reportQuery = '';
        $('#report-search').value = '';
        loadReports();
        scrollToId('achados-perdidos');
      }
      toast('Ocorrência publicada. Obrigado por ajudar!');
    }
  });
}

function openReport(opener) {
  const form = $('#report-form');
  form.reset();
  setReportPhoto(null);
  $('input[name="date"]', form).value = todayISO();
  $('.form-error', form).hidden = true;
  openDialog($('#dialog-report'), opener);
}

// ---------------------------------------------------------------------------
// Doação por PIX
// ---------------------------------------------------------------------------

// Aceita "35", "35,5", "1.250,00" e "R$ 35,00". Devolve centavos inteiros ou null.
function parseAmountToCents(text) {
  let value = String(text || '').replace(/[^\d,.]/g, '');
  if (!value) return null;
  if (value.includes(',')) value = value.replace(/\./g, '').replace(',', '.');
  else if ((value.match(/\./g) || []).length > 1) value = value.replace(/\./g, '');
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) : null;
}

// O gerador de QR (51 KB) só é baixado quando alguém abre a doação; quem só quer adotar nunca paga esse custo.
const loadQrLibrary = () => import('./vendor/qrcode.js');

async function renderQr(container, text) {
  const { qrcode } = await loadQrLibrary();
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let row = 0; row < size; row += 1) {
    for (let col = 0; col < size; col += 1) if (qr.isDark(row, col)) path += `M${col} ${row}h1v1h-1z`;
  }
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS(ns, 'path');
  shape.setAttribute('d', path);
  shape.setAttribute('fill', '#000');
  svg.append(shape);
  clear(container).append(svg);
}

async function copyText(text, fallbackField) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    fallbackField.focus();
    fallbackField.select();
    try {
      return document.execCommand('copy');
    } catch (secondError) {
      return false;
    }
  }
}

function setupDonation() {
  const form = $('#donation-form');
  const other = $('#donation-other');
  const otherInput = $('input[name="otherAmount"]', form);

  for (const radio of $$('input[name="amountChoice"]', form)) {
    radio.addEventListener('change', () => {
      const isOther = form.elements.amountChoice.value === 'other';
      other.hidden = !isOther;
      otherInput.required = isOther;
      if (isOther) otherInput.focus();
    });
  }

  bindForm(form, {
    endpoint: '/api/donations',
    build: (data) => {
      const choice = data.get('amountChoice');
      const amount = choice === 'other' ? parseAmountToCents(data.get('otherAmount')) : Number(choice);
      if (!amount || amount < 500 || amount > 500_000) throw new ApiError(400, 'Escolha um valor entre R$ 5,00 e R$ 5.000,00.');
      return { name: data.get('name'), email: data.get('email'), amount, website: data.get('website') };
    },
    onSuccess: (response) => {
      if (!response.pix) {
        $('#dialog-donation').close();
        toast('Obrigado pelo carinho!');
        return;
      }
      $('#pix-amount').textContent = formatBRL(response.pix.amountCents);
      $('#pix-receiver').textContent = `Quem recebe: ${response.pix.receiverName}. Confira esse nome no app do banco antes de confirmar.`;
      $('#pix-payload').value = response.pix.payload;
      // O QR é um bônus: se não carregar, o código copia e cola continua valendo.
      renderQr($('#pix-qr'), response.pix.payload).catch(() => { $('#pix-qr').hidden = true; });
      $('#donation-step-form').hidden = true;
      $('#donation-step-pix').hidden = false;
      $('#donation-pix-title').setAttribute('tabindex', '-1');
      $('#donation-pix-title').focus();
      loadStats();
    }
  });

  $('#pix-copy').addEventListener('click', async (event) => {
    const field = $('#pix-payload');
    const label = $('span', event.currentTarget);
    const ok = await copyText(field.value, field);
    label.textContent = ok ? 'Código copiado!' : 'Selecione e copie o código acima';
    toast(ok ? 'Código PIX copiado. Cole no app do seu banco.' : 'Não foi possível copiar sozinho. Selecione o código e copie.', ok ? 'ok' : 'error');
    setTimeout(() => { label.textContent = 'Copiar código PIX'; }, 3000);
  });

  for (const link of $$('[data-close-link]')) link.addEventListener('click', () => $('#dialog-donation').close());
}

async function openDonation(opener) {
  const form = $('#donation-form');
  form.reset();
  $('#donation-other').hidden = true;
  $('input[name="otherAmount"]', form).required = false;
  $('.form-error', form).hidden = true;
  $('#donation-step-form').hidden = !state.config.pixEnabled;
  $('#donation-step-pix').hidden = true;
  $('#donation-step-off').hidden = state.config.pixEnabled;
  $('#pix-qr').hidden = false;
  // Baixa o gerador de QR enquanto a pessoa escolhe o valor, para o QR aparecer na hora.
  if (state.config.pixEnabled) loadQrLibrary().catch(() => {});
  openDialog($('#dialog-donation'), opener);
}

// ---------------------------------------------------------------------------
// WikiPet
// ---------------------------------------------------------------------------

async function loadWiki({ append = false } = {}) {
  const grid = $('#wiki-grid');
  const more = $('#wiki-more');
  const token = ++state.wikiToken;
  if (!append) {
    showSkeletons(grid, 3);
    state.articles = [];
  }
  const pagina = append ? state.wikiPage + 1 : 1;
  more.disabled = true;
  let data;
  try {
    data = await api('GET', `/api/wiki/articles?${listQuery({
      categoria: state.wikiCategory === 'todos' ? '' : state.wikiCategory,
      texto: state.wikiQuery.trim(),
      pagina,
      tamanho: LIST_PAGE
    })}`);
  } catch (error) {
    if (token !== state.wikiToken) return;
    if (append) toast(errorText(error), 'error');
    else showError(grid, errorText(error), () => loadWiki());
    more.disabled = false;
    return;
  }
  if (token !== state.wikiToken) return;
  if (!Array.isArray(data?.articles)) return listBroken(grid, more, append, () => loadWiki());
  state.articles = state.articles.concat(data.articles);
  state.wikiPage = data.pagina;
  state.wikiHasMore = data.hasMore;
  more.disabled = false;
  renderWiki();
}

function renderWiki() {
  const grid = $('#wiki-grid');
  const toolbar = $('#wiki-filters').closest('.toolbar');
  const active = state.wikiCategory !== 'todos' || state.wikiQuery.trim() !== '';
  toolbar.hidden = !active && !state.articles.length;
  $('#wiki-more').hidden = !state.wikiHasMore;
  filterChips($('#wiki-filters'), [
    { value: 'todos', label: 'Todos' },
    ...Object.entries(WIKI_CATEGORIES).map(([value, label]) => ({ value, label }))
  ], state.wikiCategory, (value) => {
    state.wikiCategory = value;
    loadWiki();
  });
  if (!state.articles.length) {
    if (active) {
      showState(grid, { iconName: 'search', title: 'Nenhum artigo encontrado', text: 'Tente outros termos ou outra categoria.' });
      return;
    }
    showState(grid, {
      iconName: 'sparkle',
      title: 'Ainda não há artigos publicados',
      text: 'A WikiPet é construída pela comunidade. Escreva o primeiro artigo: depois de revisado pela moderação, ele aparece aqui para todo mundo.',
      actions: [h('button', { class: 'button', type: 'button', onclick: (event) => openWiki(event.currentTarget) }, icon('plus'), 'Escrever um artigo')]
    });
    return;
  }
  clear(grid).append(...state.articles.map((article) =>
    h('article', { class: 'wiki-card' },
      h('span', { class: `tag tag-${article.category}` }, WIKI_CATEGORIES[article.category] || article.category),
      h('h3', {}, article.title),
      h('p', {}, article.summary),
      h('div', { class: 'wiki-meta', },
        h('span', {}, `Por ${article.author}`),
        h('button', { class: 'link-button', type: 'button', onclick: (event) => openArticle(article, event.currentTarget) }, 'Ler artigo')))
  ));
}

function openArticle(article, opener) {
  const tag = $('#article-category');
  tag.className = `tag tag-${article.category}`;
  tag.textContent = WIKI_CATEGORIES[article.category] || article.category;
  $('#article-title').textContent = article.title;
  $('#article-meta').textContent = `Por ${article.author}`;
  $('#article-body').textContent = article.summary;
  openDialog($('#dialog-article'), opener);
}

function openWiki(opener) {
  const form = $('#wiki-form');
  form.reset();
  $('.form-error', form).hidden = true;
  openDialog($('#dialog-wiki'), opener);
}

// ---------------------------------------------------------------------------
// Depoimentos
// ---------------------------------------------------------------------------

async function loadTestimonials() {
  const grid = $('#testimonial-grid');
  showSkeletons(grid, 3);
  try {
    state.testimonials = (await api('GET', '/api/testimonials')).testimonials;
  } catch (error) {
    showError(grid, errorText(error), loadTestimonials);
    return;
  }
  renderTestimonials();
}

function initials(name) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0].toUpperCase()).join('');
}

function renderTestimonials() {
  const grid = $('#testimonial-grid');
  const more = $('#testimonial-more');
  const items = state.testimonials;
  more.hidden = items.length <= state.testimonialsShown;
  if (!items.length) {
    showState(grid, {
      iconName: 'chat',
      title: 'Ainda não há depoimentos',
      text: 'Já passou pelo NeoPetCare? Conte sua história: depois de revisada, ela aparece aqui para inspirar outras pessoas.',
      actions: [h('button', { class: 'button', type: 'button', onclick: (event) => openTestimonial(event.currentTarget) }, icon('plus'), 'Contar minha história')]
    });
    return;
  }
  clear(grid).append(...items.slice(0, state.testimonialsShown).map((item) =>
    h('figure', { class: 'testimonial' },
      h('blockquote', {}, `“${item.text}”`),
      h('figcaption', {}, h('span', { class: 'avatar', 'aria-hidden': 'true' }, initials(item.name)), h('div', {}, h('strong', {}, item.name), h('small', {}, item.role))))
  ));
}

function openTestimonial(opener) {
  const form = $('#testimonial-form');
  form.reset();
  $('.form-error', form).hidden = true;
  openDialog($('#dialog-testimonial'), opener);
}

// ---------------------------------------------------------------------------
// Formulários simples
// ---------------------------------------------------------------------------

function setupSimpleForms() {
  bindForm($('#wiki-form'), {
    endpoint: '/api/wiki/articles',
    build: (data) => Object.fromEntries(['title', 'category', 'author', 'summary', 'website'].map((key) => [key, data.get(key)])),
    onSuccess: () => {
      $('#dialog-wiki').close();
      toast('Obrigado! Seu artigo foi enviado e aparece na WikiPet depois de revisado.');
    }
  });

  bindForm($('#testimonial-form'), {
    endpoint: '/api/testimonials',
    build: (data) => Object.fromEntries(['name', 'role', 'text', 'website'].map((key) => [key, data.get(key)])),
    onSuccess: () => {
      $('#dialog-testimonial').close();
      toast('Obrigado por compartilhar! Seu depoimento aparece depois de revisado.');
    }
  });

  bindForm($('#volunteer-form'), {
    endpoint: '/api/volunteers',
    build: (data) => Object.fromEntries(['name', 'phone', 'city', 'message', 'website'].map((key) => [key, data.get(key)])),
    onSuccess: () => {
      $('#dialog-volunteer').close();
      toast('Recebemos seu cadastro de voluntário. A moderação entra em contato!');
    }
  });

  const partner = $('#partner-form');
  bindForm(partner, {
    endpoint: '/api/partners',
    build: (data) => Object.fromEntries(['organization', 'partnerType', 'phone', 'location', 'website'].map((key) => [key, data.get(key)])),
    onSuccess: () => {
      partner.reset();
      const ok = $('.form-success', partner);
      ok.textContent = 'Recebemos seu interesse! A moderação do NeoPetCare entra em contato.';
      ok.hidden = false;
    }
  });
  partner.addEventListener('input', () => { $('.form-success', partner).hidden = true; });
  for (const link of $$('[data-partner-type]')) {
    link.addEventListener('click', () => {
      $('select[name="partnerType"]', partner).value = link.dataset.partnerType;
      setTimeout(() => $('input[name="organization"]', partner).focus({ preventScroll: true }), 500);
    });
  }

  const newsletter = $('#newsletter-form');
  bindForm(newsletter, {
    endpoint: '/api/newsletter',
    build: (data) => ({ email: data.get('email'), website: data.get('website'), consent: data.get('consent') === 'on' }),
    onSuccess: () => {
      newsletter.reset();
      const ok = $('.form-success', newsletter);
      // Resposta igual para qualquer e-mail: a inscrição só vale depois do link que chega por e-mail.
      ok.textContent = 'Quase lá! Se este e-mail ainda não estiver na lista, enviamos um link para confirmar. Confira sua caixa de entrada.';
      ok.hidden = false;
    }
  });
  newsletter.addEventListener('input', () => { $('.form-success', newsletter).hidden = true; });
}

// ---------------------------------------------------------------------------
// Menu, botões de abrir janelas e partida
// ---------------------------------------------------------------------------

function setupMenu() {
  const toggle = $('.menu-toggle');
  const nav = $('#main-nav');
  const setOpen = (open) => {
    nav.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
    // Três barras quando fechado, ✕ quando aberto (os dois símbolos já estão no sprite da página).
    toggle.querySelector('use')?.setAttribute('href', open ? '#i-close' : '#i-menu');
  };
  toggle.addEventListener('click', () => setOpen(!nav.classList.contains('is-open')));
  nav.addEventListener('click', (event) => {
    if (event.target.closest('a, button')) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && nav.classList.contains('is-open')) {
      setOpen(false);
      toggle.focus();
    }
  });
  window.matchMedia('(min-width: 1025px)').addEventListener('change', (query) => {
    if (query.matches) setOpen(false);
  });
}

function setupOpeners() {
  const openers = {
    donation: openDonation,
    report: openReport,
    wiki: openWiki,
    testimonial: openTestimonial,
    volunteer: (opener) => {
      const form = $('#volunteer-form');
      form.reset();
      $('.form-error', form).hidden = true;
      openDialog($('#dialog-volunteer'), opener);
    }
  };
  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-open]');
    if (!trigger) return;
    event.preventDefault();
    openers[trigger.dataset.open]?.(trigger);
  });
}

// O link do e-mail da newsletter abre o site com ?confirmar-newsletter=TOKEN. A confirmação é um POST feito aqui, então
// abrir o link não gasta o link sozinho. Depois a URL é limpa, para o token não ficar na barra de endereço.
async function confirmNewsletterFromLink() {
  const token = new URLSearchParams(location.search).get('confirmar-newsletter');
  if (!token) return;
  history.replaceState(null, '', `${location.pathname}${location.hash}`);
  try {
    await api('POST', '/api/newsletter/confirmar', { token });
    toast('Inscrição confirmada! Você vai receber as novidades do NeoPetCare.');
  } catch (error) {
    toast(error instanceof ApiError ? error.message : 'Não consegui confirmar a inscrição agora. Tente o link de novo ou faça a inscrição pelo rodapé.');
  }
}

function debounce(fn, wait = 200) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

async function start() {
  $('#year').textContent = String(new Date().getFullYear());
  for (const dialog of $$('dialog.dialog')) setupDialog(dialog);
  for (const input of $$('input[type="tel"]')) maskPhoneInput(input);
  setupMenu();
  setupOpeners();
  setupAdoption();
  setupReport();
  setupDonation();
  setupSimpleForms();
  confirmNewsletterFromLink(); // sem await: a página não espera a confirmação para ligar os botões

  $('#pet-size').addEventListener('change', (event) => {
    state.petSize = event.target.value;
    loadPets();
  });
  $('#pet-age').addEventListener('change', (event) => {
    state.petAge = event.target.value;
    loadPets();
  });
  $('#pet-city').addEventListener('input', debounce((event) => {
    state.petCity = event.target.value;
    loadPets();
  }));
  $('#pet-more').addEventListener('click', () => loadPets({ append: true }));
  $('#report-search').addEventListener('input', debounce((event) => {
    state.reportQuery = event.target.value;
    loadReports();
  }));
  $('#wiki-search').addEventListener('input', debounce((event) => {
    state.wikiQuery = event.target.value;
    loadWiki();
  }));
  $('#report-more').addEventListener('click', () => loadReports({ append: true }));
  $('#wiki-more').addEventListener('click', () => loadWiki({ append: true }));
  $('#testimonial-more').addEventListener('click', () => {
    state.testimonialsShown += 6;
    renderTestimonials();
  });

  // As listas não esperam a configuração: se /api/config demorar ou falhar, os cards carregam mesmo assim.
  // A estatística espera a configuração, porque o texto usa a cidade dela.
  const configReady = loadConfig();
  const results = await Promise.allSettled([configReady.then(loadStats), loadPets(), loadReports(), loadWiki(), loadTestimonials()]);
  for (const result of results) {
    if (result.status === 'rejected') console.error('[home] falha ao carregar uma seção:', result.reason);
  }
}

start();
