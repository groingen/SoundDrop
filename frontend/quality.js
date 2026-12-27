// Кнопка хранит ключ выбранного потока. Раскрытый список занимает её место в карточке.
export function setupQuality() {
  const button = document.getElementById('quality');
  const box = button.parentElement;
  const list = document.getElementById('quality-list');
  const caption = button.querySelector('span');

  function expand(open) {
    button.setAttribute('aria-expanded', String(open));
    list.hidden = !open;
    if (open) {
      const current = list.querySelector('[aria-pressed=true]');
      current?.focus({ preventScroll: true });
      current?.scrollIntoView({ block: 'nearest' });
    }
  }

  function select(row) {
    button.value = row.value;
    caption.textContent = row.textContent;
    for (const item of list.children) item.setAttribute('aria-pressed', String(item === row));
    expand(false);
  }

  button.onclick = () => expand(list.hidden);
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      expand(false);
      button.focus();
      return;
    }
    const rows = [...list.querySelectorAll('button:enabled')];
    const index = rows.indexOf(document.activeElement);
    const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: rows.length - 1 }[
      event.key
    ];
    if (next === undefined) return;
    event.preventDefault();
    if (list.hidden) expand(true);
    else rows[(next + rows.length) % rows.length]?.focus();
  });
  box.addEventListener('focusout', (event) => {
    if (!box.contains(event.relatedTarget)) expand(false);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!box.contains(event.target)) expand(false);
  });

  return function showOptions(options) {
    list.replaceChildren();
    for (const option of options) {
      const row = document.createElement('button');
      row.type = 'button';
      row.value = option.key;
      row.disabled = !!(option.tooLarge || option.playerOnly);
      row.textContent =
        option.label +
        (option.playerOnly ? ' · Только в плеере' : option.tooLarge ? ' — больше 3 ГБ' : '');
      row.onclick = () => {
        select(row);
        button.focus({ preventScroll: true });
        button.dispatchEvent(new Event('change'));
      };
      list.append(row);
    }
    const enabled = [...list.querySelectorAll('button:enabled')];
    select(
      enabled.find((row) => /^480p\b/.test(row.textContent)) ||
        enabled[0] ||
        list.firstElementChild,
    );
    return enabled.length > 0;
  };
}
