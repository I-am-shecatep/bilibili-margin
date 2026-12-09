/**
 * Four-way glass material choice (soft frosted / ultra-clear / prism / flat), bidirectionally mapped to the glass + glassPreset settings, plus the Chinese label for each option.
 * Shared by the settings panel and the music-mode UI; pure functions that never touch storage—persistence must go through saveSettings in settings.
 */
import type { Settings } from './settings';

export type GlassChoice = 'soft' | 'clear' | 'prism' | 'flat';
export const glassChoiceOf = (s: Pick<Settings, 'glass' | 'glassPreset'>): GlassChoice =>
  s.glass === 'flat' ? 'flat'
      : s.glass === 'liquid' && s.glassPreset === 'prism' ? 'prism'
        : s.glass === 'liquid' && s.glassPreset === 'clear' ? 'clear'
          : 'soft';
export const glassPatch = (choice: GlassChoice): Pick<Settings, 'glass' | 'glassPreset'> =>
    choice === 'flat' ? { glass: 'flat', glassPreset: 'clear' }
      : choice === 'clear' ? { glass: 'liquid', glassPreset: 'clear' }
        : choice === 'prism' ? { glass: 'liquid', glassPreset: 'prism' }
          : { glass: 'soft', glassPreset: 'clear' };

export const glassChoices: [GlassChoice, string][] = [['soft','柔和磨砂'],['clear','Apple 极清'],['prism','强折射棱镜'],['flat','简洁平面']];
