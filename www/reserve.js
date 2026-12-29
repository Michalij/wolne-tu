// Rezerwacja odcinka planu. Przepływ odczytany ze strony koleo.pl (nieoficjalny).
import { ordinaryFreeSeats, minuteEarlier, CLASS1, CLASS2 } from './seats.js';

export const summaryUrl = (reservationId) => `https://koleo.pl/summary/${reservationId}`;
export const optionsUrl = (connectionId) => `https://koleo.pl/traveloptions/${connectionId}`;

const findPlaceType = (node, id) => (!node ? null
  : node.id === id && node.reservation_modes?.seat_map ? node
    : (node.place_types ?? []).map((child) => findPlaceType(child, id)).find(Boolean) ?? null);

/** Same odczyty. Każda niezgodność kończy się błędem, zanim cokolwiek zarezerwujemy. */
export async function prepareReservation(koleo, leg, stops, run, people) {
  const section = await koleo.section(leg.train_id, stops[run.start].station_id, stops[run.end + 1].station_id,
    minuteEarlier(stops[run.start].departure));
  // Każdy błąd od tego miejsca niesie connectionId, żeby dało się pokazać link do Koleo.
  try {
    return await check(koleo, section, run, people);
  } catch (error) {
    throw Object.assign(error, { connectionId: section.connectionId });
  }
}

async function check(koleo, section, run, people) {
  const seats = run.seats;
  const fail = (message) => { throw new Error(message); };

  if (new Set(seats.map((s) => s.carriage)).size > 1) fail('Miejsca są w różnych wagonach.');
  if (new Set(seats.map((s) => Boolean(s.first))).size > 1) fail('Miejsca są w różnych klasach.');
  const placeType = seats[0].first ? CLASS1 : CLASS2;

  const free = new Set(ordinaryFreeSeats(await koleo.seatMap(section.connectionId, section.trainNr, placeType)).map((s) => s.key));
  if (!seats.every((s) => free.has(s.key))) fail('To miejsce nie jest już wolne. Sprawdź ponownie.');

  const passengers = [await koleo.passengers()].flatMap((r) => r.passengers ?? r).filter((p) => p.is_selected);
  if (passengers.length !== people) {
    fail(`W Koleo zaznaczonych pasażerów: ${passengers.length}, a w apce wybrano: ${people}.`);
  }

  const offers = (await koleo.offers(section.connectionId)).prices.filter((o) => o.type === 'main' && o.valid_price
    && !o.errors?.length && !o.return_tariff && !o.requires_main_ticket_nr);
  if (offers.length !== 1) fail('Nie wiadomo, którą ofertę biletu wybrać.');
  const [offer] = offers;

  const trains = (await koleo.placeTypes(section.connectionId, offer.tariff_ids)).train_place_types;
  const train = trains.find((t) => t.train_nr === section.trainNr);
  const node = findPlaceType(train?.place_type, placeType);
  if (!node) fail('Koleo nie pozwala tu wskazać miejsca.');

  const price = Number(offer.value) + Number(node.price ?? 0);
  if (!(price > 0)) fail('Koleo nie podało ceny.');
  return {
    connectionId: section.connectionId,
    price,
    passengers: passengers.map((p) => [p.first_name, p.last_name].filter(Boolean).join(' ')),
    body: {
      tariff_ids: offer.tariff_ids,
      displayed_price: price,
      extras: [],
      place_types: [{ train_nr: train.train_nr, place_type_id: placeType }],
      seats_reservations: [{
        train_nr: train.train_nr,
        used_reservation_mode: 'seat_map',
        seats: seats.map((s) => ({ carriage_nr: s.carriage, seat_nr: Number(s.seat), special_compartment_type_id: null })),
        preference: {},
      }],
      alternative: false,
    },
  };
}

// Ślad po rezerwacjach z tej apki: fotel przestaje być wolny, więc plan po odświeżeniu już go nie pokaże.
const KEY = 'reservations';
const all = (store) => JSON.parse(store.getItem(KEY) ?? '[]');
export const reservationsFor = (store, train) => all(store).filter((r) => r.train === train);
/** Zapisuje przed wysłaniem; zwraca funkcje: potwierdź numerem albo usuń po jasnej odmowie. */
export function rememberReservation(store, train, text) {
  const entry = { train, text, key: `${Date.now()}-${Math.random()}` };
  const write = (list) => store.setItem(KEY, JSON.stringify(list.slice(-30)));
  write([...all(store), entry]);
  return {
    confirm: (id) => write(all(store).map((r) => (r.key === entry.key ? { ...r, id } : r))),
    remove: () => write(all(store).filter((r) => r.key !== entry.key)),
  };
}
