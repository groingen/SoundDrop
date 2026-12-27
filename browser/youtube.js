const mediaTabs = new Map();

export async function closeVideoTab(message) {
  const id = mediaTabs.get(message.videoId);
  mediaTabs.delete(message.videoId);
  if (id) await chrome.tabs.remove(id).catch(() => {});
  return { ok: true };
}

export async function requestVideoRange(message) {
  if (
    typeof message.videoId !== 'string' ||
    !/^[A-Za-z0-9_-]{11}$/.test(message.videoId) ||
    typeof message.url !== 'string' ||
    typeof message.range !== 'string' ||
    !/^bytes=\d+-\d+$/.test(message.range)
  )
    throw new Error('Неверный запрос фрагмента YouTube.');
  const u = new URL(message.url);
  if (
    u.protocol !== 'https:' ||
    u.port ||
    u.username ||
    u.password ||
    !(u.hostname === 'googlevideo.com' || u.hostname.endsWith('.googlevideo.com'))
  )
    throw new Error('Неверный сервер видео.');
  const match = /^bytes=(\d+)-(\d+)$/.exec(message.range),
    length = Number(match[2]) - Number(match[1]) + 1;
  if (length < 1 || length > 1048576) throw new Error('Слишком большой фрагмент видео.');
  let id = mediaTabs.get(message.videoId);
  if (id) {
    try {
      await chrome.tabs.get(id);
    } catch {
      mediaTabs.delete(message.videoId);
      id = null;
    }
  }
  if (!id) {
    const tab = await chrome.tabs.create({
      url: `https://www.youtube.com/watch?v=${message.videoId}`,
      active: false,
    });
    id = tab.id;
    mediaTabs.set(message.videoId, id);
  }
  for (let n = 0; n < 50; n++) {
    const tab = await chrome.tabs.get(id);
    if (tab.status === 'complete') break;
    if (n === 49) throw new Error('Страница YouTube не загрузилась.');
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  const [response] = await chrome.scripting.executeScript({
    target: { tabId: id },
    world: 'MAIN',
    func: async (url, range) => {
      const r = await fetch(url, { headers: { Range: range }, credentials: 'omit' });
      if (!r.ok) return { status: r.status };
      const bytes = new Uint8Array(await r.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16384)
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
      return { status: r.status, data: btoa(binary) };
    },
    args: [message.url, message.range],
  });
  return { ok: true, ...response.result };
}

export async function requestPlayer(message) {
  // One fixed endpoint and only the ID from the user's active request.
  if (
    typeof message.videoId !== 'string' ||
    !/^[A-Za-z0-9_-]{11}$/.test(message.videoId) ||
    typeof message.body !== 'string' ||
    message.body.length > 60000
  )
    throw new Error('Неверный запрос к YouTube.');
  let parsed;
  try {
    parsed = JSON.parse(message.body);
  } catch {
    throw new Error('Некорректные данные YouTube.');
  }
  if (parsed.videoId !== message.videoId)
    throw new Error('Видео в запросе не совпадает со ссылкой.');
  const tab = await chrome.tabs.create({
    url: `https://www.youtube.com/watch?v=${message.videoId}`,
    active: false,
  });
  try {
    for (let attempt = 0; attempt < 50; attempt++) {
      const current = await chrome.tabs.get(tab.id);
      if (current.status === 'complete') break;
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (attempt === 49) throw new Error('Страница YouTube долго не загружается.');
    }
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: async (body, headers) => {
        const clean = {};
        for (const [name, value] of Object.entries(headers))
          if (
            [
              'content-type',
              'x-youtube-client-name',
              'x-youtube-client-version',
              'x-goog-visitor-id',
            ].includes(name.toLowerCase())
          )
            clean[name] = value;
        const data = JSON.parse(body),
          siteContext = window.ytcfg?.get('INNERTUBE_CONTEXT');
        if (siteContext?.client && data.context?.client) {
          data.context = {
            ...siteContext,
            client: {
              ...siteContext.client,
              ...data.context.client,
              visitorData: siteContext.client.visitorData,
            },
          };
          delete data.context.client.browserName;
          delete data.context.client.browserVersion;
          const visitor = siteContext.client.visitorData;
          if (visitor) clean['x-goog-visitor-id'] = visitor;
        }
        const r = await fetch('/youtubei/v1/player?prettyPrint=false&alt=json', {
          method: 'POST',
          headers: clean,
          body: JSON.stringify(data),
          credentials: 'same-origin',
        });
        return { status: r.status, body: await r.text() };
      },
      args: [message.body, message.headers || {}],
    });
    if (!result?.result) throw new Error('YouTube не ответил из вкладки.');
    return { ok: true, ...result.result };
  } finally {
    await chrome.tabs.remove(tab.id).catch(() => {});
  }
}
