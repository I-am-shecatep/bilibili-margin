import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const zhCategories = new Set(['新增', '改进', '修复', '变更', '移除', '安全', '权限变化', '已弃用']);
const enCategories = new Set(['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security', 'Permissions']);

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function releaseGroups(changelog, file, heading, releaseLabel, categories) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex(line => heading.test(line));
  if (start === -1) throw new Error(`${file}: Missing release heading for ${releaseLabel} with the expected GitHub tag link and date`);

  const groups = [];
  let group;
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break;
    if (line.startsWith('### ')) {
      const title = line.slice(4).trim();
      if (!categories.has(title)) throw new Error(`${file}: Unknown release category "${title}" for ${releaseLabel}`);
      group = { title, items: [] };
      groups.push(group);
    } else if (group && line.startsWith('- ')) {
      const item = line.slice(2).trim();
      if (item) group.items.push(item);
    }
  }

  if (categories === zhCategories) {
    const emptyGroup = groups.find(({ items }) => !items.length);
    if (emptyGroup) throw new Error(`${file}: Release category "${emptyGroup.title}" has no bullet items for ${releaseLabel}`);
  }
  const populatedGroups = groups.filter(({ items }) => items.length);
  if (!populatedGroups.length) throw new Error(`${file}: No categorized release bullet items for ${releaseLabel}`);
  return populatedGroups;
}

export function validateRelease({ manifest, pkg, changelogZh, changelogEn }) {
  const { version_name: versionName, version } = manifest;
  if (typeof versionName !== 'string' || !/^\d+\.\d+\.\d+$/.test(versionName)) {
    throw new Error('public/manifest.json: version_name must be a three-part SemVer (X.Y.Z)');
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(version)) {
    throw new Error('public/manifest.json: version must be a three- or four-part Chromium numeric version');
  }
  if (pkg.version !== version) {
    throw new Error(`package.json: version ${pkg.version} must match manifest.version ${version}`);
  }
  const hasMainWorldScript = Array.isArray(manifest.content_scripts)
    && manifest.content_scripts.some(entry => entry?.world === 'MAIN');
  if (hasMainWorldScript) {
    const minChrome = Number.parseInt(String(manifest.minimum_chrome_version ?? ''), 10);
    if (!Number.isFinite(minChrome) || minChrome < 111) {
      throw new Error('public/manifest.json: minimum_chrome_version must be at least 111 when static MAIN world content scripts are declared');
    }
  }

  const releaseLabel = `v${versionName} (${version})`;
  const tagUrl = `https://github.com/jiuyang5354/bilibili-margin/releases/tag/v${version}`;
  const heading = new RegExp(
    String.raw`^## \[v${escapeRegex(versionName)}\]\(${escapeRegex(tagUrl)}\) · \d{4}-\d{2}-\d{2}(?: · .+)?$`,
  );
  return {
    zhGroups: releaseGroups(changelogZh, 'CHANGELOG.md', heading, releaseLabel, zhCategories),
    enGroups: releaseGroups(changelogEn, 'CHANGELOG.en.md', heading, releaseLabel, enCategories),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
    const [manifestJson, pkgJson, changelogZh, changelogEn] = await Promise.all([
      read('public/manifest.json'), read('package.json'), read('CHANGELOG.md'), read('CHANGELOG.en.md'),
    ]);
    const manifest = JSON.parse(manifestJson);
    const pkg = JSON.parse(pkgJson);
    const { zhGroups, enGroups } = validateRelease({ manifest, pkg, changelogZh, changelogEn });
    const counts = groups => `${groups.length} groups, ${groups.reduce((total, { items }) => total + items.length, 0)} items`;
    console.log(`Release check passed for v${manifest.version_name} (${manifest.version}): ZH ${counts(zhGroups)}; EN ${counts(enGroups)}`);
  } catch (error) {
    console.error(`Release check failed: ${error.message}`);
    process.exitCode = 1;
  }
}
