import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);
const SOURCE_FILE = /\.(js|jsx|ts|tsx|mjs|cjs|mts|cts|vue|svelte)$/;
const NAME = '[A-Za-z_$][\\w$]*';
const ENV = '(?:process\\.env|import\\.meta\\.env)';

// Set by Node, Next.js or Vite, so they don't belong in .env.example.
const BUILT_IN = new Set(['NODE_ENV', 'NEXT_RUNTIME', 'MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL']);

const COMMENT = /\/\/.*|\/\*[\s\S]*?\*\//y;
const STRING = /'(?:\\[\s\S]|[^'\\\n])*'|"(?:\\[\s\S]|[^"\\\n])*"/y;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\[\n])+\//y;
// A slash after one of these starts a regex; anywhere else it divides or closes a JSX tag.
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{;+*%~^-]|=>|\b(?:return|typeof|case|in|of|void|delete|throw|await|yield))\s*$/;

/** Blank out comments, keeping every other character at the same position. */
export function blankComments(source) {
  let out = '';
  let i = 0;
  let inTemplate = false;
  // One entry per open template expression: how many braces are open inside it.
  const expressions = [];

  const match = (pattern) => {
    pattern.lastIndex = i;
    return pattern.exec(source)?.[0];
  };
  const keep = (text) => {
    out += text;
    i += text.length;
  };

  while (i < source.length) {
    const char = source[i];
    if (inTemplate) {
      if (char === '\\') {
        keep(source.slice(i, i + 2));
      } else if (source.startsWith('${', i)) {
        expressions.push(0);
        inTemplate = false;
        keep('${');
      } else {
        if (char === '`') inTemplate = false;
        keep(char);
      }
    } else if (char === '/') {
      // The colon check keeps URLs in JSX text, such as <p>https://example.com</p>.
      const isUrl = source[i + 1] === '/' && source[i - 1] === ':';
      const comment = isUrl ? undefined : match(COMMENT);
      if (comment) {
        out += comment.replace(/[^\r\n]/g, ' ');
        i += comment.length;
      } else {
        keep((!isUrl && BEFORE_REGEX.test(out.slice(-200)) && match(REGEX)) || (isUrl ? '//' : char));
      }
    } else if (char === "'" || char === '"') {
      keep(match(STRING) ?? char); // a lone quote is an apostrophe in JSX text
    } else {
      if (char === '`') {
        inTemplate = true;
      } else if (expressions.length && char === '{') {
        expressions[expressions.length - 1]++;
      } else if (expressions.length && char === '}' && expressions[expressions.length - 1]-- === 0) {
        expressions.pop();
        inTemplate = true;
      }
      keep(char);
    }
  }
  return out;
}

/** Find environment variables read in a piece of source code. */
export function findUsages(source) {
  const code = blankComments(source);
  const usages = [];
  const add = (name, index) =>
    usages.push({ name, line: code.slice(0, index).split('\n').length });

  for (const m of code.matchAll(new RegExp(`${ENV}\\??\\.(${NAME})`, 'g'))) add(m[1], m.index);
  for (const m of code.matchAll(new RegExp(`${ENV}(?:\\?\\.)?\\[\\s*(['"\`])(${NAME})\\1\\s*\\]`, 'g'))) {
    add(m[2], m.index);
  }
  // const { PORT, DB_URL: url, HOST = 'localhost' } = process.env
  for (const m of code.matchAll(new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${ENV}(?![\\w$.?\\[])`, 'g'))) {
    for (const part of m[1].split(',')) {
      const name = part.trim().match(new RegExp(`^(${NAME})\\s*(?:[:=]|$)`))?.[1];
      if (name) add(name, m.index + m[0].indexOf(name));
    }
  }
  return usages;
}

/** True when a file opens with the 'use client' directive (comments may come first). */
export function isClientFile(source) {
  return /^\uFEFF?(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*(['"])use client\1/.test(source);
}

/** Read variable names (never values) from the text of a .env file. */
export function parseEnvNames(text) {
  const names = new Set();
  for (const line of text.split(/\r?\n/)) {
    const name = line.match(/^\s*(?:export\s+)?([A-Za-z_][\w.-]*)\s*=/)?.[1];
    if (name) names.add(name);
  }
  return names;
}

async function* sourceFiles(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) yield* sourceFiles(full);
    } else if (entry.isFile() && SOURCE_FILE.test(entry.name)) {
      yield full;
    }
  }
}

/** Compare the variables a project reads with those its example file lists. */
export async function check(dir, { example = '.env.example', ignore = [] } = {}) {
  const documented = parseEnvNames(await readFile(path.resolve(dir, example), 'utf8'));
  const ignored = new Set([...BUILT_IN, ...ignore]);
  const used = new Map();
  const notPublic = [];

  for await (const file of sourceFiles(dir)) {
    const source = await readFile(file, 'utf8');
    const client = isClientFile(source);
    for (const { name, line } of findUsages(source)) {
      if (ignored.has(name)) continue;
      const location = `${path.relative(dir, file)}:${line}`;
      if (!used.has(name)) used.set(name, []);
      used.get(name).push(location);
      // Next.js leaves these undefined in the browser.
      if (client && !name.startsWith('NEXT_PUBLIC_')) notPublic.push({ name, location });
    }
  }

  return {
    missing: [...used]
      .filter(([name]) => !documented.has(name))
      .map(([name, locations]) => ({ name, locations: locations.sort() }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    unused: [...documented].filter((name) => !used.has(name) && !ignored.has(name)).sort(),
    notPublic: notPublic.sort((a, b) => a.location.localeCompare(b.location)),
  };
}
