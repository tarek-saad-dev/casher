/**
 * Read-only, source-only inventory for #566. No environment or DB access.
 * AST-based static discovery; dynamic/computed imports and external callers
 * still require manual review. Reports file paths and symbols, never values.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';

export type SessionBoundary = { path: string; imports: string[]; rawCookie: boolean; dynamicImport: boolean };

function isStaffSessionModule(file: string, spec: string) {
  const normalized = spec.startsWith('@/') ? 'src/' + spec.slice(2)
    : spec.startsWith('.') ? posix.normalize(posix.join(posix.dirname(file), spec)) : spec;
  return normalized.replace(/\.[cm]?[jt]sx?$/, '') === 'src/lib/session';
}

export function inspectStaffSessionSource(file: string, source: string): SessionBoundary | null {
  if (!/session|pos_session/i.test(source)) return null;
  const imports = new Set<string>();
  let rawCookie = false;
  let dynamicImport = false;
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) &&
        isStaffSessionModule(file, node.moduleSpecifier.text) && !node.importClause?.isTypeOnly) {
      const clause = node.importClause;
      if (clause?.name) imports.add('default');
      if (clause?.namedBindings && ts.isNamespaceImport(clause.namedBindings)) imports.add('*');
      if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
        for (const item of clause.namedBindings.elements) if (!item.isTypeOnly) imports.add((item.propertyName ?? item.name).text);
      }
      if (!clause) imports.add('(side-effect)');
    }
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier) && isStaffSessionModule(file, node.moduleSpecifier.text)) imports.add('(re-export)');
    if (ts.isCallExpression(node) && node.arguments.length &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
        ts.isStringLiteral(node.arguments[0]) && isStaffSessionModule(file, node.arguments[0].text)) dynamicImport = true;
    if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && node.text === 'pos_session') rawCookie = true;
    ts.forEachChild(node, visit);
  }
  visit(ast);
  return imports.size || rawCookie || dynamicImport
    ? { path: file, imports: [...imports].sort(), rawCookie, dynamicImport } : null;
}

export function auditStaffSessionBoundaries(root = process.cwd()): SessionBoundary[] {
  const findings: SessionBoundary[] = [];
  function walk(dir: string) {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      if (item.name === '__tests__' || item.name === 'node_modules') continue;
      const absolute = join(dir, item.name);
      if (item.isDirectory()) walk(absolute);
      else if (item.isFile() && /\.[cm]?[jt]sx?$/.test(item.name) && !/\.(?:test|spec|d)\.[cm]?[jt]sx?$/.test(item.name)) {
        const file = relative(root, absolute).split(sep).join('/');
        const finding = inspectStaffSessionSource(file, readFileSync(absolute, 'utf8'));
        if (finding) findings.push(finding);
      }
    }
  }
  walk(join(root, 'src'));
  return findings.sort((a, b) => a.path.localeCompare(b.path));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const findings = auditStaffSessionBoundaries();
  console.log(JSON.stringify({ count: findings.length, findings }, null, 2));
}
