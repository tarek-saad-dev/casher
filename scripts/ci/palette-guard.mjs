import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Count literal occurrences per file rather than edited lines: formatting and
// moving a class within a file are not new debt; adding a second use is.
const hue = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const utility = 'bg|text|border(?:-[trblsexy])?|ring(?:-offset)?|outline|fill|stroke|from|via|to|shadow|decoration|caret|accent|divide|placeholder';
const classes = new RegExp('(?<![\\w-])(?:' + utility + ')-(?:' + '(?:' + hue + ')-\\d{2,3}|black|white)(?:\\/(?:\\d+|\\[[^\\]\\r\\n]+\\]))?(?![\\w-])', 'gi');
const arbitrary = new RegExp('(?<![\\w-])(?:' + utility + ')-\\[[^\\]\\r\\n]*(?:#[0-9a-f]{3,8}\\b|(?:rgba?|hsla?|oklch|oklab)\\(\\s*[-+.]?\\d)[^\\]\\r\\n]*\\]', 'gi');
const literals = /(?:\b(?:background(?:Color|Image)?|color|fill|stroke|borderColor|outlineColor|boxShadow|textShadow|stopColor)\s*[:=]\s*["'])([^"'\r\n]+)["']/gi;
const colorValues = /#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab)\(\s*[-+.]?\d[^)]*\)/gi;
const cssValues = /(?:^|[;{])\s*(?:background(?:-color|-image)?|color|fill|stroke|border(?:-[\w-]+)?|outline(?:-color)?|box-shadow|text-shadow|--[\w-]+)\s*:\s*([^;{}]+)/gi;

export function uiPath(path) {
  return /^src\/(?:app|components)\/.+\.(?:tsx|jsx|css)$/.test(path)
    && !/(?:^|\/)__tests__\/|\.(?:test|spec)\.[jt]sx?$/.test(path);
}

// These surfaces intentionally render independent artwork/brand palettes.
// Keep this list explicit; ordinary administrative screens are not exempt.
export function exceptionReason(path) {
  if (/^src\/app\/admin\/offers\/december\//.test(path)) return 'December campaign identity';
  if (/^src\/app\/admin\/reports\/employee-monthly-work-revenue\/print\//.test(path)) return 'Printed report artwork';
  if ([
    'src/components/queue/QueueTicketPrint.tsx',
    'src/components/receipt-studio/ReceiptStudioPreview.tsx',
    'src/components/tenant/BrandProfileForm.tsx',
  ].includes(path)) return 'Receipt artwork or user-selected brand preview';
  return null;
}
function printVariant(line, index) {
  const prefix = line.slice(0, index).match(/(?:[\w-]+:)+$/)?.[0] ?? '';
  return prefix.split(':').includes('print');
}
export function scanPalette(source, { css = false } = {}) {
  const found = new Map();
  const add = (value, line) => {
    const key = value.toLowerCase().replace(/\s+/g, '');
    const entry = found.get(key) ?? { count: 0, line };
    entry.count++;
    found.set(key, entry);
  };
  if (css) {
    for (const match of source.matchAll(cssValues)) {
      const line = source.slice(0, match.index).split('\n').length;
      for (const color of match[1].matchAll(colorValues)) add(color[0], line);
    }
    return found;
  }
  for (const [i, line] of source.split('\n').entries()) {
    for (const match of line.matchAll(classes)) {
      if (printVariant(line, match.index)) continue;
      // Translucent black scrims are a deliberate overlay, not a panel color.
      if (/^bg-black\/(?:[1-9]\d?)$/i.test(match[0])) continue;
      add(match[0], i + 1);
    }
    for (const match of line.matchAll(arbitrary)) {
      if (!printVariant(line, match.index)) add(match[0], i + 1);
    }
    for (const match of line.matchAll(literals)) {
      for (const value of match[1].matchAll(colorValues)) add(value[0], i + 1);
    }
  }
  return found;
}

export function newOccurrences(before, after) {
  return [...after].flatMap(([token, item]) => {
    const added = item.count - (before.get(token)?.count ?? 0);
    return added > 0 ? [{ token, added, line: item.line }] : [];
  });
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

export function changedUi(base, cwd = process.cwd()) {
  if (!/^[0-9a-f]{40}$/i.test(base ?? '')) throw new Error('Invalid or missing CI base SHA');
  const raw = git(['diff', '--name-status', '-z', '--no-renames', base, 'HEAD', '--'], cwd);
  const items = raw.split('\0').filter(Boolean);
  if (items.length % 2 !== 0) throw new Error('Unexpected git diff format');
  const violations = [];
  for (let i = 0; i < items.length; i += 2) {
    const [status, path] = [items[i], items[i + 1]];
    if (!uiPath(path) || status === 'D' || exceptionReason(path)) continue;
    // CSS is inventoried separately; legacy bridge and global CSS are not
    // blocked until their existing intentional selectors are reviewed.
    if (path.endsWith('.css')) continue;
    if (!['A', 'M', 'T'].includes(status)) throw new Error('Unexpected diff status: ' + status);
    const before = status === 'A' ? '' : git(['show', base + ':' + path], cwd);
    const after = git(['show', 'HEAD:' + path], cwd);
    for (const finding of newOccurrences(scanPalette(before), scanPalette(after))) {
      violations.push({ path, ...finding });
    }
  }
  return violations;
}

export function inventory(cwd = process.cwd()) {
  const files = git(['ls-files', '-z'], cwd).split('\0').filter(uiPath);
  const findings = [];
  for (const path of files) {
    const css = path.endsWith('.css');
    const colors = scanPalette(readFileSync(join(cwd, path), 'utf8'), { css });
    const count = [...colors.values()].reduce((sum, item) => sum + item.count, 0);
    if (count) findings.push({ path, count, exception: exceptionReason(path), css });
  }
  return { scanned: files.length, findings: findings.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path)) };
}

function main() {
  const cwd = process.cwd();
  const report = inventory(cwd);
  const debt = report.findings.filter(x => !x.exception && !x.css);
  console.log('Palette inventory: ' + JSON.stringify({
    scanned: report.scanned,
    affectedUiFiles: debt.length,
    occurrences: debt.reduce((sum, f) => sum + f.count, 0),
    intentionalExceptions: report.findings.filter(f => f.exception).length,
    cssReportOnly: report.findings.filter(f => f.css && !f.exception).length,
    top20: debt.slice(0, 20),
  }));
  if (process.argv.includes('--report')) return;
  const violations = changedUi(process.env.CI_BASE_SHA, cwd);
  for (const { path, token, added, line } of violations) {
    console.error(path + ':' + line + ': new palette occurrence ' + token + ' (+' + added + ')');
  }
  if (violations.length) {
    console.error('Use existing semantic theme tokens. Existing debt is reported, not blocked.');
    process.exitCode = 1;
  } else console.log('Palette gate passed: no new detected legacy color occurrences.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
