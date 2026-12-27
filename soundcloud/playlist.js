import { call } from '../bridge.js';

export const parsePlaylist = (text, base) => call('playlist', text, base);
