import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

const rootDir = process.cwd();
const runBuild = process.argv.includes('--build');

function readFile(relativePath) {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

function pass(message) {
  console.log(`[PASS] ${message}`);
}

function fail(message, failures) {
  failures.push(message);
  console.log(`[FAIL] ${message}`);
}

async function runBuildCheck(failures) {
  try {
    const moduleUrl = `${pathToFileURL(path.join(rootDir, 'build-userscript.mjs')).href}?t=${Date.now()}`;
    await import(moduleUrl);
    pass('构建命令通过');
    return true;
  } catch (error) {
    fail(`构建命令失败（${error.message}）`, failures);
    return false;
  }
}

async function runNodeScriptCheck(relativePath, description, failures) {
  try {
    const moduleUrl = `${pathToFileURL(path.join(rootDir, relativePath)).href}?t=${Date.now()}`;
    await import(moduleUrl);
    pass(description);
    return true;
  } catch (error) {
    fail(`${description} 失败（${error.message}）`, failures);
    return false;
  }
}

function checkUserscript(scriptPath, source, failures) {
  try {
    const script = new vm.Script(source, { filename: scriptPath });
    pass(`语法检查 ${scriptPath} 通过`);
    // 执行真实产物到 DOMContentLoaded 注册，捕捉只做语法检查无法发现的声明顺序错误。
    let starts = 0;
    const location = new URL('https://offline.invalid/');
    const inject = document => script.runInNewContext({
      location, URL, URLSearchParams, IntersectionObserver: class {}, matchMedia: () => ({ matches: false }),
      window: { location, addEventListener() {} }, document
    }, { timeout: 3000 });
    const tab = () => ({
        readyState: 'loading',
        addEventListener(type, listener) {
          if (type === 'DOMContentLoaded' && typeof listener === 'function') starts++;
        }
    });
    const first = tab();
    inject(first);
    inject(first);
    if (starts !== 1) throw new Error(`同一文档的启动监听注册了 ${starts} 次`);
    inject(tab());
    if (starts !== 2) throw new Error('新标签页没有独立安装启动监听');
    pass('产物顶层初始化、同页重复注入与跨文档启动监听注册');
  } catch (error) {
    fail(`脚本语法或顶层初始化失败（${error.message}）`, failures);
  }
}

function extractVersion(content, pattern, label, failures) {
  const match = content.match(pattern);
  if (!match) {
    fail(`无法解析 ${label}`, failures);
    return '';
  }
  return match[1];
}

const failures = [];

const header = readFile('src/entry/header.js');
const settingsNavbar = readFile('src/modules/settings-navbar.js');
const settingsModal = readFile('src/modules/settings-modal.js');
const searchUi = readFile('src/modules/search-ui.js');
const uiTranslation = readFile('src/modules/ui-translation.js');
const contentTranslation = readFile('src/modules/content-translation.js');
const buildScript = readFile('build-userscript.mjs');
const projectReadme = readFile('nhentai Pro.md');
// AGENTS.md 为本地 AI 手册，可不纳入仓库；存在时才校验其中的版本引用
const agentsPath = path.join(rootDir, 'AGENTS.md');
const agentsDoc = fs.existsSync(agentsPath) ? fs.readFileSync(agentsPath, 'utf8') : '';

const headerVersion = extractVersion(header, /@version\s+([0-9.]+)/, 'header 版本号', failures);
// 设置面板角标与导出版本在源码中只写占位符，由构建注入 header 的 @version。
const VERSION_TOKEN = '__NH_VERSION__';
const versionPlaceholders = [
  ['导出版本', settingsModal, `version: '${VERSION_TOKEN}'`],
  ['设置面板角标', settingsModal, `<span class="version">v${VERSION_TOKEN}</span>`]
];
// 产物文件名固定、不带版本号：GitHub raw 的 @updateURL 依赖稳定路径
const expectedMainScript = 'nhentai-pro.user.js';
const buildOutputMatch = buildScript.match(/const outputFile = '([^']+)';/);
const buildOutputFile = buildOutputMatch ? buildOutputMatch[1] : '';
const headerUpdateUrlCount = header
  .split(/\r?\n/)
  .filter(line => /^\/\/ @(updateURL|downloadURL)\s/.test(line) && line.trimEnd().endsWith(`/nhentai/${expectedMainScript}`))
  .length;
const readmeBadgeVersion = extractVersion(projectReadme, /Version-([0-9.]+)-ed2553/, 'README 版本徽章', failures);

let agentsVersion = '';
const declaresVersion = /现为\s*\*?\*?\d|主线\s+\d+\./.test(agentsDoc);
if (declaresVersion) {
  agentsVersion = extractVersion(agentsDoc, /现为 \*\*([0-9.]+)\*\*/, 'AGENTS 当前版本号', failures);
} else {
  pass('本地手册未声明版本，使用 header 与说明徽章校验');
}

const rootFiles = fs.readdirSync(rootDir, { withFileTypes: true });
const rootUserScripts = rootFiles
  .filter(entry => entry.isFile() && /\.user\.js$/.test(entry.name))
  .map(entry => entry.name)
  .sort();

const requiredFiles = [
  expectedMainScript,
  'build-userscript.mjs',
  'src/entry/header.js',
  'src/entry/startup.js',
  'tools/nhentai-stay-check.user.js',
  'src/modules/gm-compat.js',
  'src/modules/tag-aliases.js',
  'src/modules/settings-navbar.js',
  'src/modules/settings-modal.js',
  'src/modules/detail-blacklist.js',
  'src/modules/user-settings-blacklist.js',
  'src/modules/search-ui.js',
  'src/modules/ui-translation.js',
  'src/modules/content-translation.js',
  'src/modules/favorite-service.js',
  'src/modules/detail-explore.js',
  'src/modules/gallery-blocklist.js',
  'src/modules/preferred-tag-ids.js',
  'src/modules/gallery-filters.js',
  'src/modules/blocklist-panel.js',
  'src/modules/reader-thumbnails.js',
  'src/modules/reading-library-ui.js',
  'src/modules/reading-mode.js',
  'src/modules/shortcuts-help.js',
  'src/modules/image-loader.js',
  'tools/check-config-migration.mjs',
  'tools/check-gm-compat.mjs',
  'tools/check-image-loader.mjs',
  'tools/check-search-behavior.mjs',
  'tools/check-tag-aliases-and-shortcuts.mjs',
  'tools/check-reading-library-ui.mjs',
  'tools/check-gallery-blocklist-filters.mjs',
  'tools/check-reader-thumbnails.mjs',
  'tools/check-favorite-and-explore.mjs',
  'src/modules/reader-policy.js',
  'src/modules/reader-progress.js',
  'src/modules/page-bookmarks.js',
  'src/modules/reader-view.js',
  'src/modules/reader-images.js',
  'src/modules/preview-session.js',
  'src/modules/preview-seek.js',
  'src/modules/preview-modal.js',
  'src/modules/github-sync-data.js',
  'src/modules/github-sync-state.js',
  'src/modules/github-sync.js',
  'tools/check-github-sync.mjs',
  'tools/check-browser-regression.mjs',
  'tools/check-browser-fixture.mjs',
  'src/styles/base.css',
  'src/styles/reader.css',
  'src/styles/preview.css',
  'src/styles/diagnostics.css',
  'src/styles/library.css',
  'src/styles/filters.css',
  'src/styles/blocklist.css',
  'src/styles/explore.css',
  'src/modules/gallery-meta.js',
  'src/modules/gallery-meta-transport.js',
  'src/modules/gallery-meta-queue-policy.js',
  'tools/self-check.mjs',
  'tools/check-gallery-meta-interface.mjs',
  'tools/check-gallery-meta-queue-policy.mjs',
  'tools/check-ehtag-gender-merge.mjs',
  'tools/translate_tags.py',
  'nhentai Pro.md'
];

requiredFiles.forEach(relativePath => {
  if (fs.existsSync(path.join(rootDir, relativePath))) {
    pass(`存在 ${relativePath}`);
  } else {
    fail(`缺少 ${relativePath}`, failures);
  }
});

if (rootUserScripts.length === 1 && rootUserScripts[0] === expectedMainScript) {
  pass(`根目录主脚本唯一且名称正确：${expectedMainScript}`);
} else {
  fail(`根目录主脚本状态异常：${rootUserScripts.join(', ') || '无'}`, failures);
}

if (/^\/\/ @run-at\s+document-start\s*$/m.test(header) && !/^\/\/ @require\s/m.test(header)) {
  pass('无需远程依赖即可在文档开始时监听当前标签页');
} else {
  fail('启动诊断必须在远程依赖和 DOM 就绪之前可用', failures);
}

if (buildOutputFile === expectedMainScript) {
  pass(`构建输出文件名固定为 ${expectedMainScript}`);
} else {
  fail(`构建输出文件名应为 ${expectedMainScript}，实际为 ${buildOutputFile || 'N/A'}`, failures);
}

if (headerUpdateUrlCount === 2) {
  pass('@updateURL / @downloadURL 均指向固定产物文件名');
} else {
  fail(`@updateURL / @downloadURL 未同时指向 nhentai/${expectedMainScript}`, failures);
}

const versions = [
  ['header', headerVersion],
  ['readme.badge', readmeBadgeVersion]
];
if (declaresVersion) {
  versions.push(['agents', agentsVersion]);
}

const uniqueVersions = Array.from(new Set(versions.map(([, version]) => version).filter(Boolean)));
if (uniqueVersions.length === 1 && uniqueVersions[0] === headerVersion) {
  pass(`版本一致：${headerVersion}`);
} else {
  fail(`版本不一致：${versions.map(([name, version]) => `${name}=${version || 'N/A'}`).join(', ')}`, failures);
}

versionPlaceholders.forEach(([label, source, expected]) => {
  if (source.includes(expected)) {
    pass(`${label} 使用版本占位符`);
  } else {
    fail(`${label} 未使用 ${VERSION_TOKEN} 占位符`, failures);
  }
});

if (runBuild || process.argv.includes('--check')) {
  await runBuildCheck(failures);
}

const builtScript = fs.existsSync(path.join(rootDir, expectedMainScript)) ? readFile(expectedMainScript) : '';
if (builtScript.includes(VERSION_TOKEN)) {
  fail(`产物中残留未替换的 ${VERSION_TOKEN}`, failures);
} else if (
  builtScript.includes(`// @version ${headerVersion}`)
  && builtScript.includes(`version: '${headerVersion}'`)
  && ['nHentai Pro 设置','nHentai Pro Settings'].every(title => settingsNavbar.includes(`"title": "${title}"`))
  && builtScript.includes(`<span class="version">v${headerVersion}</span>`)
) {
  pass(`产物已注入版本号 ${headerVersion}`);
} else {
  fail(`产物中的版本号与 header 不一致（应为 ${headerVersion}）`, failures);
}

await runNodeScriptCheck('tools/check-browser-regression.mjs', '离线回归模块及模拟页加载', failures);
checkUserscript(expectedMainScript, builtScript, failures);
try {
  const probePath = 'tools/nhentai-stay-check.user.js';
  const probe = readFile(probePath);
  new vm.Script(probe, { filename: probePath });
  const grants = [...probe.matchAll(/^\/\/ @grant\s+(\S+)/gm)].map(match => match[1]);
  if (grants.length !== 1 || grants[0] !== 'none' || /^\/\/ @(?:connect|require|resource)\s/m.test(probe)
      || /\b(?:fetch|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|cookie)\b/.test(probe)) {
    throw Error('独立检测脚本不能依赖扩展权限、网络、账号或持久存储');
  }
  pass('独立 Stay 检测脚本语法及权限检查');
} catch (error) {
  fail(`检测脚本检查失败（${error.message}）`, failures);
}
await runNodeScriptCheck('tools/check-gm-compat.mjs', 'GM 同步与异步兼容性检查', failures);
await runNodeScriptCheck('tools/check-config-migration.mjs', '配置与 DOM 兼容性检查', failures);
await runNodeScriptCheck('tools/check-image-loader.mjs', '图片调度与阅读器检查', failures);
await runNodeScriptCheck('tools/check-search-behavior.mjs', '搜索表单与联想行为检查', failures);
await runNodeScriptCheck('tools/check-github-sync.mjs', 'GitHub 私有仓库同步离线检查 G01–G28', failures);
await runNodeScriptCheck('tools/check-tag-aliases-and-shortcuts.mjs', '个人标签别名与快捷键总览检查', failures);
await runNodeScriptCheck('tools/check-reading-library-ui.mjs', '阅读中心与续读检查', failures);
await runNodeScriptCheck('tools/check-gallery-blocklist-filters.mjs', '单本拉黑与列表筛选检查', failures);
await runNodeScriptCheck('tools/check-reader-thumbnails.mjs', '阅读器缩略图与跳页返回检查', failures);
await runNodeScriptCheck('tools/check-favorite-and-explore.mjs', '快捷收藏与详情组合搜索检查', failures);
await runNodeScriptCheck(
  'tools/check-reader-interface.mjs',
  '阅读器兼容性检查',
  failures
);
await runNodeScriptCheck(
  'tools/check-gallery-meta-interface.mjs',
  'GalleryMeta interface 结构检查',
  failures
);
await runNodeScriptCheck(
  'tools/check-gallery-meta-queue-policy.mjs',
  'GalleryMeta 队列策略特征测试',
  failures
);
await runNodeScriptCheck(
  'tools/check-ehtag-gender-merge.mjs',
  'EhTag gender 合并检查',
  failures
);

if (failures.length > 0) {
  console.log('');
  console.log(`[SUMMARY] ${failures.length} 项检查失败`);
  process.exit(1);
}

console.log('');
console.log('[SUMMARY] 全部检查通过');
