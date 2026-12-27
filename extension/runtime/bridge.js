import './wasm_exec.js';

// В тестах модуль читается с диска. В Chrome он входит в пакет расширения.
async function start() {
  const file = new URL('./sounddrop.wasm', import.meta.url);
  const bytes = file.protocol === 'file:'
    ? globalThis.process.getBuiltinModule('fs').readFileSync(file)
    : await (await fetch(file)).arrayBuffer();
  const go = new Go();
  const { instance } = await WebAssembly.instantiate(bytes, go.importObject);
  // run остаётся активным, пока страница пользуется функциями Go.
  go.run(instance).catch(console.error);
  if (!globalThis.soundDrop) throw new Error('Не удалось запустить SoundDrop.');
}
export const ready = start();

export function call(name, ...args) {
  const result = globalThis.soundDrop[name](...args);
  if (result instanceof Error) throw result;
  return result;
}
