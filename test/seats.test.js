import test from 'node:test';
import assert from 'node:assert/strict';
import { planRuns, ordinaryFreeSeats, buildPlan, planPrices } from '../www/seats.js';

const seats = (...keys) => keys.map((key) => {
  const [carriage, seat] = key.split('/');
  return { key, carriage, seat };
});
const view = (runs) => runs.map((r) => [r.start, r.end, r.seats && r.seats.map((s) => s.key).join(' ')]);

test('1 osoba: najdłużej wolne miejsce i odcinek bez miejsc', () => {
  const runs = planRuns([seats('1/1', '1/2'), seats('1/2'), [], seats('2/5')], 1);
  assert.deepEqual(view(runs), [[0, 1, '1/2'], [2, 2, null], [3, 3, '2/5']]);
});

test('wspólny wagon ze zmianą wygrywa z rozdzieleniem bez zmiany', () => {
  const runs = planRuns([seats('1/1', '1/2', '2/1', '3/1'), seats('2/1', '3/1', '4/7', '4/8')], 2);
  assert.deepEqual(view(runs), [[0, 0, '1/1 1/2'], [1, 1, '4/7 4/8']]);
});

test('rozdzielenie kończy się, gdy znów można usiąść razem', () => {
  const runs = planRuns([seats('1/1', '2/1'), seats('1/1', '2/1', '3/4', '3/5')], 2);
  assert.deepEqual(view(runs), [[0, 0, '1/1 2/1'], [1, 1, '3/4 3/5']]);
  assert.deepEqual(runs[0].layout, [1, 1]);
});

test('bliskie numery liczbowo, zajmowane miejsce zostaje', () => {
  assert.deepEqual(view(planRuns([seats('1/2', '1/9', '1/10', '1/40')], 2)), [[0, 0, '1/9 1/10']]);
  const runs = planRuns([seats('1/1', '1/2'), seats('1/2', '1/30', '1/31')], 2);
  assert.deepEqual(view(runs)[1], [1, 1, '1/2 1/30']);
});

test('3 i 4 osoby: parami przed osobno', () => {
  assert.deepEqual(planRuns([seats('1/1', '1/2', '2/8')], 3)[0].layout, [2, 1]);
  assert.deepEqual(planRuns([seats('1/1', '1/2', '2/8', '2/9')], 4)[0].layout, [2, 2]);
  assert.equal(planRuns([seats('1/1', '1/2', '2/8')], 4)[0].seats, null);
});

test('miejsca specjalne i zajęte odpadają', () => {
  const map = { special_compartment_types: [{ id: 3 }], seats: [
    { carriage_nr: '1', seat_nr: '1', state: 'FREE', special_compartment_type_id: null },
    { carriage_nr: '1', seat_nr: '2', state: 'FREE', special_compartment_type_id: 3 },
    { carriage_nr: '1', seat_nr: '3', state: 'RESERVED', special_compartment_type_id: null },
  ] };
  assert.deepEqual(ordinaryFreeSeats(map).map((s) => s.key), ['1/1']);
});

const stop = (id, hour) => ({ station_id: id, departure: `2030-01-01T${hour}:00:00+01:00`, for_boarding: true, for_alighting: true });
const leg = { train_id: 1, stops_in_leg: [stop(1, '10'), stop(2, '11'), stop(3, '12')] };
const fakeKoleo = (free, calls) => ({
  section: async (_, from, to) => ({ connectionId: `${from}-${to}`, trainNr: 1 }),
  seatMap: async (id, _, type) => {
    calls.push(`${id}:${type}`);
    return { special_compartment_types: [], seats: (free[`${id}:${type}`] ?? ['9/9!'])
      .map((k) => ({ carriage_nr: k.split('/')[0], seat_nr: k.split('/')[1].replace('!', ''), state: k.endsWith('!') ? 'RESERVED' : 'FREE' })) };
  },
});

test('1 klasa tylko w lukach 2 klasy', async () => {
  const calls = [];
  const plan = await buildPlan(fakeKoleo({ '1-2:5': ['1/1'], '2-3:4': ['7/3'] }, calls), leg,
    { people: 1, firstClass: true, now: 0 });
  assert.deepEqual(calls.sort(), ['1-2:5', '1-3:5', '2-3:4', '2-3:5']);
  assert.deepEqual(plan.runs.map((r) => r.seats[0].first), [false, true]);
});

test('odcinki, z których pociąg odjechał, są pomijane', async () => {
  const calls = [];
  const now = Date.parse('2030-01-01T10:30:00+01:00');
  const plan = await buildPlan(fakeKoleo({ '2-3:5': ['1/1'] }, calls), leg, { people: 1, firstClass: false, now });
  assert.equal(plan.stops[0].station_id, 2);
  await assert.rejects(buildPlan(fakeKoleo({}, calls), leg, { people: 1, now: Date.parse('2031-01-01') }), /odjechał/);
});

test('ręcznie wybrana stacja działa po rozkładowym odjeździe, ostatnia nie', async () => {
  const now = Date.parse('2031-01-01');
  const plan = await buildPlan(fakeKoleo({ '2-3:5': ['1/1'] }, []), leg, { people: 1, startId: 2, now });
  assert.equal(plan.stops[0].station_id, 2);
  await assert.rejects(buildPlan(fakeKoleo({}, []), leg, { people: 1, startId: 3, now }), /odjechał/);
});

test('pusta mapa to błąd, nie „brak miejsc”', async () => {
  const empty = { section: async () => ({}), seatMap: async () => ({ special_compartment_types: [], seats: [] }) };
  await assert.rejects(buildPlan(empty, leg, { people: 1, now: 0 }), /mapy miejsc/);
});

test('najwyżej 4 odcinki naraz, kolejność zachowana', async () => {
  const long = { train_id: 1, stops_in_leg: Array.from({ length: 10 }, (_, i) => stop(i, 10 + i)) };
  let busy = 0;
  let peak = 0;
  const koleo = {
    section: async (_, from, to) => ({ connectionId: { from, to } }),
    seatMap: async ({ from, to }) => {
      if (to - from > 1) return { special_compartment_types: [], seats: [{ carriage_nr: '1', seat_nr: '99', state: 'RESERVED' }] };
      peak = Math.max(peak, ++busy);
      await new Promise((r) => setTimeout(r, 10 - from)); // późniejsze kończą wcześniej
      busy--;
      return { special_compartment_types: [], seats: [{ carriage_nr: '1', seat_nr: String(from), state: 'FREE' }] };
    },
  };
  const plan = await buildPlan(koleo, long, { people: 1, now: 0 });
  assert.equal(peak, 4);
  assert.deepEqual(plan.runs.map((r) => r.seats[0].seat), ['0', '1', '2', '3', '4', '5', '6', '7', '8']);
});

test('ceny: całość i suma odcinków w groszach', async () => {
  const stops = leg.stops_in_leg;
  const prices = { '1-3': '69.0', '1-2': '40.10', '2-3': '35.20' };
  const koleo = { price: async (_, from, to) => ({ price: prices[`${from}-${to}`], purchasable: true, price_per_passengers: [{}, {}] }) };
  const result = await planPrices(koleo, leg, stops, [{ start: 0, end: 0 }, { start: 1, end: 1 }]);
  assert.deepEqual(result, { whole: 6900, passengers: 2, parts: [4010, 3520], split: 7530 });
  await assert.rejects(planPrices({ price: async () => ({ price: '1', purchasable: false }) }, leg, stops, [{ start: 0, end: 1 }]), /nie sprzedaje/);
});
