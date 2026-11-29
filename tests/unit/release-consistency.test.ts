import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { validateRelease } from '../../scripts/release-check.mjs';

const manifest = { version_name: '0.7.5', version: '0.70.5' };
const tagUrl = `https://github.com/jiuyang5354/bilibili-margin/releases/tag/v${manifest.version}`;
const heading = `## [v${manifest.version_name}](${tagUrl}) · 2026-11-29`;
const release = {
  manifest,
  pkg: { version: manifest.version },
  changelogZh: `${heading} · 本次发布\n\n### 新增\n\n- 一项功能`,
  changelogEn: `${heading}\n\n### Added\n\n- A feature`,
};

describe('release consistency', () => {
  it('validates the current workspace changelogs and versions', () => {
    const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    const { zhGroups, enGroups } = validateRelease({
      manifest: JSON.parse(read('public/manifest.json')),
      pkg: JSON.parse(read('package.json')),
      changelogZh: read('CHANGELOG.md'),
      changelogEn: read('CHANGELOG.en.md'),
    });

    expect(zhGroups.length).toBeGreaterThan(0);
    expect(enGroups.length).toBeGreaterThan(0);
  });

  it('returns grouped items from only the current release', () => {
    const { zhGroups, enGroups } = validateRelease({
      ...release,
      changelogZh: `${release.changelogZh}\n\n## v0.7\n\n### 旧分类\n\n- 旧条目`,
      changelogEn: release.changelogEn.replaceAll('\n', '\r\n'),
    });

    expect(zhGroups).toEqual([{ title: '新增', items: ['一项功能'] }]);
    expect(enGroups).toEqual([{ title: 'Added', items: ['A feature'] }]);
  });

  it('rejects a two-part display version', () => {
    expect(() => validateRelease({ ...release, manifest: { ...manifest, version_name: '0.7' } }))
      .toThrow(/version_name must be a three-part SemVer/);
  });

  it('rejects an invalid Chromium version', () => {
    const version = '0.70.5-beta';
    expect(() => validateRelease({ ...release, manifest: { ...manifest, version }, pkg: { version } }))
      .toThrow(/Chromium numeric version/);
  });

  it('rejects a package version mismatch', () => {
    expect(() => validateRelease({ ...release, pkg: { version: '0.70.4' } }))
      .toThrow(/package\.json: version .* must match manifest\.version/);
  });

  it('rejects a release heading missing the correct GitHub tag link', () => {
    const changelogZh = release.changelogZh.replace(tagUrl, tagUrl.replace(manifest.version, manifest.version_name));
    expect(() => validateRelease({ ...release, changelogZh })).toThrow(/CHANGELOG\.md: Missing release heading/);
  });

  it('rejects a missing English release section', () => {
    expect(() => validateRelease({ ...release, changelogEn: '## Unreleased' }))
      .toThrow(/CHANGELOG\.en\.md: Missing release heading/);
  });

  it('rejects an English release without bullet items', () => {
    expect(() => validateRelease({ ...release, changelogEn: `${heading}\n\n### Added\n\n- ` }))
      .toThrow(/CHANGELOG\.en\.md: No categorized release bullet items/);
  });

  it('rejects a Chinese category without bullet items even if another category has items', () => {
    const changelogZh = `${release.changelogZh}\n\n### 修复\n\n修复说明`;
    expect(() => validateRelease({ ...release, changelogZh })).toThrow(/CHANGELOG\.md: Release category "修复" has no bullet items/);
  });

  it.each([
    ['changelogZh', '说明', /CHANGELOG\.md: Unknown release category/],
    ['changelogEn', 'Notes', /CHANGELOG\.en\.md: Unknown release category/],
  ] as const)('rejects an unknown category in %s', (key, title, error) => {
    expect(() => validateRelease({ ...release, [key]: `${release[key]}\n\n### ${title}\n\n- An item` })).toThrow(error);
  });
});
