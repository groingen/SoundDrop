const send = (message) => chrome.runtime.sendMessage(message);
let pendingSave = null;

export function confirmSave(message) {
  if (pendingSave?.url === message.url) pendingSave.resolve(message);
}
// Wait for Chrome to finish each file before advancing the queue or releasing its Blob.

export async function save(blob, filename, saveAs, signal, publish) {
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  let id;
  const complete = new Promise((resolve, reject) => {
    pendingSave = { url, resolve, reject };
  });
  // Attach immediately, including while a Save As dialog is open.
  complete.catch(() => {});
  const stop = () => {
    if (Number.isInteger(id)) send({ type: 'CANCEL_DOWNLOAD', id }).catch(() => {});
    pendingSave?.reject(signal.reason);
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await send({ type: 'SAVE', url, filename, saveAs });
    if (!result?.ok) throw new Error(result?.error || 'Не удалось сохранить файл.');
    id = result.id;
    if (signal.aborted) {
      send({ type: 'CANCEL_DOWNLOAD', id }).catch(() => {});
      signal.throwIfAborted();
    }
    await publish({ downloadId: id });
    const saved = await complete;
    if (saved.state !== 'complete') {
      if (saved.error === 'USER_CANCELED')
        throw new DOMException('Сохранение отменено.', 'AbortError');
      throw new Error(`Chrome не сохранил файл: ${saved.error || 'загрузка прервана'}.`);
    }
    return id;
  } finally {
    signal.removeEventListener('abort', stop);
    URL.revokeObjectURL(url);
    pendingSave = null;
  }
}
