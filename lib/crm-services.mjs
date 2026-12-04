export class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const fail = (status, message) => { throw new Problem(status, message); };
export function env(key) {
  return process.env[key] || fail(503, 'This service is awaiting configuration. Contact Acquix for access.');
}
async function timedFetch(url, options) {
  try {
    return await fetch(url, {...options, signal: AbortSignal.timeout(9000), cache: 'no-store'});
  } catch {
    fail(503, 'The service is temporarily unavailable. Please try again.');
  }
}
export async function supa(path, {method='GET', body, token, publicKey=false, prefer}={}) {
  const key = env(publicKey ? 'SUPABASE_ANON_KEY' : 'SUPABASE_SERVICE_ROLE_KEY');
  const root = env('SUPABASE_URL').replace(/\/$/, '');
  const headers = {apikey:key, 'Content-Type':'application/json'};
  if (token || key.startsWith('eyJ')) headers.Authorization = 'Bearer ' + (token || key);
  if (prefer) headers.Prefer = prefer;
  const res = await timedFetch(root + path, {method, headers, body:body === undefined ? undefined : JSON.stringify(body)});
  if (!res.ok) {
    if (res.status === 429) fail(429, 'Too many requests. Please try again later.');
    if (path.includes('/token?') || path === '/auth/v1/user' && method==='GET') fail(401, 'Check your client ID and password or sign in again.');
    if (res.status===409) fail(409, 'This ID or campaign is already assigned.');
    if (res.status===422 && path.startsWith('/auth/')) fail(422, 'Check the email and password. The address may already have an account.');
    fail(503, 'The portal could not complete the request. Check the connection and try again.');
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}
export const rest = (path, opts) => supa('/rest/v1/' + path, opts);
export const rpc = (name, body) => rest('rpc/'+name,{method:'POST',body});
export const eq = value => 'eq.' + encodeURIComponent(value);
export async function smart(path,body) {
  const url = new URL('https://server.smartlead.ai/api/v1/'+path);
  url.searchParams.set('api_key',env('SMARTLEAD_API_KEY'));
  const response = await timedFetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if (!response.ok) fail(response.status===429 ? 429 : 503,'Smartlead could not refresh this campaign. The last saved figures are still available.');
  return response.json();
}
