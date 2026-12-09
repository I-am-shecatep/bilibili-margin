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
    const workspaceManifest = JSON.parse(read('public/manifest.json'));
    const { zhGroups, enGroups } = validateRelease({
      manifest: workspaceManifest,
      pkg: JSON.parse(read('package.json')),
      changelogZh: read('CHANGELOG.md'),
      changelogEn: read('CHANGELOG.en.md'),
    });

    expect(Number.parseInt(workspaceManifest.minimum_chrome_version, 10)).toBeGreaterThanOrEqual(111);
    expect(zhGroups.length).toBeGreaterThan(0);
    expect(enGroups.length).toBeGreaterThan(0);
  });

  it('requires minimum_chrome_version >= 111 when static MAIN world content scripts are declared', () => {
    const mainScript = [{ matches: ['https://live.bilibili.com/*'], js: ['liveScSource.js'], world: 'MAIN' }];
    expect(() => validateRelease({
      ...release,
      manifest: { ...manifest, minimum_chrome_version: '110', content_scripts: mainScript },
    })).toThrow(/minimum_chrome_version must be at least 111/);
    expect(() => validateRelease({
      ...release,
      manifest: { ...manifest, content_scripts: mainScript },
    })).toThrow(/minimum_chrome_version must be at least 111/);
    expect(validateRelease({
      ...release,
      manifest: { ...manifest, minimum_chrome_version: '111', content_scripts: mainScript },
    }).zhGroups).toHaveLength(1);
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
