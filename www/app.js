import { createKoleo, koleoUrl, matchStations } from './koleo.js';
import { VERSION } from './build.js';
import { newer } from './update.js';
import { MAX_WATCHES } from './watch.js';
import { savedPlans, savePlan, deletePlan, favourites, favouriteId, toggleFavourite } from './saved.js';
import { reminders, scheduleReminders, cancelReminders } from './reminders.js';
import { boardableStops, buildPlan, planPrices } from './seats.js';
import { prepareReservation, summaryUrl, optionsUrl, rememberReservation, reservationsFor } from './reserve.js';

// Funkcje zdefiniowane niżej; wołane dopiero po starcie.
const koleo = createKoleo({
  store: localStorage,
  onSession: () => { syncWatch().catch(() => {}); },
  beforeRenew: () => syncWatch(),
});
const $ = (id) => document.getElementById(id);
const el = (tag, text, className) => Object.assign(document.createElement(tag), { textContent: text, className: className ?? '' });
const say = (id, text) => { $(id).textContent = text; };
/** Własny pop-up zamiast systemowego. Zwraca true tylko po przycisku potwierdzenia. */
function ask(title, text, ok, no = 'Anuluj') {
  const popup = $('popup');
  if (popup.open) return Promise.resolve(false);
  say('popup-title', title);
  say('popup-text', text);
  say('popup-ok', ok);
  say('popup-no', no);
  popup.returnValue = '';
  popup.showModal();
  return new Promise((resolve) => popup.addEventListener('close', () => resolve(popup.returnValue === 'ok'), { once: true }));
}
const explain = (error) => error.status ? error.message
  : `Brak połączenia z Koleo. ${error.message}`;

const WEEK = 7 * 24 * 3600 * 1000;
let stations;
const loadStations = () => (stations ??= (async () => {
  const cached = JSON.parse(localStorage.getItem('stations') ?? 'null');
  if (cached && Date.now() - cached.at < WEEK) return cached.list;
  const list = await koleo.stations();
  try { localStorage.setItem('stations', JSON.stringify({ at: Date.now(), list })); } catch {}
  return list;
})().catch((error) => { stations = undefined; throw error; }));

function stationField(id) {
  const input = $(id);
  const list = $(`${id}-list`);
  const field = { station: null };
  const pick = field.pick = (station) => {
    field.station = station;
    input.value = station.name;
    list.replaceChildren();
    localStorage.setItem(`station-${id}`, JSON.stringify(station));
  };
  input.addEventListener('input', async () => {
    field.station = null;
    listFavourites();
    try {
      const all = await loadStations();
      if (field.station) return; // w międzyczasie stacja została wybrana
      list.replaceChildren(...matchStations(all, input.value).map((s) => {
        const button = el('button', s.name);
        button.type = 'button';
        button.onclick = () => { pick(s); listFavourites(); };
        return button;
      }));
    } catch (error) {
      say('status', explain(error));
    }
  });
  const last = JSON.parse(localStorage.getItem(`station-${id}`) ?? 'null');
  if (last) pick(last);
  return field;
}

const from = stationField('from');
const to = stationField('to');

const nowLocal = (at = Date.now()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw', dateStyle: 'short', timeStyle: 'short' })
  .format(at).replace(' ', 'T');
$('when').value = nowLocal();

function listFavourites() {
  const list = favourites(localStorage);
  const pair = from.station && to.station;
  const added = pair && list.some((f) => f.id === favouriteId(from.station, to.station));
  $('favourite-section').hidden = !list.length && !pair;
  $('favourite-toggle').hidden = !pair;
  say('favourite-toggle', added ? 'Usuń z ulubionych' : 'Dodaj do ulubionych');
  $('favourites').replaceChildren(...list.map((f) => {
    const item = el('li', '');
    const button = el('button', `${f.from.name} – ${f.to.name}`);
    button.type = 'button';
    button.onclick = () => {
      if ($('go').disabled) return;
      from.pick(f.from);
      to.pick(f.to);
      // Apka mogła wisieć w tle od wczoraj; przyszła data wybrana ręcznie zostaje.
      if ($('when').value < nowLocal()) $('when').value = nowLocal();
      listFavourites();
      $('search').requestSubmit();
    };
    item.append(button);
    return item;
  }));
}

$('favourite-toggle').onclick = () => {
  toggleFavourite(localStorage, from.station, to.station);
  listFavourites();
};

let next; // parametry dla „Później”

function busy(on) {
  $('go').disabled = on;
  $('on-train').disabled = on;
}

async function listTrains(found) {
    const brands = await koleo.brandNames();
    $('trains').append(...found.map((c) => {
      const leg = c.legs.find((l) => l.train_id !== undefined);
      const item = el('li', '');
      // Godziny z Koleo są już w czasie polskim.
      const date = `${c.departure.slice(8, 10)}.${c.departure.slice(5, 7)}`;
      const name = `${brands.get(leg.commercial_brand_id) ?? ''} ${leg.train_full_name}`.trim();
      const button = el('button', '');
      button.type = 'button';
      button.append(el('time', c.departure.slice(11, 16)), el('strong', name),
        el('span', `${date}, przyjazd ${c.arrival.slice(11, 16)}`));
      button.onclick = () => openPlan(leg, `${brands.get(leg.commercial_brand_id) ?? ''} ${leg.train_nr}`.trim());
      item.append(button);
      return item;
    }));
}

async function search({ fromId, toId, after }, append) {
  say('status', 'Szukam…');
  busy(true); // jedno wyszukiwanie naraz, inaczej pociągi się dublują
  $('later').hidden = true;
  if (!append) $('trains').replaceChildren();
  try {
    const found = await koleo.search(fromId, toId, after);
    await listTrains(found);
    say('status', found.length ? '' : 'Brak bezpośrednich pociągów PKP Intercity.');
    if (found.length) {
      const last = found.at(-1).departure;
      // +1 minuta, licząc na samym czasie ściennym (Z tylko po to, by Date nie przesuwał strefy).
      const bumped = new Date(Date.parse(`${last.slice(0, 19)}Z`) + 60_000).toISOString().slice(0, 19);
      next = { fromId, toId, after: bumped };
      $('later').hidden = false;
    }
  } catch (error) {
    say('status', explain(error));
  } finally {
    busy(false);
    if (!append) $('status').scrollIntoView(); // dopiero teraz strona ma pełną wysokość
  }
}

$('on-train').onclick = async () => {
  if (!from.station || !to.station) return say('status', 'Wybierz obie stacje z podpowiedzi.');
  say('status', 'Szukam pociągów w trasie…');
  busy(true);
  $('later').hidden = true;
  $('trains').replaceChildren();
  try {
    const found = await koleo.underway(from.station.id, to.station.id, `${nowLocal(Date.now() - 12 * 3600_000)}:00`);
    await listTrains(found);
    say('status', found.length ? 'Teraz w trasie. Wybierz swój pociąg.' : 'Żaden bezpośredni pociąg PKP Intercity nie jest teraz w trasie.');
  } catch (error) {
    say('status', explain(error));
  } finally {
    busy(false);
    $('status').scrollIntoView();
  }
};

$('search').onsubmit = async (event) => {
  event.preventDefault();
  if (!from.station || !to.station) return say('status', 'Wybierz obie stacje z podpowiedzi.');
  await search({ fromId: from.station.id, toId: to.station.id, after: `${$('when').value}:00` });
};

$('later').onclick = () => search(next, true);

const people = () => Number(document.querySelector('[name=people]:checked').value);
const saved = JSON.parse(localStorage.getItem('options') ?? '{}');
document.querySelector(`[name=people][value="${saved.people ?? 1}"]`).checked = true;
$('first-class').checked = Boolean(saved.firstClass);
$('search').addEventListener('change', () => localStorage.setItem('options',
  JSON.stringify({ people: people(), firstClass: $('first-class').checked })));

let chosen; // pociąg otwarty na ekranie planu
let attempt = 0; // zmiana unieważnia trwające sprawdzanie
let upcoming = []; // przypomnienia dla pokazanego planu
let pending; // dane pokazanego planu dla „Obserwuj”

function openPlan(leg, label) {
  chosen = { leg, label };
  if (!koleo.loggedIn) { location.hash = 'login'; return; }
  location.hash = 'plan';
}

const stationById = async (id) => (await loadStations()).find((s) => s.id === id);
const stationName = async (id) => (await stationById(id))?.name ?? `stacja ${id}`;

function runBlock(run, previous, until) {
  const nodes = [];
  if (!run.seats) {
    const some = run.available ? `Za mało miejsc (wolne: ${run.available} z ${people()})` : 'Brak miejsc';
    return [el('p', some, 'note none'), el('p', 'Na ten odcinek też potrzebujesz biletu.', 'note')];
  }
  const carriages = [...Map.groupBy(run.seats, (s) => s.carriage)];
  const same = previous?.seats && previous.seats.map((s) => s.key).join() === run.seats.map((s) => s.key).join();
  if (previous?.seats && !same) nodes.push(el('p', `Zmień miejsce, wagon ${carriages.map(([c]) => c).join(' i ')}`, 'note swap'));
  if (run.layout.length > 1) {
    nodes.push(el('p', run.layout.some((size) => size > 1) ? 'Siedzicie w grupach osobno.' : 'Siedzicie osobno.', 'note'));
  }
  for (const [carriage, seats] of carriages) {
    const big = el('div', '', 'big');
    const column = (title, value) => {
      const box = el('div', '');
      box.append(el('small', title), el('b', value));
      return box;
    };
    big.append(column('wagon', carriage), column(seats.length > 1 ? 'miejsca' : 'miejsce', seats.map((s) => s.seat).join('  ')));
    nodes.push(big);
  }
  if (run.seats.some((s) => s.first)) {
    const which = run.seats.filter((s) => s.first).map((s) => `${s.carriage}/${s.seat}`).join(', ');
    nodes.push(el('p', `1 klasa (wagon/miejsce ${which}): potrzebny bilet lub dopłata na 1 klasę.`, 'note'));
  }
  if (until) nodes.push(el('p', `Wolne do: ${until}`, 'note'));
  return nodes;
}

function timelineItem(time, station, nodes, className) {
  const item = el('li', '', className);
  const stop = el('div', '', 'stop');
  stop.append(el('div', station, 'station'), ...nodes);
  item.append(el('time', time), el('span', '', 'rail'), stop);
  return item;
}

async function showStartChoice(leg, startId, mine) {
  const stops = boardableStops(leg.stops_in_leg).slice(0, -1);
  const names = await Promise.all(stops.map((s) => stationName(s.station_id)));
  if (mine !== attempt) return;
  $('start').replaceChildren(new Option('Następna wg rozkładu', ''),
    ...stops.map((s, i) => new Option(`${s.departure.slice(11, 16)} ${names[i]}`, s.station_id)));
  $('start').value = startId ?? '';
  $('start-box').hidden = false;
}
$('start').onchange = () => {
  chosen.startId = Number($('start').value) || undefined;
  showPlan();
};

async function showPlan() {
  const mine = ++attempt;
  const { leg, label, startId } = chosen;
  const n = people();
  $('start-box').hidden = true;
  $('plan-line').replaceChildren();
  showReservations(trainKey(leg));
  $('plan-retry').hidden = true;
  $('plan-koleo').hidden = true;
  $('plan-save').hidden = true;
  $('plan-watch').hidden = true;
  $('plan-delete').hidden = true;
  say('plan-watch', 'Obserwuj: daj znać, gdy zwolni się miejsce');
  say('plan-save', 'Zapisz na drogę');
  say('plan-reminders', '');
  say('plan-price', '');
  say('plan-train', `${label}, ${n === 1 ? '1 osoba' : `${n} osoby`}`);
  say('plan-route', '');
  say('plan-date', new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', weekday: 'short', day: 'numeric', month: 'long' })
    .format(new Date(leg.departure)));
  const onProgress = (text) => {
    if (mine !== attempt) throw new Error('przerwane');
    say('plan-status', text);
  };
  try {
    const [origin, destination] = await Promise.all([stationById(leg.origin_station_id), stationById(leg.destination_station_id)]);
    if (mine !== attempt) return;
    if (origin && destination) {
      $('plan-koleo').href = koleoUrl(origin.name_slug, destination.name_slug, leg.departure);
      $('plan-koleo').hidden = false;
    }
    $('plan-route').textContent = `${await stationName(leg.origin_station_id)} – ${await stationName(leg.destination_station_id)}`;
    // Przed buildPlan: przy dużym opóźnieniu rzuca „odjechał” i wtedy ręczny wybór jest potrzebny.
    if (Date.parse(leg.departure) <= Date.now()) await showStartChoice(leg, startId, mine);
    const { stops, runs } = await buildPlan(koleo, leg, { people: n, firstClass: $('first-class').checked, startId, onProgress });
    const items = [];
    for (const [i, run] of runs.entries()) {
      // „Wolne do” tylko, gdy miejsce kończy się przed końcem trasy.
      const until = i < runs.length - 1 ? await stationName(stops[run.end + 1].station_id) : null;
      const from = await stationName(stops[run.start].station_id);
      const to = await stationName(stops[run.end + 1].station_id);
      const nodes = runBlock(run, runs[i - 1], until);
      const route = `${from} – ${to}, ${stops[run.start].departure.slice(8, 10)}.${stops[run.start].departure.slice(5, 7)} o ${stops[run.start].departure.slice(11, 16)}`;
      // Po rozkładowym odjeździe nie rezerwujemy.
      if (run.seats && Date.parse(stops[run.start].departure) > Date.now()) nodes.push(reserveBlock(leg, stops, run, n, route));
      items.push(timelineItem(stops[run.start].departure.slice(11, 16), from, nodes, i ? 'change' : ''));
    }
    const end = stops[runs.at(-1).end + 1];
    items.push(timelineItem(end.arrival.slice(11, 16), await stationName(end.station_id), [], 'last'));
    if (mine !== attempt) return;
    const names = await Promise.all(stops.map((s) => stationName(s.station_id)));
    if (mine !== attempt) return;
    upcoming = reminders(stops, runs, names);
    $('plan-line').replaceChildren(...items);
    const skipped = startId ? ` Plan od wybranej stacji: ${names[0]}.`
      : stops[0].station_id === leg.origin_station_id ? '' : ' Pociąg już jedzie, plan od następnej stacji.';
    const checked = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' }).format(new Date());
    say('plan-status', `Sprawdzone ${checked}.${skipped}`);
    showPrices(leg, stops, runs, mine);
    $('plan-save').hidden = false;
    // Obserwować warto, gdy nie da się usiąść razem na jednym miejscu przez całą trasę.
    const settled = runs.length === 1 && runs[0].seats && runs[0].layout.length === 1;
    pending = { stops, leg, label, people: n };
    $('plan-watch').hidden = settled || !(Date.parse(leg.departure) > Date.now());
  } catch (error) {
    if (mine !== attempt) return;
    say('plan-status', `Nie udało się sprawdzić miejsc. ${error.message}`);
  }
  $('plan-retry').hidden = false;
}

const zl = (grosze) => `${(grosze / 100).toFixed(2).replace('.', ',')} zł`;

async function showPrices(leg, stops, runs, mine) {
  say('plan-price', 'Sprawdzam ceny…');
  try {
    const { whole, passengers, parts, split } = await planPrices(koleo, leg, stops, runs);
    if (mine !== attempt) return;
    const lines = [`Jeden bilet na całą trasę: ${zl(whole)}`];
    if (parts.length) lines.push(`Osobne bilety na odcinki: ${zl(split)} (${parts.map(zl).join(' + ')})`);
    lines.push(`Ceny 2 klasy z Koleo, za pasażerów zaznaczonych na koncie: ${passengers}.`);
    $('plan-price').replaceChildren(...lines.map((line) => el('span', line)));
  } catch (error) {
    if (mine === attempt) say('plan-price', `Nie udało się pobrać cen. ${error.message}`);
  }
}

const link = (text, href) => Object.assign(el('a', text), { href });
let reserving = false;

const trainKey = (leg) => `${leg.train_id}|${leg.departure.slice(0, 10)}`;

function showReservations(train) {
  $('plan-reservations').replaceChildren(...reservationsFor(localStorage, train).flatMap((r) => (r.id
    ? [el('p', `Rezerwacja z tej apki: ${r.text}`, 'note'), link('Zapłać w Koleo', summaryUrl(r.id))]
    : [el('p', `Nie wiadomo, czy powstała rezerwacja: ${r.text}. Sprawdź „Moje bilety” w Koleo.`, 'note none')])));
}

function reserveBlock(leg, stops, run, n, route) {
  const box = el('div', '', 'reserve-box');
  const done = (id, warnings = []) => box.replaceChildren(
    el('p', 'Zarezerwowane. Bilet jest ważny dopiero po opłaceniu w Koleo.', 'note'),
    ...warnings.map((w) => el('p', typeof w === 'string' ? w : w.message ?? JSON.stringify(w), 'note none')),
    link('Zapłać w Koleo', summaryUrl(id)));

  const button = el('button', 'Zarezerwuj', 'outline reserve');
  button.type = 'button';
  const message = el('div', '');
  button.onclick = async () => {
    if (reserving) return;
    reserving = true;
    button.disabled = true;
    const mine = attempt;
    let sent = false;
    let connectionId;
    let entry;
    message.replaceChildren(el('p', 'Sprawdzam miejsce i cenę…', 'note'));
    try {
      const ready = await prepareReservation(koleo, leg, stops, run, n);
      connectionId = ready.connectionId;
      if (mine !== attempt) return;
      const where = `wagon ${run.seats[0].carriage}, miejsca: ${run.seats.map((s) => s.seat).join(', ')}${run.seats[0].first ? ' (1 klasa)' : ''}`;
      const earlier = reservationsFor(localStorage, trainKey(leg)).map((r) => `UWAGA, masz już: ${r.text}`);
      const question = [
        route, where, ...earlier,
        `Pasażerowie: ${ready.passengers.join(', ')}`,
        `Cena: ${ready.price.toFixed(2).replace('.', ',')} zł`,
      ].join('\n');
      const agreed = await ask('Zarezerwować w Koleo?', question, 'Zarezerwuj');
      // Czekanie na odpowiedź: ekran mógł się w tym czasie zmienić.
      if (!agreed || mine !== attempt) { message.replaceChildren(); return; }
      message.replaceChildren(el('p', 'Rezerwuję…', 'note'));
      entry = rememberReservation(localStorage, trainKey(leg), `${route}, ${where}`);
      sent = true;
      const result = await koleo.reserve(connectionId, ready.body);
      if (!result?.reservation_id) throw new Error('Koleo nie podało numeru rezerwacji.');
      entry.confirm(result.reservation_id);
      done(result.reservation_id, result.warnings);
      showReservations(trainKey(leg));
    } catch (error) {
      connectionId ??= error.connectionId;
      // Bez jasnej odmowy (4xx) rezerwacja mogła powstać: nie ponawiamy.
      const unsure = sent && !(error.status >= 400 && error.status < 500);
      const nodes = [el('p', unsure ? `Nie wiadomo, czy rezerwacja powstała. Sprawdź „Moje bilety” w Koleo, zanim spróbujesz znowu. ${error.message}` : error.message, 'note none')];
      if (connectionId && !unsure) nodes.push(link('Wybierz bilet w Koleo', optionsUrl(connectionId)));
      message.replaceChildren(...nodes);
      if (unsure) button.hidden = true;
      else entry?.remove();
      showReservations(trainKey(leg));
    } finally {
      reserving = false;
      button.disabled = false;
    }
  };
  box.append(button, message);
  return box;
}

const HEAD = ['plan-train', 'plan-route', 'plan-date'];
const warsaw = (options) => new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', ...options }).format(new Date());

const notifier = window.Capacitor?.Plugins?.LocalNotifications;
const clock = (ms) => new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', hour: '2-digit', minute: '2-digit' }).format(ms);

$('plan-save').onclick = async () => {
  const mine = attempt;
  $('plan-save').disabled = true;
  const line = $('plan-line').cloneNode(true);
  line.querySelectorAll('.reserve-box').forEach((box) => box.remove());
  const id = trainKey(chosen.leg);
  const previous = savedPlans(localStorage).find((p) => p.id === id);
  const plan = {
    id,
    head: HEAD.map((id) => $(id).textContent),
    line: line.innerHTML, // nasz własny, już zakodowany DOM
    price: $('plan-price').querySelector('span') ? $('plan-price').innerHTML : '',
    koleo: $('plan-koleo').hidden ? '' : $('plan-koleo').href,
    at: warsaw({ day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }),
    notes: [],
  };
  const list = upcoming;
  savePlan(localStorage, plan); // najpierw plan: ma zostać nawet bez zgody na powiadomienia
  say('plan-save', 'Zapisane na telefonie');
  let message = 'Bez zmian miejsc przed Tobą, więc bez przypomnień.';
  try {
    await cancelReminders(notifier, previous?.notes);
    if (list.length) {
      savePlan(localStorage, { ...plan, notes: await scheduleReminders(notifier, id, list) });
      message = `Przypomnę o: ${list.map((r) => clock(r.at)).join(', ')} (wg rozkładu).`;
    }
  } catch (error) {
    message = `Plan zapisany, ale bez przypomnień. ${error.message}`;
  }
  $('plan-save').disabled = false;
  if (mine === attempt) say('plan-reminders', message);
};

function showSaved(plan) {
  $('plan-watch').hidden = true;
  $('start-box').hidden = true;
  say('plan-reminders', '');
  HEAD.forEach((id, i) => say(id, plan.head[i]));
  showReservations(plan.id);
  $('plan-line').innerHTML = plan.line;
  $('plan-price').innerHTML = plan.price;
  $('plan-koleo').href = plan.koleo;
  $('plan-koleo').hidden = !plan.koleo;
  $('plan-retry').hidden = true;
  $('plan-save').hidden = true;
  $('plan-delete').hidden = false;
  say('plan-status', `Zapisane ${plan.at}. Miejsca mogły się od tego czasu sprzedać.`);
  $('plan-delete').onclick = async () => {
    if (!await ask('Usunąć zapisany plan?', `${plan.head[0]}\n${plan.head[1]}`, 'Usuń plan')) return;
    cancelReminders(notifier, plan.notes).catch(() => {});
    deletePlan(localStorage, plan.id);
    history.back();
  };
}

function listSaved() {
  const plans = savedPlans(localStorage);
  $('saved-title').hidden = !plans.length;
  $('saved').replaceChildren(...plans.map((plan) => {
    const item = el('li', '');
    const button = el('button', '');
    button.type = 'button';
    button.append(el('strong', plan.head[0]), el('span', `${plan.head[1]}, ${plan.head[2]}`));
    button.onclick = () => { location.hash = `saved=${encodeURIComponent(plan.id)}`; };
    item.append(button);
    return item;
  }));
}

const runner = window.Capacitor?.Plugins?.CapacitorBackgroundRunner;

/** Jedyna droga do stanu w tle; ten sam kod sprawdza miejsca w apce i w tle. */
async function syncWatch(details = {}) {
  if (!runner) return;
  const session = JSON.parse(localStorage.getItem('session') ?? 'null');
  const state = await runner.dispatchEvent({ label: 'pl.bart.wolnetu.watch', event: 'sync', details: { session, ...details } });
  koleo.adopt(state.session);
  localStorage.setItem('watches', JSON.stringify(state.watches ?? []));
  if (state.backgroundAt) localStorage.setItem('watch-background', state.backgroundAt);
  listWatches();
}

async function checkNow() {
  const count = JSON.parse(localStorage.getItem('watches') ?? '[]').length;
  if (!count) return syncWatch();
  say('watch-status', 'Sprawdzam…');
  try {
    await syncWatch({ check: true });
    say('watch-status', '');
  } catch (error) {
    say('watch-status', `Nie udało się sprawdzić. ${error.message}`);
  }
}

function listWatches() {
  const watches = JSON.parse(localStorage.getItem('watches') ?? '[]');
  $('watch-section').hidden = !watches.length;
  const background = Number(localStorage.getItem('watch-background'));
  say('watch-background', background ? `Ostatnio w tle: ${clock(background)}.` : 'W tle jeszcze nie sprawdzano.');
  $('watches').replaceChildren(...watches.map((w) => {
    const item = el('li', '');
    const title = el('div', '', 'watch-title');
    title.append(`${w.time} `, el('strong', w.label));
    item.append(title, el('div', `${w.route}, ${w.date}`));
    const checked = w.checkedAt ? `Sprawdzone ${clock(w.checkedAt)}.` : 'Jeszcze nie sprawdzone.';
    if (w.found) item.append(el('p', `Zwolniło się: ${w.found}`, 'note swap'), el('div', checked));
    else item.append(el('div', w.checkedAt ? `Na razie brak miejsc. ${checked}` : checked));
    if (w.error) item.append(el('div', `Ostatnia próba nieudana: ${w.error}`, 'watch-error'));
    const open = el('button', 'Zobacz plan');
    open.type = 'button';
    open.onclick = () => {
      document.querySelector(`[name=people][value="${w.people}"]`).checked = true;
      openPlan(w.leg, w.label);
    };
    const remove = el('button', 'Przestań obserwować', 'outline');
    remove.type = 'button';
    remove.onclick = () => syncWatch({ remove: w.id }).catch((error) => say('watch-status', error.message));
    item.append(open, remove);
    return item;
  }));
}

$('watch-now').onclick = checkNow;

$('plan-watch').onclick = async () => {
  const { stops, leg, label, people: n } = pending;
  $('plan-watch').disabled = true;
  try {
    if (!runner) throw new Error('Obserwowanie działa tylko w apce na telefonie.');
    const watched = JSON.parse(localStorage.getItem('watches') ?? '[]');
    if (watched.length >= MAX_WATCHES && !watched.some((w) => w.id === trainKey(leg))) {
      throw new Error(`Można obserwować najwyżej ${MAX_WATCHES} pociągów.`);
    }
    if ((await notifier.requestPermissions()).display !== 'granted') throw new Error('Brak zgody na powiadomienia.');
    await syncWatch({ add: {
      id: trainKey(leg), trainId: leg.train_id, from: stops[0].station_id, to: stops.at(-1).station_id,
      departure: stops[0].departure, time: stops[0].departure.slice(11, 16), people: n, label, leg,
      route: `${await stationName(stops[0].station_id)} – ${await stationName(stops.at(-1).station_id)}`,
      date: `${stops[0].departure.slice(8, 10)}.${stops[0].departure.slice(5, 7)}`,
      found: null,
    } });
    say('plan-watch', 'Obserwuję. Sprawdzam co ok. 15 min.');
  } catch (error) {
    say('plan-watch', error.message);
  }
  $('plan-watch').disabled = false;
};

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncWatch().catch(() => {}).then(checkNow).catch(() => {});
  else syncWatch().catch(() => {}); // tło dostaje świeży token
});

// Ekrany to #login i #plan, więc systemowe „wstecz” wraca samo (wtyczka @capacitor/app).
function route() {
  if ($('popup').open) $('popup').close(''); // „wstecz” to rezygnacja
  const login = location.hash === '#login' && !koleo.loggedIn;
  const plan = location.hash === '#plan' && koleo.loggedIn && Boolean(chosen);
  const stored = location.hash.startsWith('#saved=')
    && savedPlans(localStorage).find((p) => p.id === decodeURIComponent(location.hash.slice(7)));
  $('home').hidden = login || plan || Boolean(stored);
  $('login-screen').hidden = !login;
  $('plan-screen').hidden = !plan && !stored;
  attempt++;
  listSaved();
  if (plan) showPlan();
  if (stored) showSaved(stored);
}
$('plan-back').onclick = () => history.back();
$('plan-retry').onclick = showPlan;
addEventListener('hashchange', route);
const leaveLogin = () => { if (location.hash === '#login') history.back(); };

function showAccount(message = koleo.loggedIn ? '' : 'Najpierw się zaloguj.') {
  say('account', koleo.loggedIn ? 'Połączone z Koleo (Wyloguj)' : 'Zaloguj do Koleo');
  say('account-status', message);
}

// GET /user potwierdza, że token nadal działa. Danych konta nie pokazujemy.
async function checkAccount() {
  showAccount();
  if (!koleo.loggedIn) return;
  try {
    await koleo.user();
  } catch (error) {
    showAccount(koleo.loggedIn ? explain(error) : undefined);
  }
}

$('account').onclick = async () => {
  if (!koleo.loggedIn) { location.hash = 'login'; return; }
  if (!await ask('Wylogować z Koleo?', 'Żeby znów sprawdzać miejsca, trzeba będzie zalogować się od nowa.', 'Wyloguj')) return;
  const done = koleo.logout();
  syncWatch({ logout: true }).catch(() => {});
  showAccount();
  await done.catch(() => showAccount('Wylogowano na tym telefonie. Koleo nie potwierdziło unieważnienia.'));
};

$('back').onclick = leaveLogin;

$('login').onsubmit = async (event) => {
  event.preventDefault();
  $('login-go').disabled = true;
  say('login-status', 'Loguję…');
  try {
    await koleo.login($('email').value.trim(), $('password').value);
    $('password').value = '';
    say('login-status', '');
    leaveLogin();
    await checkAccount();
  } catch (error) {
    say('login-status', error.body?.error === 'invalid_grant' ? 'Zły e-mail lub hasło.' : explain(error));
  }
  $('login-go').disabled = false;
};

// Przy braku wydania lub prywatnym repo GitHub odpowiada 404 i nic nie pokazujemy.
async function checkUpdate() {
  const res = await fetch('https://api.github.com/repos/Michalij/wolne-tu/releases/latest');
  if (!res.ok) return;
  const release = await res.json();
  if (newer(release.tag_name, VERSION)) {
    $('update-link').href = release.html_url;
    $('update').hidden = false; // link zostaje, gdy ktoś wybierze „Później”
    const version = release.tag_name.slice(1);
    if (await ask('Jest nowa wersja', `Wolne tu? ${version} czeka na GitHubie. Masz ${VERSION}.`, 'Pobierz', 'Później')) {
      $('update-link').click();
    }
  }
}

// Lekkie rozciągnięcie przy ciągnięciu poza górę lub dół; WebView sam kończy na sztywno.
let pullFrom = 0;
let stretched;
addEventListener('touchstart', (e) => { pullFrom = e.touches[0].clientY; }, { passive: true });
addEventListener('touchmove', (e) => {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const y = e.touches[0].clientY;
  const pull = y - pullFrom;
  const top = pull > 0 && scrollY <= 0;
  const bottom = pull < 0 && scrollY + innerHeight >= document.documentElement.scrollHeight - 1;
  if (!top && !bottom) {
    pullFrom = y; // liczymy dopiero od krawędzi
    release();
    return;
  }
  stretched = document.querySelector('body > div:not([hidden])');
  stretched.style.transition = '';
  stretched.style.transformOrigin = top ? '50% 0' : '50% 100%';
  stretched.style.transform = `scaleY(${1 + 0.05 * (1 - Math.exp(-Math.abs(pull) / 250))})`;
}, { passive: true });
function release() {
  if (!stretched) return;
  stretched.style.transition = 'transform .3s ease-out';
  stretched.style.transform = '';
  stretched = undefined;
}
addEventListener('touchend', release);
addEventListener('touchcancel', release);

listWatches();
listFavourites();
route();
// Najpierw token z tła (mógł się odświeżyć), dopiero potem pytania do Koleo.
syncWatch().catch(() => {}).then(checkAccount).then(checkNow).catch(() => {});
checkUpdate().catch(() => {});
loadStations().catch((error) => say('status', explain(error)));
