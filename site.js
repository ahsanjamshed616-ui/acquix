const views = document.querySelectorAll('[data-view]');
views.forEach(button => button.addEventListener('click', () => {
  views.forEach(item => {
    const selected = item === button;
    item.setAttribute('aria-pressed', String(selected));
    document.getElementById(item.dataset.view).hidden = !selected;
  });
}));

for (const form of document.querySelectorAll('.chat-form')) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const submit = form.querySelector('button[type="submit"]');
    const status = form.querySelector('.form-result');
    if (submit.disabled) return;
    submit.disabled = true;
    status.textContent = 'Sending your request…';
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 15000);
    try {
      const endpoint = new URL(form.action);
      endpoint.pathname = '/ajax' + endpoint.pathname;
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new FormData(form),
        signal: timeout.signal
      });
      const result = await response.json();
      if (!response.ok || String(result.success) !== 'true') {
        throw new Error('Request was not accepted');
      }
      form.reset();
      status.textContent = 'Thanks. We received your request and will be in touch by email.';
    } catch {
      const direct = document.createElement('a');
      direct.href = 'mailto:ahsan@acquix.co?subject=Acquix%20website%20chat%20request';
      direct.textContent = 'Email Ahsan directly';
      status.replaceChildren('We couldn’t confirm delivery. ', direct, ' or try again.');
    } finally {
      clearTimeout(timer);
      submit.disabled = false;
    }
  });
}
