/**
 * Settings preference utilities: flattens nested settings (bg.* / filters.* / headHide / homeHide) into nameable, comparable preference keys,
 * backing the settings page's "show changed only" filter and one-click reset to defaults.
 */
import { DEFAULTS, HOME_BITS, normalizeHomeOrder, type HomeBit, type Settings, type SettingsWrite } from '../../shared/settings';
import { SHADER_IDS } from '../bg/shaders';

export type Preference = Exclude<keyof Settings, 'bg' | 'filters' | 'homeHide'>
  | { bg: keyof Settings['bg'] } | { filters: keyof Settings['filters'] } | { homeHide: HomeBit[] } | { headHide: string[] };

const asSet = (values: readonly string[]) => [...new Set(values)].sort();

export function preferenceName(key: Preference): string {
  if (typeof key === 'string') return key;
  if ('filters' in key) return `filters.${key.filters}`;
  if ('bg' in key) return `bg.${key.bg}`;
  if ('headHide' in key) return key.headHide.map(item => `headHide.${item}`).join(' ');
  return key.homeHide.map(bit => `homeHide.${bit}`).join(' ');
}

export function preferenceValue(s: Settings, key: Preference, headOrder: (s: Settings) => string[]): unknown {
  if (typeof key === 'string') {
    if (key === 'headOrder') return headOrder(s);
    if (key === 'homeOrder') return normalizeHomeOrder(s.homeOrder);
    if (key === 'pageOff' || key === 'headHide' || key === 'classicSources') return asSet(s[key]);
    return s[key];
  }
  if ('filters' in key) return s.filters[key.filters];
  if ('headHide' in key) return asSet(s.headHide.filter(item => key.headHide.includes(item)));
  if ('homeHide' in key) return asSet(s.homeHide.filter(bit => key.homeHide.includes(bit)));
  if (key.bg === 'pool') return asSet(s.bg.pool?.length ? s.bg.pool : SHADER_IDS);
  return s.bg[key.bg];
}

/** One partial write, even when several rows own different parts of the same object or set. */
export function resetPreferences(s: Settings, keys: Preference[]): SettingsWrite['patch'] {
  const patch: SettingsWrite['patch'] = {};
  for (const key of keys) {
    if (typeof key === 'string') Object.assign(patch, { [key]: DEFAULTS[key] });
    else if ('bg' in key) patch.bg = { ...patch.bg, [key.bg]: key.bg === 'pool' ? DEFAULTS.bg.pool ?? [] : DEFAULTS.bg[key.bg] };
    else if ('filters' in key) patch.filters = { ...patch.filters, [key.filters]: DEFAULTS.filters[key.filters] };
    else if ('headHide' in key) {
      const hidden = patch.headHide ?? s.headHide;
      patch.headHide = hidden.filter(item => !key.headHide.includes(item) || DEFAULTS.headHide.includes(item));
    }
    else {
      const hidden = patch.homeHide ?? s.homeHide;
      patch.homeHide = HOME_BITS.filter(bit => (key.homeHide.includes(bit) ? DEFAULTS.homeHide : hidden).includes(bit));
    }
  }
  return patch;
}
