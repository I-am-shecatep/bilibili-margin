/** Weather city search: purely local matching — the weather-cities table is loaded and indexed lazily on first call, then entries are scored and ranked across name forms such as exact, prefix, and substring matches */
import type { Loc } from '../../shared/weather-location';

const trimSuffix = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/[\s,，·/]/g, '').replace(/(?:特别行政区|自治区|省|市|区|县)$/, '');
const shortProvince = (s: string) => s.replace(/(?:壮族|回族|维吾尔)?自治区$|特别行政区$|省$|市$/, '');

interface IndexedCity {
  capital: number;
  index: number;
  direct: readonly [string, string];
  qualified: readonly [string, string, string, string, string, string];
  place: Loc & { region: string };
}

let cityIndex: IndexedCity[] | null = null;

async function getIndexedCities(): Promise<IndexedCity[]> {
  if (cityIndex) return cityIndex;
  const { CITIES } = await import('./weather-cities');
  cityIndex = CITIES.map((row, index) => {
    const [name, province, city, lat, lon, en, capital] = row;
    const place = trimSuffix(name), p = shortProvince(province), c = trimSuffix(city);
    const label = capital && place === c ? city : name;
    const region = [...new Set([province, city, '中国'])].filter(s => s !== label).join(' · ');
    return {
      capital,
      index,
      direct: [place, trimSuffix(en)],
      qualified: [p + place, trimSuffix(province + name), c + place, trimSuffix(city + name), p + c + place, trimSuffix(province + city + name)],
      place: { name: label, lat, lon, region },
    };
  });
  return cityIndex;
}

/** Compact city/coordinate facts are loaded only when needed, not with the initial page. */
export async function localCities(query: string, n: number): Promise<(Loc & { region: string })[]> {
  const q = trimSuffix(query);
  if (q.length < 2) return [];
  const entries = await getIndexedCities();
  const district = /[区县]$/.test(query);
  const hits: { score: number; index: number; place: Loc & { region: string } }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    if (district && item.capital) continue;
    const { direct, qualified } = item;
    let score = 0;
    if (qualified.includes(q)) score = 1200;
    else if (direct[0] === q || direct[1] === q) score = 1000;
    else {
      let prefix = false;
      for (let j = 0; j < 2; j++) { if (direct[j].startsWith(q)) { prefix = true; break; } }
      if (!prefix) for (let j = 0; j < 6; j++) { if (qualified[j].startsWith(q)) { prefix = true; break; } }
      if (prefix) score = 700;
      else {
        let sub = false;
        for (let j = 0; j < 2; j++) { if (direct[j].includes(q)) { sub = true; break; } }
        if (!sub) for (let j = 0; j < 6; j++) { if (qualified[j].includes(q)) { sub = true; break; } }
        if (sub) score = 400;
      }
    }
    if (!score) continue;
    hits.push({ score: score + item.capital * 30, index: item.index, place: item.place });
  }
  hits.sort((a, b) => b.score - a.score || a.index - b.index);
  return hits.slice(0, n).map(r => r.place);
}
