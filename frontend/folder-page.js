import { folderSetting } from '../extension/api/files.js';

const message = document.querySelector('#folder-message');
const choose = document.querySelector('#choose');
const restore = document.querySelector('#restore');
const reset = document.querySelector('#reset');
const permission = { mode: 'readwrite' };
let folder = null;

async function display() {
  const allowed = folder && (await folder.queryPermission(permission)) === 'granted';
  message.textContent = folder
    ? allowed
      ? `Музыка сохраняется в «${folder.name}».`
      : `Подтверди доступ к «${folder.name}».`
    : 'Сейчас музыка сохраняется в папку SoundDrop внутри загрузок Chrome.';
  restore.hidden = !folder || allowed;
  reset.hidden = !folder;
}

function onError(error) {
  if (error.name !== 'AbortError')
    message.textContent = 'Не удалось получить доступ к папке. Попробуй выбрать её ещё раз.';
}

choose.onclick = async () => {
  try {
    const selected = await showDirectoryPicker({
      id: 'sounddrop-music',
      mode: 'readwrite',
      startIn: folder || 'downloads',
    });
    await folderSetting(selected);
    folder = selected;
    await display();
  } catch (error) {
    onError(error);
  }
};
restore.onclick = async () => {
  try {
    await folder.requestPermission(permission);
    await display();
  } catch (error) {
    onError(error);
  }
};
reset.onclick = async () => {
  try {
    await folderSetting(null);
    folder = null;
    await display();
  } catch (error) {
    onError(error);
  }
};
try {
  folder = await folderSetting();
  await display();
} catch (error) {
  onError(error);
}
