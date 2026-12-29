import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { enoughSeats, checkWatches } from '../www/watch.js';
import { bundle } from '../scripts/build-runner.mjs';

const seat = (carriage, nr) => ({ key: `${carriage}/${nr}`, carriage, seat: nr });

test('miejsca dla grupy: jeden wagon przed rozdzieleniem', () => {
  assert.equal(enoughSeats([seat('1', '5'), seat('2', '7'), seat('2', '8')], 2), 'wagon 2, miejsca 7, 8');
  assert.match(enoughSeats([seat('1', '5'), seat('2', '7')], 2), /różnych/);
  assert.equal(enoughSeats([seat('1', '5')], 2), null);
});

const watch = { id: 'a', trainId: 1, from: 1, to: 2, departure: '2030-01-01T17:00:00+01:00', people: 1, label: 'IC 5678', time: '17:00' };
const koleo = (state) => ({
  section: async () => ({}),
  seatMap: async () => ({ special_compartment_types: [], seats: [{ carriage_nr: '3', seat_nr: '56', state: state() }] }),
});

test('brak → jest → nadal jest to jedno powiadomienie, po odjeździe znika', async () => {
  let state = 'RESERVED';
  const api = koleo(() => state);
  let result = await checkWatches(api, [watch], 0);
  assert.equal(result.notices.length, 0);
  state = 'FREE';
  result = await checkWatches(api, result.watches, 1);
  assert.equal(result.notices.length, 1);
  result = await checkWatches(api, result.watches, 2);
  assert.equal(result.notices.length, 0);
  const failing = await checkWatches({ section: async () => { throw new Error('sieć'); } }, result.watches, 3);
  assert.equal(failing.watches[0].found, 'wagon 3, miejsce 56');
  assert.deepEqual((await checkWatches(api, result.watches, Date.parse('2031-01-01'))).watches, []);
});

test('sklejony runner: odświeża token, zapisuje go i powiadamia', async () => {
  const data = new Map();
  const listeners = {};
  const notices = [];
  const reply = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
  vm.runInNewContext(bundle, {
    setTimeout, clearTimeout,
    addEventListener: (name, run) => { listeners[name] = run; },
    CapacitorKV: { get: (k) => ({ value: data.get(k) }), set: (k, v) => data.set(k, v) },
    CapacitorNotifications: { schedule: (list) => notices.push(...list) },
    fetch: async (url, options) => {
      if (options.method !== 'GET') assert.equal(typeof options.body, 'string');
      if (url.endsWith('/oauth/token')) return reply({ access_token: 'new', refresh_token: 'r2', expires_in: 100 });
      if (url.endsWith('/brands')) return reply([{ id: 28, carrier_id: 3 }]);
      if (url.endsWith('/carriers')) return reply([{ id: 3, short_name: 'IC' }]);
      if (url.endsWith('/search')) return reply([{ uuid: 'u', legs: [{ train_id: 1, train_nr: 5678 }] }]);
      if (url.endsWith('/connection_id')) return reply({ connection_id: 9 });
      return reply({ special_compartment_types: [], seats: [{ carriage_nr: '3', seat_nr: '56', state: 'FREE' }] });
    },
  });
  const run = (name, args) => new Promise((resolve, reject) => listeners[name](resolve, reject, args));
  const session = { accessToken: 'old', refreshToken: 'r1', expiresAt: 1 };
  const state = await run('sync', { session, add: watch, check: true });
  assert.equal(state.session.refreshToken, 'r2');
  assert.equal(state.watches[0].found, 'wagon 3, miejsce 56');
  assert.equal(notices.length, 1);
  // Starsza sesja z apki nie nadpisuje nowszej; wylogowanie czyści wszystko.
  assert.equal((await run('sync', { session })).session.refreshToken, 'r2');
  assert.equal((await run('sync', { logout: true })).watches.length, 0);
});
