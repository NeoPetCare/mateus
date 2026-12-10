// Alto contraste para pessoas com baixa visão. O botão fica no cabeçalho de todas as páginas públicas.
// Este arquivo é carregado no <head>, sem defer, para a preferência valer já no primeiro desenho da página.
// A escolha fica guardada só neste navegador (localStorage), para continuar nas outras páginas.
const KEY = 'neopetcare-contraste';
const root = document.documentElement;
let on = false;

try {
  on = window.localStorage.getItem(KEY) === 'alto';
} catch {
  // Sem armazenamento (navegação privada ou bloqueado): o modo vale só nesta página.
}

const apply = (active) => {
  if (active) root.dataset.contraste = 'alto';
  else delete root.dataset.contraste;
  for (const button of document.querySelectorAll('[data-contrast-toggle]')) {
    button.setAttribute('aria-pressed', String(active));
  }
};

const save = (active) => {
  try {
    window.localStorage.setItem(KEY, active ? 'alto' : 'padrao');
  } catch {
    // Sem armazenamento, a escolha não fica salva, mas o modo continua ligado nesta página.
  }
};

apply(on);

document.addEventListener('DOMContentLoaded', () => {
  apply(on);
  for (const button of document.querySelectorAll('[data-contrast-toggle]')) {
    button.addEventListener('click', () => {
      on = !on;
      save(on);
      apply(on);
    });
  }
});
