if (window.matchMedia && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  for (const surface of document.querySelectorAll('main, .input-wrap, #job, #formats')) {
    surface.dataset.glass = 'panel';
  }
  for (const button of document.querySelectorAll('button:not(nav button, .quality-box button)')) {
    button.dataset.glass = 'button';
  }

  document.addEventListener('pointerdown', (event) => {
    const button = event.target.closest('button:not(:disabled), .switch label');
    if (!button || event.button !== 0) return;
    const rect = button.getBoundingClientRect();
    const wave = document.createElement('span');
    wave.className = 'wave';
    wave.style.left = event.clientX - rect.left + 'px';
    wave.style.top = event.clientY - rect.top + 'px';
    button.append(wave);
    wave.animate(
      [
        { transform: 'scale(0)', opacity: 0.85 },
        { transform: 'scale(1)', opacity: 0 },
      ],
      { duration: 670, easing: 'cubic-bezier(.15,.55,.3,1)' },
    ).onfinish = () => wave.remove();
  });
  const { auto } = await import('../vendor/glass/liquid-glass.mjs');
  auto();
}
