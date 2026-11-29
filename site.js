const views = document.querySelectorAll('[data-view]');
views.forEach(button => button.addEventListener('click', () => {
  views.forEach(item => {
    const selected = item === button;
    item.setAttribute('aria-pressed', String(selected));
    document.getElementById(item.dataset.view).hidden = !selected;
  });
}));
