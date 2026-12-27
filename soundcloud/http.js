import { call } from '../bridge.js';

export const errorMessage = error => call('errorMessage', error);
export async function request(url, options = {}) {
  const response = await call('request', url, options);
  const text = () => new TextDecoder().decode(response.bytes);
  return { ...response, text, json: () => JSON.parse(text()) };
}
