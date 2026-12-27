import { youtubeURL } from '../extension/api/youtube-core.js';
import { rutubeURL } from '../extension/api/rutube.js';

const element = (id) => document.getElementById(id);
const tabs = { soundcloud: 'sc', youtube: 'yt', rutube: 'rt' };

function showTab(selected, animate = false) {
  const previous = document.querySelector('nav .selected');
  const next = element('tab-' + tabs[selected]);
  for (const [source, code] of Object.entries(tabs)) {
    const on = source === selected;
    const button = element('tab-' + code);
    element(code + '-panel').hidden = !on;
    button.classList.toggle('selected', on);
    button.classList.toggle('active', on);
    button.setAttribute('aria-pressed', String(on));
  }
  if (
    !animate ||
    previous === next ||
    !window.matchMedia ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  const panel = element(tabs[selected] + '-panel');
  const direction = next.offsetLeft > previous.offsetLeft ? 1 : -1;
  for (const node of panel.querySelectorAll('h1, form')) {
    node.getAnimations().forEach((animation) => animation.cancel());
    node.animate(
      [
        {
          opacity: 0,
          transform: 'translateX(' + direction * 32 + 'px) scale(.96)',
          filter: 'blur(6px)',
        },
        { opacity: 1, transform: 'translateX(0) scale(1)', filter: 'blur(0)' },
      ],
      {
        duration: 480,
        delay: node.tagName === 'FORM' ? 45 : 0,
        fill: 'backwards',
        easing: 'cubic-bezier(.18,.8,.2,1)',
      },
    );
  }
}

for (const [source, code] of Object.entries(tabs)) {
  element('tab-' + code).onclick = () => {
    showTab(source, true);
    chrome.storage.local.set({ sourceTab: source }).catch(() => {});
  };
}

const saved = await chrome.storage.local.get(['sourceTab', 'youtubeLastURL', 'rutubeLastURL']);
showTab(Object.hasOwn(tabs, saved.sourceTab) ? saved.sourceTab : 'soundcloud');

for (const { source, form, normalize } of [
  { source: 'youtube', form: 'yt-open', normalize: youtubeURL },
  { source: 'rutube', form: 'rt-open', normalize: rutubeURL },
]) {
  const address = element(source + '-url');
  const savedKey = source + 'LastURL';
  const error = (message) => {
    const notice = element(source + '-error');
    notice.textContent = message;
    notice.hidden = !message;
  };
  address.value = saved[savedKey] || '';
  element(source + '-current').onclick = async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      address.value = normalize(tab?.url || '');
      error('');
    } catch (failure) {
      error(failure.message);
    }
  };
  element(form).onsubmit = async (event) => {
    event.preventDefault();
    try {
      const link = normalize(address.value);
      await chrome.storage.local.set({ [savedKey]: link });
      await chrome.tabs.create({
        url: chrome.runtime.getURL('frontend/' + source + '.html') + '?url=' + encodeURIComponent(link),
      });
    } catch (failure) {
      error(failure.message);
    }
  };
}
