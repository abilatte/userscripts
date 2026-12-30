import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const rootDir = process.cwd();

const sourceFiles = [
  'src/entry/header.js',
  'src/entry/open.js',
  'src/entry/startup.js',
  'src/modules/gm-compat.js',
  'src/modules/reader-policy.js',
  'src/modules/config-foundation.js',
  'src/modules/core-cache.js',
  'src/modules/dom-utils.js',
  'src/modules/nhentai-bridge.js',
  'src/modules/cdn-utils.js',
  'src/modules/gallery-normalize.js',
  'src/styles/base.css',
  'src/styles/reader.css',
  'src/styles/preview.css',
  'src/styles/diagnostics.css',
  'src/styles/library.css',
  'src/styles/filters.css',
  'src/styles/blocklist.css',
  'src/styles/explore.css',
  'src/modules/styles-utils.js',
  'src/modules/db.js',
  'src/modules/tag-aliases.js',
  'src/modules/settings-navbar.js',
  'src/modules/settings-modal.js',
  'src/modules/detail-blacklist.js',
  'src/modules/user-settings-blacklist.js',
  'src/modules/search-ui.js',
  'src/modules/ui-translation.js',
  'src/modules/content-translation.js',
  'src/modules/gallery-runtime-bridge.js',
  'src/modules/infinite-scroll.js',
  'src/modules/gallery-meta-core.js',
  'src/modules/gallery-meta-transport.js',
  'src/modules/gallery-meta-queue-policy.js',
  'src/modules/gallery-meta-resolver.js',
  'src/modules/gallery-meta-request-queue.js',
  'src/modules/gallery-meta-viewport.js',
  'src/modules/gallery-meta.js',
  'src/modules/image-loader.js',
  'src/modules/reader-progress.js',
  'src/modules/page-bookmarks.js',
  'src/modules/gallery-blocklist.js',
  'src/modules/preferred-tag-ids.js',
  'src/modules/gallery-filters.js',
  'src/modules/blocklist-panel.js',
  'src/modules/favorite-service.js',
  'src/modules/detail-explore.js',
  'src/modules/reading-library-ui.js',
  'src/modules/reader-view.js',
  'src/modules/reader-images.js',
  'src/modules/reader-thumbnails.js',
  'src/modules/reading-mode.js',
  'src/modules/shortcuts-help.js',
  'src/modules/diagnostics.js',
  'src/modules/preview-session.js',
  'src/modules/preview-seek.js',
  'src/modules/preview-modal.js',
  'src/modules/preview.js',
  'src/modules/github-sync-data.js',
  'src/modules/github-sync-state.js',
  'src/modules/github-sync.js',
  'src/modules/list-tools.js',
  'src/modules/experience.js',
  'src/modules/bootstrap.js',
];

const outputFile = 'nhentai-pro.user.js';

function readSourceFile(relativePath) {
  const absolutePath = path.join(rootDir, relativePath);
  return fs.readFileSync(absolutePath, 'utf8').replace(/\r\n/g, '\n');
}

// 版本号只在 header.js 的 @version 维护；其余源码用 __NH_VERSION__ 占位，构建时统一注入。
const VERSION_TOKEN = '__NH_VERSION__';
const versionMatch = readSourceFile('src/entry/header.js').match(/^\/\/ @version\s+([0-9.]+)\s*$/m);
if (!versionMatch) {
  throw new Error('[build-userscript] 无法从 src/entry/header.js 解析 @version');
}
const version = versionMatch[1];

function compileSource(relativePath) {
  const text = readSourceFile(relativePath);
  if (!relativePath.endsWith('.css')) return text;

  // CSS 与脚本一并打包。转义模板字符，保留多行以便核对产物差异。
  const name = path.basename(relativePath, '.css');
  if (!/^[a-z][a-zA-Z0-9]*$/.test(name)) throw new Error(`无效样式模块名：${name}`);
  const css = text.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');
  return '    const ' + name + 'Css = `\n' + css + '`;';
}

const combined = sourceFiles
  .map(compileSource)
  .join('\n')
  .replace(/\n{3,}/g, '\n\n')
  .split(VERSION_TOKEN)
  .join(version);
const buildId = createHash('sha256').update(combined).digest('hex').slice(0, 10);
const output = combined.replaceAll('__NH_BUILD_ID__', buildId);

if (process.argv.includes('--check')) {
  if (readSourceFile(outputFile) !== output) throw new Error('产物与源码不一致，请核对差异后重新构建');
  console.log('[build-userscript] 产物与源码一致');
} else {
  fs.writeFileSync(path.join(rootDir, outputFile), output, 'utf8');
  console.log(`[build-userscript] 已生成 ${outputFile}（v${version}）`);
}
