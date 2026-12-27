import { call } from '../bridge.js';

export const save = (...args) => call('save', ...args);
