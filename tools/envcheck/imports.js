import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { blankComments } from './index.js';

const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const FROM = /\b(?:import|export)\b((?:(?!\b(?:import|export)\b)[\w$*\s{},])*?)\bfrom\s*(['"])([^'"\n]+)\2/g;
const BARE = /\bimport\s*(['"])([^'"\n]+)\1/g;
const CALL = /(?<!\btypeof\s+)\b(?:import|require)\s*\(\s*(['"])([^'"\n]+)\1/g;

/** True for `import type X from` and `import { type X } from`, which TypeScript removes. */
function isTypeOnly(clause) {
  if (/^\s*type\s*[{*]/.test(clause) || /^\s*type\s+(?!from\b)[\w$]/.test(clause)) return true;
  const list = clause.match(/^\s*\{([^}]*)\}\s*$/)?.[1];
  const names = list?.split(',').map((s) => s.trim()).filter(Boolean) ?? [];
  return names.length > 0 && names.every((name) => /^type\s+(?!as\s+\w+$)/.test(name));
}

/** List the modules a piece of source code loads, leaving out type-only imports. */
export function findImports(source) {
  const code = blankComments(source);
  const found = new Set();
  for (const [, clause, , specifier] of code.matchAll(FROM)) {
    if (!isTypeOnly(clause)) found.add(specifier);
  }
  for (const pattern of [BARE, CALL]) {
    for (const m of code.matchAll(pattern)) found.add(m[2]);
  }
  return [...found];
}

/** Read the import aliases from a folder's tsconfig.json or jsconfig.json, if it has one. */
async function readAliases(dir) {
  for (const name of ['tsconfig.json', 'jsconfig.json']) {
    let text;
    try {
      text = await readFile(path.join(dir, name), 'utf8');
    } catch {
      continue;
    }
    try {
      // These files may contain comments and trailing commas.
      const json = blankComments(text.replace(/^\uFEFF/, '')).replace(/,(\s*[}\]])/g, '$1');
      const { baseUrl, paths = {} } = JSON.parse(json).compilerOptions ?? {};
      return { base: path.resolve(dir, baseUrl ?? '.'), hasBaseUrl: baseUrl !== undefined, paths };
    } catch {
      return { base: dir, hasBaseUrl: false, paths: {} };
    }
  }
  return null;
}

/** Paths an aliased import may point to. An exact alias wins, then the longest prefix. */
function aliasTargets(specifier, { base, hasBaseUrl, paths }) {
  let best;
  for (const [pattern, targets] of Object.entries(paths)) {
    const [prefix, suffix] = pattern.split('*');
    if (suffix === undefined) {
      if (pattern === specifier) return targets.map((target) => path.resolve(base, target));
    } else if (
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix) &&
      !(best?.prefix.length >= prefix.length)
    ) {
      best = { prefix, targets, rest: specifier.slice(prefix.length, specifier.length - suffix.length) };
    }
  }
  if (best) return best.targets.map((target) => path.resolve(base, target.replace('*', () => best.rest)));
  return hasBaseUrl ? [path.resolve(base, specifier)] : [];
}

/** Match a path without an extension, a folder, or a .js path written for a .ts file. */
function matchFile(target, files) {
  const stem = target.replace(/\.([mc]?)jsx?$/, '');
  return [
    target,
    ...EXTENSIONS.map((ext) => target + ext),
    ...(stem === target ? [] : EXTENSIONS.map((ext) => stem + ext)),
    ...EXTENSIONS.map((ext) => path.join(target, `index${ext}`)),
  ].find((file) => files.has(file));
}

/**
 * Create a function that finds which of the project's files an import refers to.
 * `root` and `files` are absolute; packages resolve to undefined.
 */
export function createResolver(root, files) {
  const cache = new Map();
  const aliasesFor = (dir) => {
    if (!cache.has(dir)) {
      cache.set(dir, readAliases(dir).then((found) =>
        found ?? (dir === root || dir === path.dirname(dir) ? null : aliasesFor(path.dirname(dir)))));
    }
    return cache.get(dir);
  };

  return async (specifier, from) => {
    const dir = path.dirname(from);
    let targets;
    if (/^\.\.?(?:\/|$)/.test(specifier)) {
      targets = [path.resolve(dir, specifier)];
    } else {
      const aliases = await aliasesFor(dir);
      targets = aliases ? aliasTargets(specifier, aliases) : [];
    }
    for (const target of targets) {
      const file = matchFile(target, files);
      if (file) return file;
    }
  };
}
