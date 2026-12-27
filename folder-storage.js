import { call, ready } from './bridge.js';

export async function folderSetting(handle) {
  await ready;
  return call('folderSetting', handle);
}
export const writableFolder = () => call('folder', folderSetting);
export const writeTrack = (...args) => call('writeTrack', ...args);
