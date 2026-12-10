// Menu do celular nas páginas internas (Sobre, Contato, Privacidade).
// A home tem a sua própria versão em script.js; aqui só abrimos e fechamos o menu.
const toggle = document.querySelector('.menu-toggle');
const nav = document.querySelector('#main-nav');
if (toggle && nav) {
  const setOpen = (open) => {
    nav.classList.toggle('is-open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
    // Três barras quando fechado, ✕ quando aberto (os dois símbolos já estão no sprite da página).
    toggle.querySelector('use')?.setAttribute('href', open ? '#i-close' : '#i-menu');
  };
  toggle.addEventListener('click', () => setOpen(!nav.classList.contains('is-open')));
  nav.addEventListener('click', (event) => {
    if (event.target.closest('a')) setOpen(false);
  });
}
