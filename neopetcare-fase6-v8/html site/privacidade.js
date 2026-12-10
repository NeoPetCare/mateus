// Página de Privacidade: o único formulário dela é o de sair da newsletter.
import { bindForm, $ } from './common.js';

const form = $('#newsletter-sair-form');
if (form) {
  bindForm(form, {
    endpoint: '/api/newsletter/sair',
    build: (data) => ({ email: data.get('email') }),
    onSuccess: () => {
      form.reset();
      const ok = $('.form-success', form);
      ok.textContent = 'Pronto. Se o e-mail estava na lista, ele foi removido.';
      ok.hidden = false;
    }
  });
}
