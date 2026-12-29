import test from 'node:test';
import assert from 'node:assert/strict';
import { createKoleo, matchStations, icBrandIds, koleoUrl } from '../www/koleo.js';

const memory = () => {
  const data = new Map();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
};
const reply = (status, body) => new Response(JSON.stringify(body), { status });

test('stacje: polskie znaki, dokładna przed popularniejszą', () => {
  const stations = [{ name_slug: 'lodz-kaliska', hits: 9 }, { name_slug: 'lodz', hits: 1 }, { name_slug: 'konin', hits: 5 }];
  assert.deepEqual(matchStations(stations, 'Łódź').map((s) => s.name_slug), ['lodz', 'lodz-kaliska']);
  assert.deepEqual(matchStations(stations, '  '), []);
});

test('marki tylko PKP Intercity', () => {
  const carriers = [{ id: 3, short_name: 'IC' }, { id: 4, short_name: 'KM' }];
  assert.deepEqual(icBrandIds([{ id: 28, carrier_id: 3 }, { id: 9, carrier_id: 4 }], carriers), [28]);
});

test('logowanie zapisuje tylko tokeny, 401 odświeża je raz', async () => {
  const store = memory();
  let refreshes = 0;
  const koleo = createKoleo({ store, fetch: async (url, { body, headers }) => {
    if (url.endsWith('/oauth/token')) {
      const grant = JSON.parse(body).grant_type;
      if (grant === 'refresh_token') refreshes++;
      return reply(200, grant === 'password' ? { access_token: 'old', refresh_token: 'r' } : { access_token: 'new' });
    }
    return headers.Authorization === 'Bearer new' ? reply(200, { ok: true }) : reply(401, {});
  } });
  await koleo.login('a@b.pl', 'tajne');
  assert.ok(!store.data.get('session').includes('tajne'));
  assert.deepEqual(await Promise.all([koleo.user(), koleo.user()]), [{ ok: true }, { ok: true }]);
  assert.equal(refreshes, 1);
  assert.equal(JSON.parse(store.data.get('session')).refreshToken, 'r');
});

test('sesję kasuje tylko invalid_grant', async () => {
  for (const [status, error, kept] of [[400, 'invalid_grant', false], [503, 'oops', true]]) {
    const store = memory();
    store.setItem('session', JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: 1 }));
    const koleo = createKoleo({ store, fetch: async () => reply(status, { error }) });
    await assert.rejects(koleo.user());
    assert.equal(koleo.loggedIn, kept);
  }
});

test('link do Koleo: data DD-MM-RRRR i godzina z czasu polskiego', () => {
  assert.equal(koleoUrl('konin', 'kutno', '2026-01-05T06:08:00+01:00'),
    'https://koleo.pl/rozklad-pkp/konin/kutno/05-01-2026_06:08/all/all');
});

test('haki: nowszy token z tła zamiast odświeżania, odświeżenie zgłaszane raz', async () => {
  let posts = 0;
  let announced = 0;
  const make = (beforeRenew) => {
    const store = memory();
    store.setItem('session', JSON.stringify({ accessToken: 'a', refreshToken: 'r', expiresAt: 1 }));
    const koleo = createKoleo({ store, beforeRenew: () => beforeRenew(koleo), onSession: () => announced++,
      fetch: async (url) => {
        if (url.endsWith('/oauth/token')) { posts++; return reply(200, { access_token: 'n', refresh_token: 'r2', expires_in: 3600 }); }
        return reply(200, {});
      } });
    return koleo;
  };
  await make(async (k) => k.adopt({ accessToken: 'b', refreshToken: 'x', expiresAt: Date.now() + 3600_000 })).user();
  assert.deepEqual([posts, announced], [0, 0]);
  await make(async () => { throw new Error('brak tła'); }).user();
  assert.deepEqual([posts, announced], [1, 1]);
});

test('w trasie: kolejne strony, tylko jadące, limit stron', async () => {
  const at = (h) => `2030-01-01T${h}:00:00+01:00`;
  const train = (uuid, dep, arr) => ({ uuid, departure: at(dep), arrival: at(arr) });
  const pages = [[train('stary', '05', '07'), train('jedzie', '09', '13')], [train('jedzie2', '10', '14'), train('przyszły', '13', '15')]];
  let calls = 0;
  const koleo = createKoleo({ store: memory(), fetch: async () => reply(200, []) });
  koleo.search = async () => pages[calls++] ?? [];
  const found = await koleo.underway(1, 2, '2030-01-01T00:00:00', Date.parse(at('12')));
  assert.deepEqual(found.map((c) => c.uuid), ['jedzie', 'jedzie2']);
  assert.equal(calls, 2);
  calls = 0;
  koleo.search = async () => { calls++; return [train('x', '05', '13')]; };
  assert.equal((await koleo.underway(1, 2, '2030-01-01T00:00:00', Date.parse(at('12')))).length, 1);
  assert.equal(calls, 6);
});
