// Formulário da página Contato. A validação e o envio usam os mesmos utilitários do resto do site.
import { bindForm, $ } from './common.js';

const form = $('#contact-form');

// Links de outras páginas podem abrir o formulário já com o assunto escolhido, como contato.html?assunto=parceria.
const preset = new URLSearchParams(window.location.search).get('assunto');
const subject = form.elements.subject;
if (preset && [...subject.options].some((option) => option.value === preset)) subject.value = preset;

bindForm(form, {
  endpoint: '/api/contact',
  build: (data) => ({
    name: data.get('name'),
    email: data.get('email'),
    subject: data.get('subject'),
    message: data.get('message'),
    website: data.get('website'),
    acceptPrivacy: data.get('acceptPrivacy') === 'on'
  }),
  onSuccess: () => {
    form.reset();
    const ok = $('.form-success', form);
    ok.hidden = false;
    ok.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
});
