// Część działająca w tle. Skrypt scripts/build-runner.mjs dokleja przed nią koleo.js, seats.js i watch.js.
const load = () => {
  const saved = CapacitorKV.get('state')?.value;
  return saved ? JSON.parse(saved) : { session: null, watches: [] };
};
const persist = (state) => CapacitorKV.set('state', JSON.stringify(state));

const notify = (notices) => {
  if (!notices.length) return;
  CapacitorNotifications.schedule(notices.map((n, i) => ({
    id: (Date.now() + i) % 2147483647, title: n.title, body: n.body, scheduleAt: new Date(Date.now() + 1000),
  })));
};

// Natywny klient bywa wybredny: PUT i POST muszą mieć treść.
const runnerFetch = (url, options) => fetch(url,
  options.method === 'GET' ? { method: 'GET', headers: options.headers } : { ...options, body: options.body ?? '' });

async function check() {
  const before = load();
  if (!before.session || !before.watches.length) return;
  let used = before.session.refreshToken;
  const store = {
    getItem: () => JSON.stringify(before.session),
    // Nowy token zapisujemy od razu: stary może już nie działać.
    setItem: (_, value) => { const state = load(); state.session = JSON.parse(value); used = state.session.refreshToken; persist(state); },
    removeItem: () => {
      const state = load();
      // Apka mogła w międzyczasie zapisać nowszy token.
      if (!state.session || state.session.refreshToken !== used) return;
      state.session = null;
      persist(state);
      notify([{ title: 'Wolne tu?', body: 'Zaloguj się ponownie, żeby dalej obserwować pociągi.' }]);
    },
  };
  const result = await checkWatches(createKoleo({ store, fetch: runnerFetch }), before.watches);
  // W trakcie sprawdzania użytkownik mógł coś usunąć albo dodać.
  const state = load();
  const checked = new Map(result.watches.map((w) => [w.id, w]));
  const seen = new Set(before.watches.map((w) => w.id));
  state.watches = state.watches.filter((w) => !seen.has(w.id) || checked.has(w.id)).map((w) => checked.get(w.id) ?? w);
  persist(state);
  notify(result.notices);
}

addEventListener('check', async (resolve, reject) => {
  try {
    // Osobny znacznik: dowód, że Android naprawdę budzi apkę w tle.
    persist({ ...load(), backgroundAt: Date.now() });
    await check();
    resolve();
  } catch (error) { reject(error); }
});

// Wymiana stanu z apką: sesja, dodanie, usunięcie, sprawdzenie na żądanie.
addEventListener('sync', async (resolve, reject, args) => {
  try {
    let state = load();
    if (args.logout) state = { session: null, watches: [] };
    else if (args.session && (!state.session || (args.session.expiresAt ?? 0) >= (state.session.expiresAt ?? 0))) state.session = args.session;
    if (args.add) state.watches = [...state.watches.filter((w) => w.id !== args.add.id), args.add].slice(-MAX_WATCHES);
    if (args.remove) state.watches = state.watches.filter((w) => w.id !== args.remove);
    persist(state);
    if (args.check) await check();
    resolve(load());
  } catch (error) {
    reject(error);
  }
});
