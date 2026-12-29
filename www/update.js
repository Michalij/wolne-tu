// Tag wydania ("v1.10") kontra wersja apki ("1.9"): porównanie liczbowe po kropkach.
export const newer = (tag, version) => tag.slice(1).localeCompare(version, undefined, { numeric: true }) > 0;
