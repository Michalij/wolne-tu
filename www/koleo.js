// Klient nieoficjalnego API Koleo, na podstawie kolej-mcp (MIT, (c) 2026 Rei-x), patrz LICENSE-kolej-mcp.txt.
const BASE = 'https://api.koleo.pl/v2/main';
const CLIENT_ID = '83a8978d16b584621b9f9b2f7662a441f51ac39133d4441f34f08d0c79ad5042';
const TIMEOUT = 20_000;

export class ApiError extends Error {
  constructor(status, body) {
    const msg = body?.error_description ?? body?.message ?? body?.error
      ?? (typeof body === 'string' ? body : JSON.stringify(body) ?? '');
    super(`HTTP ${status}: ${String(msg).slice(0, 150)}`);
    this.status = status;
    this.body = body;
  }
}

export const slugify = (name) =>
  name.trim().toLowerCase().replaceAll('ł', 'l').normalize('NFD')
    .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export const matchStations = (stations, query, limit = 8) => {
  const slug = slugify(query);
  if (!slug) return [];
  const rank = (s) => (s.name_slug === slug ? 1 : 0);
  return stations.filter((s) => s.name_slug.startsWith(slug))
    .sort((a, b) => rank(b) - rank(a) || b.hits - a.hits).slice(0, limit);
};

export const icBrandIds = (brands, carriers) => {
  const ic = new Set(carriers.filter((c) => c.short_name === 'IC').map((c) => c.id));
  return brands.filter((b) => ic.has(b.carrier_id)).map((b) => b.id);
};

/** Strona rozkładu w koleo.pl; `departure` to czas polski z API (`RRRR-MM-DDTgg:mm…`). */
export const koleoUrl = (fromSlug, toSlug, departure) =>
  `https://koleo.pl/rozklad-pkp/${fromSlug}/${toSlug}/${departure.slice(8, 10)}-${departure.slice(5, 7)}-${departure.slice(0, 4)}_${departure.slice(11, 16)}/all/all`;

/** `store` to localStorage albo coś z getItem/setItem/removeItem. Zapisuje tylko tokeny. */
export function createKoleo({ store, fetch: doFetch = (...a) => fetch(...a), onSession, beforeRenew }) {
  // Haki apki: oddaj nowy token do tła i weź stamtąd nowszy, zanim odświeżysz stary.
  let session = JSON.parse(store.getItem('session') ?? 'null');
  let renewing;
  let brandIds;

  const save = (s) => {
    session = s;
    s ? store.setItem('session', JSON.stringify(s)) : store.removeItem('session');
  };

  async function request(path, { method = 'GET', json, headers, token } = {}) {
    let timer;
    // Natywny fetch Capacitora ignoruje AbortSignal, stąd wyścig z zegarem.
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Koleo nie odpowiada (20 s).')), TIMEOUT);
    });
    try {
      const res = await Promise.race([timeout, doFetch(BASE + path, {
        method,
        headers: {
          Accept: 'application/json',
          'X-KOLEO-Version': '2',
          'X-KOLEO-Client': 'Nuxt-1',
          ...(json && { 'Content-Type': 'application/json' }),
          ...(token && { Authorization: `Bearer ${token}` }),
          ...headers,
        },
        body: json && JSON.stringify(json),
      })]);
      const text = await Promise.race([timeout, res.text()]);
      let body = text;
      try { body = JSON.parse(text); } catch {}
      if (!res.ok) throw new ApiError(res.status, body);
      if (text && typeof body === 'string') throw new ApiError(res.status, body);
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  async function token(grant) {
    const t = await request('/oauth/token', { method: 'POST', json: { ...grant, client_id: CLIENT_ID } });
    save({
      accessToken: t.access_token,
      refreshToken: t.refresh_token ?? grant.refresh_token,
      expiresAt: t.expires_in ? Date.now() + t.expires_in * 1000 : undefined,
    });
    onSession?.();
  }

  // Jedno odświeżenie naraz: refresh_token bywa jednorazowy.
  async function refresh() {
    const stale = session.refreshToken;
    await beforeRenew?.().catch(() => {});
    if (session.refreshToken !== stale && !(session.expiresAt < Date.now() + 30_000)) return;
    await token({ grant_type: 'refresh_token', refresh_token: session.refreshToken });
  }

  const renew = () => (renewing ??= refresh()
    .catch((error) => {
      if (error.body?.error === 'invalid_grant') save(null);
      throw error;
    })
    .finally(() => (renewing = undefined)));

  async function authed(path, options) {
    if (!session) throw new Error('Zaloguj się do Koleo.');
    if (session.refreshToken && session.expiresAt < Date.now() + 30_000) await renew();
    const used = session.accessToken;
    try {
      return await request(path, { ...options, token: used });
    } catch (error) {
      if (error.status !== 401 || !session?.refreshToken) throw error;
      if (session.accessToken === used) await renew();
      return request(path, { ...options, token: session.accessToken });
    }
  }

  let brands;
  const loadBrands = async () => (brands ??= await request('/brands'));

  async function findTrain(trainId, fromId, toId, after) {
    const found = await api.search(fromId, toId, after);
    const hit = found.find((c) => c.legs.some((l) => l.train_id === trainId));
    if (!hit) throw new Error('Koleo nie zwróciło jednego z odcinków trasy.');
    return hit;
  }

  const api = {
    get loggedIn() { return Boolean(session); },
    /** Przejmuje nowszy token odświeżony w tle. */
    adopt(next) { if (session && (next?.expiresAt ?? 0) > (session.expiresAt ?? 0)) save(next); },
    login: (email, password) => token({ grant_type: 'password', username: email, password }),
    async logout() {
      const old = session?.accessToken;
      save(null);
      if (old) await request('/oauth/token/revoke', { method: 'POST', token: old, json: { token: old, client_id: CLIENT_ID } });
    },
    user: () => authed('/user'),
    stations: async () => (await request('/stations'))
      .filter((s) => s.transport_mode !== 'bus')
      .map(({ id, name, name_slug, hits }) => ({ id, name, name_slug, hits })),
    /** `after`: czas w Polsce, `RRRR-MM-DDTgg:mm:ss`. Zwraca bezpośrednie pociągi PKP Intercity. */
    async search(fromId, toId, after) {
      brandIds ??= icBrandIds(await loadBrands(), await request('/carriers'));
      // Pusta lista oznaczałaby wyszukiwanie u wszystkich przewoźników.
      if (!brandIds.length) throw new Error('Koleo nie podało marek PKP Intercity.');
      return request('/eol_connections/search', {
        method: 'POST',
        headers: { 'accept-eol-response-version': '1' },
        json: { start_id: fromId, end_id: toId, departure_after: after, only_direct: true, allowed_brands: brandIds },
      });
    },
    /**
     * Pociągi będące teraz w trasie (z zapasem 2 h na opóźnienie). `after`: czas w Polsce, od którego szukać.
     * shortcut: najwyżej 6 stron wyników; na bardzo gęstej trasie cofnąć `after` mniej.
     */
    async underway(fromId, toId, after, now = Date.now()) {
      const found = new Map();
      for (let page = 0; page < 6; page++) {
        const list = await api.search(fromId, toId, after);
        for (const c of list) found.set(c.uuid, c);
        const last = list.at(-1)?.departure;
        if (!last || Date.parse(last) > now) break;
        // +1 minuta na samym czasie ściennym.
        after = new Date(Date.parse(`${last.slice(0, 19)}Z`) + 60_000).toISOString().slice(0, 19);
      }
      return [...found.values()].filter((c) => Date.parse(c.departure) <= now && Date.parse(c.arrival) > now - 2 * 3600_000);
    },
    /** Kategorie pociągów: id marki -> „IC”, „EIC”… */
    brandNames: async () => new Map((await loadBrands()).map((b) => [b.id, b.name])),
    /** Ten sam pociąg na krótszym odcinku, z numerem potrzebnym do mapy miejsc. */
    async section(trainId, fromId, toId, after) {
      const hit = await findTrain(trainId, fromId, toId, after);
      const { connection_id } = await request(`/eol_connections/${hit.uuid}/connection_id`, { method: 'PUT' });
      return { connectionId: connection_id, trainNr: hit.legs.find((l) => l.train_id === trainId).train_nr };
    },
    /** Cena z konta (z ulgami), za pasażerów zaznaczonych w Koleo. */
    async price(trainId, fromId, toId, after) {
      const { uuid } = await findTrain(trainId, fromId, toId, after);
      return authed(`/eol_connections/${uuid}/price`);
    },
    passengers: () => authed('/passengers'),
    offers: (connectionId) => authed(`/connections/${connectionId}/price?context=traveloptions`),
    placeTypes: (connectionId, tariffIds) => authed(`/nested_train_place_types/${connectionId}`, { method: 'POST', json: { tariff_ids: tariffIds } }),
    /** Tworzy prawdziwą, nieopłaconą rezerwację. */
    reserve: (connectionId, body) => authed(`/connections/${connectionId}/reservation`, { method: 'POST', json: body }),
    seatMap: (connectionId, trainNr, placeType) => authed(`/seats_availability/${connectionId}/${trainNr}/${placeType}`),
  };
  return api;
}
