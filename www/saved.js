// Plany zapisane na drogę: gotowy wygląd ekranu, żeby działał bez zasięgu.
const KEY = 'saved-plans';
export const savedPlans = (store) => JSON.parse(store.getItem(KEY) ?? '[]');
const write = (store, list) => store.setItem(KEY, JSON.stringify(list));
/** Ten sam pociąg nadpisuje poprzedni zapis. */
export const savePlan = (store, plan) => write(store, [...savedPlans(store).filter((p) => p.id !== plan.id), plan]);
export const deletePlan = (store, id) => write(store, savedPlans(store).filter((p) => p.id !== id));

export const favourites = (store) => JSON.parse(store.getItem('favourites') ?? '[]');
export const favouriteId = (from, to) => `${from.id}-${to.id}`; // kierunek ma znaczenie
/** Dodaje trasę, a gdy już jest, usuwa. */
export function toggleFavourite(store, from, to) {
  const id = favouriteId(from, to);
  const list = favourites(store);
  const rest = list.filter((f) => f.id !== id);
  store.setItem('favourites', JSON.stringify(rest.length < list.length ? rest : [...list, { id, from, to }]));
}
