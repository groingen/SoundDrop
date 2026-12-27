// Chrome сериализует эти функции и выполняет их в контексте страницы.
export async function range(url, range) {
  if (location.origin !== 'https://www.youtube.com') throw Error('Вкладка YouTube изменилась.');
  const r = await fetch(url, { headers: { Range: range }, credentials: 'omit' });
  if (!r.ok) return { status: r.status };
  const bytes = new Uint8Array(await r.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16384)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return { status: r.status, data: btoa(binary) };
}

export async function player(body, headers) {
  if (location.origin !== 'https://www.youtube.com') throw Error('Вкладка YouTube изменилась.');
  const clean = {};
  for (const [name, value] of Object.entries(headers || {}))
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
}

