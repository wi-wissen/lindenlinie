// Baut public/icons.svg aus den benutzten Tabler Icons: `npm run icons`
import { readFileSync, writeFileSync } from 'node:fs';
const dir = 'node_modules/@tabler/icons/icons/';
const names = ['search', 'stack-2', 'current-location', 'route', 'star', 'filled/star', 'dots', 'chevron-left', 'arrows-maximize', 'x',
  'bus-stop', 'home', 'map-pin', 'history', 'walk', 'bike', 'scooter-electric', 'circle', 'circle-dot', 'arrows-sort', 'barrier-block', 'alert-triangle', 'briefcase', 'share', 'bell', 'calendar-plus', 'pencil', 'clock', 'check', 'plus', 'chevron-up', 'chevron-down', 'map', 'adjustments-horizontal', 'refresh'];
const symbols = names.map((name) => {
  const file = name.includes('/') ? name : `outline/${name}`;
  const svg = readFileSync(`${dir}${file}.svg`, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const paint = name.startsWith('filled/') ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const body = svg.replace(/^[\s\S]*?<svg[^>]*>|<\/svg>\s*$/g, '').replace(/\s*\n\s*/g, '');
  return `<symbol id="${name.replace('/', '-')}" viewBox="0 0 24 24" ${paint}>${body}</symbol>`;
});
writeFileSync('public/icons.svg', `<svg xmlns="http://www.w3.org/2000/svg"><!-- Tabler Icons, MIT, https://tabler.io/icons -->\n${symbols.join('\n')}\n</svg>\n`);
