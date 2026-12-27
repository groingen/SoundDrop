const permission = { mode: 'readwrite' };

export async function folderSetting(handle) {
  if (!globalThis.indexedDB) return null;
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open('sounddrop-files', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('settings');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const writing = handle !== undefined;
      const tx = db.transaction('settings', writing ? 'readwrite' : 'readonly');
      const store = tx.objectStore('settings');
      const request = writing
        ? handle === null
          ? store.delete('folder')
          : store.put(handle, 'folder')
        : store.get('folder');
      tx.oncomplete = () => resolve(request.result ?? null);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function writableFolder() {
  const folder = await folderSetting();
  if (folder && (await folder.queryPermission(permission)) !== 'granted') {
    throw new Error('Chrome просит снова разрешить запись. Открой «Папка сохранения» в SoundDrop.');
  }
  return folder;
}

// Never overwrite an existing track. The SoundCloud queue is serial.

export async function writeTrack(root, relativePath, blob, signal) {
  const parts = relativePath.split('/');
  const filename = parts.pop();
  const directory = parts.length ? await root.getDirectoryHandle(parts[0], { create: true }) : root;
  const name = await availableName(directory, filename, signal);
  const file = await directory.getFileHandle(name, { create: true });
  try {
    const writer = await file.createWritable();
    const abort = () => writer.abort(signal.reason).catch(() => {});
    signal.addEventListener('abort', abort, { once: true });
    try {
      signal.throwIfAborted();
      await writer.write(blob);
      signal.throwIfAborted();
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  } catch (error) {
    await directory.removeEntry(name).catch(() => {});
    throw error;
  }
  return [...parts, name].join('/');
}

async function availableName(directory, filename, signal) {
  const dot = filename.lastIndexOf('.');
  let name = filename;
  for (let suffix = 1; ; suffix++) {
    signal.throwIfAborted();
    try {
      await directory.getFileHandle(name);
    } catch (error) {
      if (error.name === 'NotFoundError') break;
      if (error.name !== 'TypeMismatchError') throw error;
    }
    name = `${filename.slice(0, dot)} (${suffix})${filename.slice(dot)}`;
  }
  return name;
}
