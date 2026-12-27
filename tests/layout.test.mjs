import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');

function check(file, relativeTo = 'manifest.json') {
  const path = resolve(root, dirname(relativeTo), file);
  assert.ok(path.startsWith(root), file);
  assert.ok(statSync(path).isFile(), relativeTo + ' → ' + file);
}

test('точки входа Chrome, скрытый документ и воркеры доступны', () => {
  const manifest = JSON.parse(read('manifest.json'));
  check(manifest.background.service_worker);
  check(manifest.action.default_popup);
  for (const icon of [...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)]) check(icon);
  for (const page of ['youtube', 'rutube', 'folder']) check('frontend/' + page + '.html');

  const [, page] = read('backend/background.go').match(/"url":\s*"([^"]+\.html)"/);
  check(page);
  const workers = [...read('backend/workers.go').matchAll(/makeJS\("Worker", "([^"]+)"/g)];
  assert.equal(workers.length, 2);
  for (const [, worker] of workers) check(worker, page);
});

test('локальные импорты, стили, изображения и модули Wasm доступны', () => {
  for (const folder of ['frontend', 'extension']) {
    for (const entry of readdirSync(join(root, folder), { recursive: true })) {
      const file = join(folder, entry);
      if (!/\.(js|html|css)$/.test(file)) continue;
      const pattern = file.endsWith('.html') ? /(?:src|href)="([^"]+)"/g
        : file.endsWith('.css') ? /url\(([^)]+)\)/g
        : /['"](\.{1,2}\/[^'"]+\.(?:m?js|wasm))['"]/g;
      for (const [, target] of read(file).matchAll(pattern)) check(target, file);
    }
  }
});
