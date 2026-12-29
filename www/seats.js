// Układanie miejsc. planRuns i filtr miejsc na podstawie kolej-mcp (MIT, (c) 2026 Rei-x), patrz LICENSE-kolej-mcp.txt.

/** Wolne miejsca bez specjalnych (wózki, opiekunowie, rowery itp.). */
export function ordinaryFreeSeats(map) {
  const special = new Set(map.special_compartment_types.map((t) => t.id));
  return map.seats
    .filter((s) => s.state === 'FREE' && !special.has(s.special_compartment_type_id))
    .map((s) => ({ key: `${s.carriage_nr}/${s.seat_nr}`, carriage: String(s.carriage_nr), seat: String(s.seat_nr) }));
}

/** Od najlepszego: wszyscy razem, potem parami, na końcu osobno. */
export const layouts = (n) => [[n], ...(n === 4 ? [[2, 2], [2, 1, 1]] : n === 3 ? [[2, 1]] : []), ...(n > 1 ? [Array(n).fill(1)] : [])];

const num = (s) => parseInt(s.seat, 10) || 0;
const span = (seats) => Math.max(...seats.map(num)) - Math.min(...seats.map(num));

// `size` miejsc w jednym wagonie: najpierw jak najwięcej już zajmowanych, potem jak najbliższe numery.
function nearest(seats, size, held) {
  const kept = seats.filter((s) => held.has(s.key)).slice(0, size);
  if (kept.length) {
    const rest = seats.filter((s) => !kept.includes(s));
    const picked = [...kept];
    while (picked.length < size) {
      const distance = (s) => Math.min(...picked.map((p) => Math.abs(num(p) - num(s))));
      rest.sort((a, b) => distance(a) - distance(b));
      picked.push(rest.shift());
    }
    return picked;
  }
  const sorted = [...seats].sort((a, b) => num(a) - num(b));
  let best;
  for (let i = 0; i + size <= sorted.length; i++) {
    const window = sorted.slice(i, i + size);
    if (!best || span(window) < span(best)) best = window;
  }
  return best;
}

// Najlepsze `size` miejsc w jednym wagonie: najdłużej wolne, remis: mniej przesiadek, potem bliżej.
function bestInCarriage(free, size, reach, held) {
  let best;
  for (const seats of Map.groupBy(free, (s) => s.carriage).values()) {
    if (seats.length < size) continue;
    const until = seats.map((s) => reach.get(s.key)).sort((a, b) => b - a)[size - 1];
    const picked = nearest(seats.filter((s) => reach.get(s.key) >= until), size, held);
    const score = [-until, -picked.filter((s) => held.has(s.key)).length, span(picked)];
    const better = !best || score.map((v, i) => v - best.score[i]).find((d) => d !== 0) < 0;
    if (better) best = { seats: picked, until, score };
  }
  return best;
}

function pick(free, layout, reach, held) {
  let left = free;
  const groups = [];
  for (const size of layout) {
    const group = bestInCarriage(left, size, reach, held);
    if (!group) return null;
    groups.push(group);
    left = left.filter((s) => !group.seats.includes(s));
  }
  return { seats: groups.flatMap((g) => g.seats), until: Math.min(...groups.map((g) => g.until)) };
}

/**
 * `segments`: wolne miejsca na kolejnych odcinkach. Wynik: kawałki trasy
 * `{ start, end, layout, seats }` (`end` włącznie); `seats: null` to brak miejsc dla całej grupy.
 */
export function planRuns(segments, n) {
  const free = segments.map((s) => new Map(s.map((seat) => [seat.key, seat])));
  const options = layouts(n);
  const none = new Set();
  // Najlepszy układ możliwy na każdym odcinku z osobna (-1: grupa się nie mieści).
  const tiers = segments.map((s) => {
    const reach = new Map(s.map((seat) => [seat.key, 1]));
    return options.findIndex((layout) => pick(s, layout, reach, none));
  });
  const runs = [];
  let held = none;
  let i = 0;
  while (i < segments.length) {
    const tier = tiers[i];
    if (tier < 0) {
      let end = i;
      while (tiers[end + 1] < 0) end++;
      runs.push({ start: i, end, layout: null, seats: null, available: segments[i].length });
      held = none;
      i = end + 1;
      continue;
    }
    // Rozdzielenie nie sięga poza odcinek, na którym da się już usiąść lepiej.
    let limit = i;
    while (limit + 1 < segments.length && !(tiers[limit + 1] >= 0 && tiers[limit + 1] < tier)) limit++;
    const reach = new Map(segments[i].map((seat) => {
      let j = i;
      while (j <= limit && free[j].has(seat.key)) j++;
      return [seat.key, j - i];
    }));
    const found = pick(segments[i], options[tier], reach, held);
    const end = i + found.until - 1;
    const seats = found.seats.map((s) => ({ ...s, first: free.slice(i, end + 1).some((m) => m.get(s.key).first) }))
      .sort((a, b) => a.carriage - b.carriage || num(a) - num(b));
    runs.push({ start: i, end, layout: options[tier], seats });
    held = new Set(seats.map((s) => s.key));
    i = end + 1;
  }
  return runs;
}

/** Postoje, na których można wsiąść lub wysiąść; reszta nie dzieli trasy. */
export const boardableStops = (stops) =>
  stops.filter((s, i) => i === 0 || i === stops.length - 1 || s.for_boarding || s.for_alighting);

export const CLASS1 = 4;
export const CLASS2 = 5;
export const minuteEarlier = (iso) => new Date(Date.parse(`${iso.slice(0, 19)}Z`) - 60_000).toISOString().slice(0, 19);

/** Ile odcinków naraz (jak w kolej-mcp), żeby nie zasypać Koleo. */
const PARALLEL = 4;

/** `onProgress` może rzucić, żeby przerwać. `startId`: stacja wybrana ręcznie, gdy pociąg jest opóźniony. */
export async function buildPlan(koleo, leg, { people, firstClass, startId, now = Date.now(), onProgress = () => {} }) {
  const all = boardableStops(leg.stops_in_leg);
  const chosen = all.findIndex((s) => s.station_id === startId);
  const stops = all.slice(chosen >= 0 ? chosen : Math.max(0, all.findIndex((s) => Date.parse(s.departure) > now)));
  if (stops.length < 2 || (chosen < 0 && !(Date.parse(stops[0].departure) > now))) {
    throw new Error('Ten pociąg już odjechał.');
  }

  let rawSeats = 0;
  const load = async (from, to) => {
    const section = await koleo.section(leg.train_id, from.station_id, to.station_id, minuteEarlier(from.departure));
    const seats = async (type) => {
      const map = await koleo.seatMap(section.connectionId, section.trainNr, type);
      rawSeats += map.seats.length;
      return ordinaryFreeSeats(map);
    };
    return { seats };
  };

  if (stops.length > 2) {
    onProgress('Sprawdzam całą trasę…');
    const whole = await (await load(stops[0], stops.at(-1))).seats(CLASS2);
    const [run] = planRuns([whole], people);
    if (run.layout?.length === 1) return { stops, runs: [{ ...run, end: stops.length - 2 }] };
  }

  const total = stops.length - 1;
  const segments = Array(total);
  let next = 0;
  let done = 0;
  let failed = false;
  const report = () => onProgress(`Sprawdzone ${done} z ${total} odcinków…`);
  const worker = async () => {
    try {
      while (next < total && !failed) {
        const i = next++;
        report();
        const section = await load(stops[i], stops[i + 1]);
        let free = await section.seats(CLASS2);
        if (firstClass && !planRuns([free], people)[0].seats) {
          free = [...free, ...(await section.seats(CLASS1)).map((s) => ({ ...s, first: true }))];
        }
        segments[i] = free;
        done++;
      }
    } catch (error) {
      failed = true; // pozostali nie zaczynają kolejnych zapytań
      throw error;
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  // Pusta mapa to nie to samo co komplet: nie udawaj, że wiemy.
  if (!rawSeats) throw new Error('Koleo nie zwróciło mapy miejsc dla tego pociągu.');
  return { stops, runs: planRuns(segments, people) };
}

/** Jeden bilet na całość kontra osobne bilety na każdy kawałek planu. Kwoty w groszach. */
export async function planPrices(koleo, leg, stops, runs) {
  const price = async (from, to) => {
    const quote = await koleo.price(leg.train_id, from.station_id, to.station_id, minuteEarlier(from.departure));
    const grosze = Math.round(Number(quote.price) * 100);
    if (!quote.purchasable || !(grosze > 0)) throw new Error('Koleo nie sprzedaje biletu na ten odcinek.');
    return { grosze, passengers: quote.price_per_passengers?.length ?? 1 };
  };
  const whole = await price(stops[0], stops[runs.at(-1).end + 1]);
  if (runs.length === 1) return { whole: whole.grosze, passengers: whole.passengers, parts: [] };
  const parts = [];
  for (const run of runs) parts.push((await price(stops[run.start], stops[run.end + 1])).grosze);
  return { whole: whole.grosze, passengers: whole.passengers, parts, split: parts.reduce((a, b) => a + b, 0) };
}
