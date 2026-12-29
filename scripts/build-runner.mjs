// Silnik w tle nie obsługuje importów, więc sklejamy te same pliki, których używa apka.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const root = new URL('..', import.meta.url);
export const bundle = ['www/koleo.js', 'www/seats.js', 'www/watch.js', 'runner/main.js']
  .map((file) => readFileSync(new URL(file, root), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, ''))
  .join('\n');

mkdirSync(new URL('www/runners/', root), { recursive: true });
writeFileSync(new URL('www/runners/watch.js', root), bundle);
