// Obserwowanie pociągu. Ten plik działa też w tle (bez DOM, localStorage, Intl i Map.groupBy).
import { ordinaryFreeSeats, minuteEarlier, CLASS2 } from './seats.js';

export const MAX_WATCHES = 5;

/** Opis miejsc dla całej grupy albo null. Najpierw jeden wagon. */
export function enoughSeats(free, people) {
  if (free.length < people) return null;
  const cars = {};
  for (const s of free) (cars[s.carriage] ??= []).push(s.seat);
  const one = Object.keys(cars).find((c) => cars[c].length >= people);
  if (one) return `wagon ${one}, ${people > 1 ? 'miejsca' : 'miejsce'} ${cars[one].slice(0, people).join(', ')}`;
  return `w różnych wagonach: ${free.slice(0, people).map((s) => s.key).join(', ')}`;
}

/** Sprawdza całą trasę każdego pociągu po kolei. Po odjeździe obserwacja znika. */
export async function checkWatches(koleo, watches, now = Date.now()) {
  const left = [];
  const notices = [];
  for (const watch of watches.filter((w) => Date.parse(w.departure) > now)) {
    const next = { ...watch };
    try {
      const section = await koleo.section(watch.trainId, watch.from, watch.to, minuteEarlier(watch.departure));
      const map = await koleo.seatMap(section.connectionId, section.trainNr, CLASS2);
      if (!map.seats.length) throw new Error('Koleo nie zwróciło mapy miejsc.');
      next.found = enoughSeats(ordinaryFreeSeats(map), watch.people);
      next.checkedAt = now;
      next.error = '';
      // Tylko przejście „brak → jest”, żeby nie powiadamiać co kwadrans.
      if (next.found && !watch.found) {
        notices.push({ title: `Zwolniło się: ${watch.label}, ${watch.time}`, body: next.found });
      }
    } catch (error) {
      next.error = String(error.message ?? error); // stan „jest/brak” zostaje
    }
    left.push(next);
  }
  return { watches: left, notices };
}
