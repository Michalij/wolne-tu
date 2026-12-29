import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareReservation, rememberReservation, reservationsFor } from '../www/reserve.js';
import { createKoleo } from '../www/koleo.js';

const stop = (id, hour) => ({ station_id: id, departure: `2030-01-01T${hour}:00:00+01:00` });
const stops = [stop(1, '10'), stop(2, '11')];
const seat = (carriage, nr, first) => ({ key: `${carriage}/${nr}`, carriage, seat: nr, first });
const run = (...seats) => ({ start: 0, end: 0, seats });
const offer = { type: 'main', valid_price: true, errors: [], value: '40.0', tariff_ids: [7] };

const fake = (over = {}) => ({
  section: async () => ({ connectionId: 55, trainNr: 40 }),
  seatMap: async () => ({ special_compartment_types: [], seats: [{ carriage_nr: '3', seat_nr: '15', state: 'FREE' }] }),
  passengers: async () => ({ passengers: [{ is_selected: true, first_name: 'Jan', last_name: 'Nowak' }, { is_selected: false }] }),
  offers: async () => ({ prices: [offer] }),
  placeTypes: async () => ({ train_place_types: [{ train_nr: 40, place_type: { id: 1, place_types: [{ id: 5, price: '2.5', reservation_modes: { seat_map: true } }] } }] }),
  ...over,
});

test('treść rezerwacji i cena', async () => {
  const ready = await prepareReservation(fake(), { train_id: 1 }, stops, run(seat('3', '15')), 1);
  assert.equal(ready.price, 42.5);
  assert.deepEqual(ready.passengers, ['Jan Nowak']);
  assert.deepEqual(ready.body, {
    tariff_ids: [7], displayed_price: 42.5, extras: [], alternative: false,
    place_types: [{ train_nr: 40, place_type_id: 5 }],
    seats_reservations: [{ train_nr: 40, used_reservation_mode: 'seat_map', preference: {},
      seats: [{ carriage_nr: '3', seat_nr: 15, special_compartment_type_id: null }] }],
  });
});

test('niezgodność zatrzymuje przed rezerwacją', async () => {
  const attempt = (over, r = run(seat('3', '15')), people = 1) => prepareReservation(fake(over), { train_id: 1 }, stops, r, people);
  await assert.rejects(attempt({}, run(seat('3', '15'), seat('4', '1')), 2), /różnych wagonach/);
  await assert.rejects(attempt({}, run(seat('3', '99'))), /nie jest już wolne/);
  await assert.rejects(attempt({}, undefined, 2), /zaznaczonych pasażerów: 1/);
  await assert.rejects(attempt({ offers: async () => ({ prices: [offer, offer] }) }), /ofertę/);
  await assert.rejects(attempt({ placeTypes: async () => ({ train_place_types: [] }) }), (e) => e.connectionId === 55);
  await assert.rejects(attempt({ offers: async () => ({}) }), (e) => e.connectionId === 55);
});

test('błąd sieci przy rezerwacji nie powtarza zapytania', async () => {
  let posts = 0;
  const data = new Map([['session', JSON.stringify({ accessToken: 'a', refreshToken: 'r' })]]);
  const koleo = createKoleo({ store: { getItem: (k) => data.get(k) ?? null, setItem() {}, removeItem() {} },
    fetch: async () => { posts++; throw new Error('sieć'); } });
  await assert.rejects(koleo.reserve(55, {}), /sieć/);
  assert.equal(posts, 1);
});

test('ślad rezerwacji: zapis, numer, usunięcie', () => {
  const data = new Map();
  const store = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const first = rememberReservation(store, 'a', 'wagon 1');
  const second = rememberReservation(store, 'a', 'wagon 2');
  first.confirm(9);
  second.remove();
  assert.deepEqual(reservationsFor(store, 'a').map((r) => [r.text, r.id]), [['wagon 1', 9]]);
  assert.deepEqual(reservationsFor(store, 'b'), []);
});
