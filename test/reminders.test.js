import test from 'node:test';
import assert from 'node:assert/strict';
import { reminders, noteId, scheduleReminders } from '../www/reminders.js';

const stops = ['10', '11', '12', '13'].map((h) => ({ arrival: `2030-01-01T${h}:00:00+01:00` }));
const seat = (nr) => [{ key: `1/${nr}`, carriage: '1', seat: nr }];

test('przypomnienie 5 min przed każdą zmianą, bez przeszłych i bez zmiany', () => {
  const runs = [{ start: 0, seats: seat('1') }, { start: 1, seats: seat('2') }, { start: 2, seats: seat('2') }, { start: 3, seats: null }];
  const list = reminders(stops, runs, ['A', 'B', 'C', 'D'], 0);
  assert.deepEqual(list.map((r) => [new Date(r.at).toISOString(), r.title]),
    [['2030-01-01T09:55:00.000Z', 'Za 5 min B'], ['2030-01-01T11:55:00.000Z', 'Za 5 min D']]);
  assert.match(list[0].body, /wagon 1, miejsce 2/);
  assert.match(list[1].body, /brak/);
  assert.deepEqual(reminders(stops, runs, [], Date.parse('2031-01-01')), []);
});

test('ustawianie: odmowa zgody to błąd, id stałe i dodatnie', async () => {
  await assert.rejects(scheduleReminders({ requestPermissions: async () => ({ display: 'denied' }) }, 'a', []), /zgody/);
  let sent;
  const plugin = { requestPermissions: async () => ({ display: 'granted' }), schedule: async (x) => { sent = x; } };
  const ids = await scheduleReminders(plugin, '178271325|2030-01-01', [{ at: 1, title: 't', body: 'b' }]);
  assert.deepEqual(ids, [noteId('178271325|2030-01-01', 0)]);
  assert.ok(ids[0] > 0 && ids[0] < 2 ** 31);
  assert.equal(sent.notifications[0].schedule.allowWhileIdle, true);
});
