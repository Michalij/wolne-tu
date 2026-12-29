import test from 'node:test';
import assert from 'node:assert/strict';
import { savedPlans, savePlan, deletePlan, favourites, toggleFavourite } from '../www/saved.js';

test('zapis nadpisuje ten sam pociąg, usuwanie', () => {
  const data = new Map();
  const store = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  savePlan(store, { id: 'a', line: 1 });
  savePlan(store, { id: 'b' });
  savePlan(store, { id: 'a', line: 2 });
  assert.deepEqual(savedPlans(store), [{ id: 'b' }, { id: 'a', line: 2 }]);
  deletePlan(store, 'b');
  assert.deepEqual(savedPlans(store), [{ id: 'a', line: 2 }]);
});

test('ulubione: dodanie, ponowne przełączenie usuwa, powrót to osobna trasa', () => {
  const data = new Map();
  const store = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const a = { id: 1, name: 'A' };
  const b = { id: 2, name: 'B' };
  toggleFavourite(store, a, b);
  toggleFavourite(store, b, a);
  assert.deepEqual(favourites(store).map((f) => f.id), ['1-2', '2-1']);
  toggleFavourite(store, a, b);
  assert.deepEqual(favourites(store).map((f) => f.id), ['2-1']);
});
