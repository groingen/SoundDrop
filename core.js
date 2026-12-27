import { ready } from './bridge.js';
await ready;
// Общая точка импорта для расширения и исходных тестов.
export * from './shared/paths.js';
export * from './soundcloud/links.js';
export * from './soundcloud/http.js';
export * from './soundcloud/catalog.js';
export * from './soundcloud/playlist.js';
export * from './soundcloud/audio.js';
