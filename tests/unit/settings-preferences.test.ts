import { describe, expect, it } from 'vitest';
import { DEFAULTS, type Settings } from '../../src/shared/settings';
import { SHADER_IDS } from '../../src/content/bg/shaders';
import { preferenceValue, resetPreferences, type Preference } from '../../src/content/ui/settings-preferences';

describe('settings row ownership', () => {
  const value = (s: Settings, key: Preference) => preferenceValue(s, key, settings => settings.headOrder);

  it('compares sets independently of order and treats an empty shader pool as all shaders', () => {
    const s: Settings = {
      ...DEFAULTS, classicSources: [...DEFAULTS.classicSources].reverse(), bg: { ...DEFAULTS.bg, pool: [...SHADER_IDS].reverse() },
      homeHide: ['date', 'views'], homeOrder: [DEFAULTS.homeOrder[0]],
    };
    for (const key of ['classicSources', 'homeOrder', { bg: 'pool' }, { homeHide: ['search'] }] satisfies Preference[]) {
      expect(value(s, key)).toEqual(value(DEFAULTS, key));
    }
    expect(value(s, { homeHide: ['views'] })).toEqual(['views']);
  });

  it('combines nested row resets into one partial patch and preserves unowned fields', () => {
    const s: Settings = { ...DEFAULTS, homeHide: ['date', 'refresh', 'views'], headHide: ['投稿', '搜索页命令按钮'] };
    expect(value(s, { headHide: ['搜索页命令按钮'] })).toEqual(['搜索页命令按钮']);
    expect(resetPreferences(s, [
      { homeHide: ['date'] }, { homeHide: ['views'] }, { headHide: ['搜索页命令按钮'] }, { bg: 'pool' }, { bg: 'intensity' },
      { filters: 'minViews' }, { filters: 'minDuration' }, 'hdrStrength',
    ])).toEqual({
      homeHide: ['refresh'], headHide: ['投稿'], bg: { pool: [], intensity: DEFAULTS.bg.intensity },
      filters: { minViews: 0, minDuration: 0 }, hdrStrength: DEFAULTS.hdrStrength,
    });
  });
});
