import { blankComments, ENV, NAME, skipTo } from './lexer.js';

// The value is the environment itself, not a property of it or a comparison with it.
const IS_ENV = `=\\s*(${ENV})(?![\\w$])(?!\\s*(?:\\?(?!\\?)|[.[=!]))`;
const HOLDS_ENV = new RegExp(`(?:\\b(?:const|let|var)\\s+|[(,]\\s*)(${NAME})\\s*(?::[^=;(){}]*)?${IS_ENV}`, 'g');
const PROCESS_IMPORT = /\bimport\b[^;'"{}]*\{([^{}]*)\}\s*from\s*(['"])(?:node:)?process\2/g;
const PROCESS_PATTERN =
  /\b(?:const|let|var)\s*\{([^{}]*)\}\s*=\s*(?:require\(\s*(['"])(?:node:)?process\2\s*\)|process)(?![\w$]|\s*[.?[(])/g;
// What follows a parameter list: an optional return type, then a block or an arrow function's expression.
const BODY = /\)\s*(?::[^{};=]*)?(?:(?:=>\s*)?(\{)|=>)/y;

/** The name `env` gets in a list like { argv, env as e } or { env: e } */
function localName(list) {
  for (const item of list.split(',')) {
    const match = item.match(/^\s*env(?:\s*(?::|\bas\b)\s*([\w$]+))?\s*$/);
    if (match) return match[1] ?? 'env';
  }
}

/** Where a name declared just before `i` goes out of scope, or null if it's an argument and not a declaration. */
function scopeEnd(code, i) {
  const end = skipTo(code, i, '');
  if (code[end] !== ')') return end;
  BODY.lastIndex = end;
  const body = BODY.exec(code);
  return body && skipTo(code, BODY.lastIndex, body[1] ? '' : ',;');
}

/** Other declarations of a name, which hide the environment inside their own scope. */
function findShadows(code, name) {
  const escaped = name.replaceAll('$', '\\$');
  const shadows = [];
  const add = (start, end) => end !== null && shadows.push({ name, start, end, env: null });

  const variable = new RegExp(`\\b(?:const|let|var)\\s+${escaped}(?![\\w$])`, 'g');
  for (const m of code.matchAll(variable)) {
    const start = m.index + m[0].length;
    add(start, scopeEnd(code, start));
  }
  const parameter = new RegExp(`(?<!\\b(?:if|while|switch|with)\\s*)[(,]\\s*${escaped}(?=\\s*[,)=:?])`, 'g');
  for (const m of code.matchAll(parameter)) {
    const start = m.index + m[0].length;
    if (code[skipTo(code, start, '')] === ')') add(start, scopeEnd(code, start));
  }
  const arrow = new RegExp(`(?<![\\w$.])${escaped}\\s*=>\\s*(\\{)?`, 'g');
  for (const m of code.matchAll(arrow)) {
    const start = m.index + m[0].length;
    add(start, skipTo(code, start, m[1] ? '' : ',;'));
  }
  return shadows;
}

/**
 * Find the variables that hold the whole environment, as in `const env = process.env`,
 * `function load(env = process.env)` and `import { env } from 'node:process'`.
 * `code` is `source` with its comments blanked. `lookup` tells what such a name holds at
 * some position: `env` is 'process.env' or 'import.meta.env', and `plain` is true for a
 * variable set to just that. It returns null when the name holds something else.
 */
export function createAliasLookup(source, code) {
  const scopes = [];
  const add = (name, start, end, env = 'process.env', plain = false) => {
    if (name && end !== null) scopes.push({ name, start, end, env, plain });
  };
  for (const [, list] of code.matchAll(PROCESS_IMPORT)) add(localName(list), 0, code.length);
  for (const m of code.matchAll(PROCESS_PATTERN)) {
    const start = m.index + m[0].length;
    add(localName(m[1]), start, scopeEnd(code, start));
  }
  for (const m of code.matchAll(HOLDS_ENV)) {
    const start = m.index + m[0].length;
    const isParameter = code[skipTo(code, start, '')] === ')';
    const hasFallback = /^\s*(?:\?\?|\|\|)/.test(code.slice(start, start + 200));
    add(m[1], start, scopeEnd(code, start), m[2], !isParameter && !hasFallback);
  }

  const names = [...new Set(scopes.map(({ name }) => name))];
  if (!names.length) return { names, lookup: () => null };

  // Shadows go first, so that a declaration found both ways counts as the environment.
  const all = [...names.flatMap((name) => findShadows(code, name)), ...scopes];
  const withoutStrings = blankComments(source, { strings: true });
  return {
    names,
    lookup(name, index) {
      if (!withoutStrings.startsWith(name, index)) return null; // text such as './env.js'
      let inner;
      for (const scope of all) {
        if (scope.name !== name || index < scope.start || index >= scope.end) continue;
        if (!inner || scope.start >= inner.start) inner = scope;
      }
      return inner?.env ? inner : null;
    },
  };
}
