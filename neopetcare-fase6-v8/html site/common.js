// Funções compartilhadas pela home (script.js) e pelo painel (admin.js).
// Nada aqui usa innerHTML com texto de visitantes: tudo entra no DOM como texto, o que evita injeção de HTML.

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Uma requisição que não responde nunca deixa a tela esperando para sempre: depois do limite, vira erro comum.
const API_TIMEOUT_GET_MS = 15_000;
const API_TIMEOUT_WRITE_MS = 60_000;

export async function api(method, path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), method === 'GET' ? API_TIMEOUT_GET_MS : API_TIMEOUT_WRITE_MS);
  let response;
  try {
    response = await fetch(path, {
      method,
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' || method === 'DELETE' || body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: controller.signal
    });
  } catch (error) {
    clearTimeout(timer);
    if (error?.name === 'AbortError') throw new ApiError(0, 'O servidor demorou para responder. Tente de novo em instantes.');
    throw new ApiError(0, 'Não foi possível falar com o servidor. Confira sua internet e tente de novo.');
  }
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) {
    const fallback = response.status >= 500 ? 'O servidor está com problemas agora. Tente de novo em instantes.' : 'Não foi possível concluir. Tente de novo.';
    throw new ApiError(response.status, (data && data.error) || fallback);
  }
  return data;
}

// --- DOM -------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg';

export function icon(name, className = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', `icon ${className}`.trim());
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

// h('div', { class: 'x', onclick: fn }, 'texto', outroNo) → elemento. Filhos string viram texto puro.
export function h(tag, attrs = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') element.addEventListener(key.slice(2), value);
    else if (key === 'class') element.className = value;
    else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, value);
  }
  append(element, children);
  return element;
}

function append(parent, children) {
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    parent.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(element) {
  element.replaceChildren();
  return element;
}

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

// --- Formatação ------------------------------------------------------------------

export function formatBRL(cents) {
  return (Number(cents) / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// '5538999991111' → '(38) 99999-1111'
export function formatPhone(digits) {
  const value = String(digits || '').replace(/\D/g, '');
  const local = value.startsWith('55') && value.length >= 12 ? value.slice(2) : value;
  if (local.length === 11) return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  if (local.length === 10) return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  return String(digits || '');
}

export function whatsappLink(digits, text) {
  const number = String(digits || '').replace(/\D/g, '');
  return `https://wa.me/${number}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
}

const DAY_MS = 86_400_000;

// Aceita 'YYYY-MM-DD' (dia, sem hora) ou um instante ISO completo.
export function timeAgo(value) {
  if (!value) return '';
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = dayOnly ? new Date(`${value}T12:00:00`) : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  if (dayOnly || now - date >= DAY_MS) {
    const start = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const days = Math.round((start(now) - start(date)) / DAY_MS);
    if (days <= 0) return 'hoje';
    if (days === 1) return 'ontem';
    if (days < 30) return `há ${days} dias`;
    const months = Math.floor(days / 30);
    if (months < 12) return months === 1 ? 'há 1 mês' : `há ${months} meses`;
    const years = Math.floor(days / 365);
    return years === 1 ? 'há 1 ano' : `há ${years} anos`;
  }
  const minutes = Math.max(1, Math.round((now - date) / 60_000));
  if (minutes < 60) return minutes === 1 ? 'há 1 minuto' : `há ${minutes} minutos`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? 'há 1 hora' : `há ${hours} horas`;
}

export function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

export function todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export const PET_LABELS = {
  species(pet) {
    const female = pet.sex === 'femea';
    if (pet.species === 'cao') return female ? 'Cadela' : 'Cão';
    if (pet.species === 'gato') return female ? 'Gata' : 'Gato';
    return 'Outro animal';
  },
  size: { pequeno: 'Porte pequeno', medio: 'Porte médio', grande: 'Porte grande' },
  status: { disponivel: 'Disponível', reservado: 'Reservado', adotado: 'Adotado', oculto: 'Oculto' }
};

// --- Avisos ----------------------------------------------------------------------

let toastTimer;
export function toast(message, kind = 'ok') {
  let region = $('#toast');
  if (!region) {
    region = h('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(region);
  }
  region.className = `toast toast-${kind} is-visible`;
  region.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => region.classList.remove('is-visible'), kind === 'error' ? 7000 : 4500);
}

// --- Janelas (<dialog> nativo: já prende o foco, fecha com Esc e deixa o resto da página inerte) ---

export function setupDialog(dialog) {
  dialog.addEventListener('click', (event) => {
    // Clique no fundo escurecido (o próprio <dialog>, fora do conteúdo) fecha.
    if (event.target === dialog) dialog.close();
  });
  for (const button of $$('[data-close]', dialog)) button.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    const opener = dialog._opener;
    dialog._opener = null;
    if (opener && document.contains(opener)) opener.focus();
  });
}

export function openDialog(dialog, opener = document.activeElement) {
  if (dialog.open) return;
  dialog._opener = opener instanceof HTMLElement ? opener : null;
  dialog.showModal();
}

// --- Formulários -----------------------------------------------------------------

// Liga um <form> a uma chamada de API. `build` monta o corpo a partir dos campos; `onSuccess` recebe a resposta.
export function bindForm(form, { endpoint, method = 'POST', build, onSuccess }) {
  const errorBox = $('.form-error', form);
  const submit = $('button[type="submit"]', form);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.busy === 'true') return;
    if (!form.reportValidity()) return;
    if (errorBox) {
      errorBox.hidden = true;
      errorBox.textContent = '';
    }
    const original = submit ? submit.textContent : '';
    form.dataset.busy = 'true';
    if (submit) {
      submit.disabled = true;
      submit.textContent = 'Enviando…';
    }
    try {
      const data = await api(typeof method === 'function' ? method() : method, typeof endpoint === 'function' ? endpoint() : endpoint, await build(new FormData(form), form));
      await onSuccess(data, form);
    } catch (error) {
      const message = error instanceof ApiError ? error.message : 'Algo deu errado. Tente de novo.';
      if (errorBox) {
        errorBox.textContent = message;
        errorBox.hidden = false;
        errorBox.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      } else {
        toast(message, 'error');
      }
    } finally {
      form.dataset.busy = 'false';
      if (submit) {
        submit.disabled = false;
        submit.textContent = original;
      }
    }
  });
}

// Máscara leve para telefone brasileiro enquanto a pessoa digita: (38) 99999-0000
export function maskPhoneInput(input) {
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, 11);
    let masked = digits;
    if (digits.length > 10) masked = `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
    else if (digits.length > 6) masked = `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
    else if (digits.length > 2) masked = `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
    else if (digits.length > 0) masked = `(${digits}`;
    input.value = masked;
  });
}

// --- Imagens ---------------------------------------------------------------------

function loadBitmap(file) {
  if (typeof createImageBitmap === 'function') {
    return createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => loadWithImageElement(file));
  }
  return loadWithImageElement(file);
}

function loadWithImageElement(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Não foi possível ler esta imagem. Tente uma foto em JPG ou PNG.'));
    };
    image.src = url;
  });
}

function canvasToBlob(canvas, quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

function blobToDataUri(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Não foi possível ler a imagem.'));
    reader.readAsDataURL(blob);
  });
}

// Reduz a foto no próprio navegador (celulares tiram fotos de vários MB) e devolve um JPEG em data URI.
// Tenta qualidades cada vez menores até caber em maxBytes; se não couber, diminui as dimensões.
export async function resizeImage(file, { maxSide = 1200, maxBytes = 500_000 } = {}) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Escolha um arquivo de imagem (JPG ou PNG).');
  const bitmap = await loadBitmap(file);
  let side = maxSide;
  for (let round = 0; round < 4; round += 1) {
    const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.85, 0.75, 0.65, 0.55, 0.45]) {
      const blob = await canvasToBlob(canvas, quality);
      if (blob && blob.size <= maxBytes) return blobToDataUri(blob);
    }
    side = Math.round(side * 0.75);
  }
  throw new Error('Esta foto é pesada demais mesmo depois de reduzida. Escolha outra.');
}
