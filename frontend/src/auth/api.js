/* One fetch wrapper for the platform API.
   The session is an HttpOnly cookie set by the backend, so nothing is added for it;
   the bank the user acts for travels as X-Client-Id. Throws an Error with .status
   and the server's `detail` so pages can show it. */
const CLIENT_KEY = 'pf-fincrime-client';

export const activeClient = {
    get: () => { try { return localStorage.getItem(CLIENT_KEY) || ''; } catch { return ''; } },
    set: v => { try { v ? localStorage.setItem(CLIENT_KEY, v) : localStorage.removeItem(CLIENT_KEY); } catch { /* ignore */ } },
};

export async function api(path, { method = 'GET', body, clientId } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    const c = clientId || activeClient.get();
    if (c) headers['X-Client-Id'] = c;
    const res = await fetch(path, { method, headers, credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
    let data = null;
    try { data = await res.json(); } catch { /* no body */ }
    if (!res.ok) {
        const err = new Error((data && data.detail) || (res.status >= 500 ? 'The server did not answer (it may be restarting). Nothing was saved: try again in a moment.' : `${res.status} ${res.statusText}`));
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data;
}
