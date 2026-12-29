// Przypomnienia o zmianie miejsca, wg rozkładu.
const LEAD = 5 * 60_000;

/** `runs` i `stops` z buildPlan, `names[i]` to nazwa stacji `stops[i]`. */
export function reminders(stops, runs, names, now = Date.now()) {
  const keys = (run) => run.seats?.map((s) => s.key).join();
  return runs.slice(1).flatMap((run, i) => {
    const at = Date.parse(stops[run.start].arrival) - LEAD;
    if (keys(run) === keys(runs[i]) || !(at > now)) return [];
    const where = run.seats
      ? `Przesiądź się: ${run.seats.map((s) => `wagon ${s.carriage}, miejsce ${s.seat}`).join('; ')}.`
      : 'Dalej brak wolnych miejsc, zwolnij swoje.';
    return [{ at, title: `Za 5 min ${names[run.start]}`, body: where }];
  });
}

/** Liczba dodatnia mieszcząca się w int Androida, stała dla planu i pozycji. */
export const noteId = (planId, index) => [...`${planId}#${index}`]
  .reduce((hash, c) => (hash * 31 + c.charCodeAt(0)) % 2147483647, 7);

/** `plugin` to Capacitor.Plugins.LocalNotifications; w przeglądarce go nie ma. */
export async function cancelReminders(plugin, ids = []) {
  if (plugin && ids.length) await plugin.cancel({ notifications: ids.map((id) => ({ id })) });
}

export async function scheduleReminders(plugin, planId, list) {
  if (!plugin) throw new Error('Przypomnienia działają tylko w apce na telefonie.');
  if ((await plugin.requestPermissions()).display !== 'granted') throw new Error('Brak zgody na powiadomienia.');
  const notifications = list.map((r, i) => ({
    id: noteId(planId, i), title: r.title, body: r.body,
    schedule: { at: new Date(r.at), allowWhileIdle: true },
  }));
  await plugin.schedule({ notifications });
  return notifications.map((n) => n.id);
}
