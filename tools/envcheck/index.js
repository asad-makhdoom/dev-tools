import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createAliasLookup } from './aliases.js';
import { createResolver, findImports } from './imports.js';
import { blankComments, ENV, NAME, skipSpace, skipTo } from './lexer.js';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage']);
const SOURCE_FILE = /\.(js|jsx|ts|tsx|mjs|cjs|mts|cts|vue|svelte|prisma)$/;

// Set by Node, Next.js or Vite, so they don't belong in .env.example.
const BUILT_IN = new Set(['NODE_ENV', 'NEXT_RUNTIME', 'MODE', 'DEV', 'PROD', 'SSR', 'BASE_URL']);

const PATTERN_START = /(?:\b(?:const|let|var)|[(,])\s*\{/g;
const PATTERN_KEY = new RegExp(`\\s*(?:\\.\\.\\.\\s*${NAME}|(['"]?)(${NAME})\\1)\\s*(?=[,:=}])`, 'y');

/** Find names in patterns like const { PORT, DB_URL: url, HOST = 'localhost' }: Env = process.env */
function destructuredNames(code, env) {
  const fromEnv = new RegExp(`=\\s*(${env})(?![\\w$.?\\[(])`, 'dy');
  const found = [];
  for (const start of code.matchAll(PATTERN_START)) {
    const names = [];
    let i = start.index + start[0].length;
    for (;;) {
      PATTERN_KEY.lastIndex = i;
      const key = PATTERN_KEY.exec(code);
      if (!key) break;
      if (key[2]) names.push({ name: key[2], index: i + key[0].indexOf(key[2]) });
      i = skipTo(code, i + key[0].length, ',');
      if (code[i] !== ',') break;
      i++;
    }
    i = skipSpace(code, i);
    if (code[i] !== '}') continue;

    // Step over a TypeScript annotation, where < and > are brackets too.
    i = skipSpace(code, i + 1);
    if (code[i] === ':') i = skipTo(code, i + 1, '=,;', '([{<', ')]}>');
    fromEnv.lastIndex = i;
    const match = fromEnv.exec(code);
    if (match) found.push(...names.map((entry) => ({ ...entry, env: match[1], envIndex: match.indices[1][0] })));
  }
  return found;
}

// Setting or deleting a variable doesn't read it. Operators like ??= and += do.
const NOT_DELETED = '(?<!\\bdelete\\s+)';
const NOT_ASSIGNED = '(?!\\s*=(?!=))';

/** Find names in reads like process.env.PORT and process.env['PORT'], where `env` matches the part before the name */
function memberNames(code, env) {
  const access = `(?:\\??\\.(?<dot>${NAME})(?![\\w$])|(?:\\?\\.)?\\[\\s*(['"\`])(?<key>${NAME})\\2\\s*\\])`;
  const read = new RegExp(`${NOT_DELETED}${env}${access}${NOT_ASSIGNED}`, 'g');
  return Array.from(code.matchAll(read), (m) => ({ name: m.groups.dot ?? m.groups.key, index: m.index }));
}

/** Find names read through a variable that holds the environment, as in const env = process.env; env.PORT */
function aliasedNames(source, code) {
  const aliases = createAliasLookup(source, code);
  return aliases.names.flatMap((alias) => {
    // Not a property such as config.env, but ...env.LIST is fine.
    const env = `(?<![\\w$#]|(?<!\\.\\.)\\.)${alias.replaceAll('$', '\\$')}`;
    return [
      ...memberNames(code, env).map((read) => ({ ...read, envIndex: read.index, isMember: true })),
      ...destructuredNames(code, env),
    ].flatMap(({ name, index, envIndex, isMember }) => {
      const value = aliases.lookup(alias, envIndex);
      if (!value) return [];
      // Next.js does see through const env = process.env; env.NAME, but not through other forms.
      return [{ name, index, indirect: value.env === 'process.env' && !(isMember && value.plain) }];
    });
  });
}

const PRISMA_CONFIG_IMPORT = /\bimport\s*\{([^}]*)\}\s*from\s*(['"])prisma\/config\2/g;

/** The names Prisma's env() helper goes by: `env` in a schema, or whatever a config file imports it as. */
function prismaHelpers(code, isSchema) {
  if (isSchema) return ['env'];
  return Array.from(code.matchAll(PRISMA_CONFIG_IMPORT), ([, list]) => {
    const helper = list.split(',').map((s) => s.trim().split(/\s+as\s+/)).find(([name]) => name === 'env');
    return helper?.at(-1);
  }).filter(Boolean);
}

/** Find names in Prisma calls like env("DATABASE_URL") and env<Env>('DATABASE_URL') */
function prismaNames(code, isSchema) {
  return prismaHelpers(code, isSchema).flatMap((helper) => {
    const call = new RegExp(
      `(?<![\\w$.])${helper.replaceAll('$', '\\$')}\\s*(?:<[^<>()]*>\\s*)?\\(\\s*(['"\`])(?<name>${NAME})\\1\\s*,?\\s*\\)`,
      'g',
    );
    return Array.from(code.matchAll(call), (m) => ({ name: m.groups.name, index: m.index }));
  });
}

/**
 * Find environment variables read in a piece of source code, or in a Prisma schema.
 * Those read in a way that Next.js can't inline, such as destructuring, are marked.
 */
export function findUsages(source, { prismaSchema = false } = {}) {
  const code = blankComments(source);
  const usages = [];
  const add = (name, index, extra) =>
    usages.push({ name, line: code.slice(0, index).split('\n').length, ...extra });

  for (const { name, index } of memberNames(code, ENV)) add(name, index);
  for (const { name, index, env } of destructuredNames(code, ENV)) {
    add(name, index, env === 'process.env' && { indirect: true });
  }
  for (const { name, index, indirect } of aliasedNames(source, code)) {
    add(name, index, indirect && { indirect });
  }
  for (const { name, index } of prismaNames(code, prismaSchema)) add(name, index);
  return usages;
}

/** The 'use client' or 'use server' directive a file opens with (comments may come first). */
function directive(source) {
  return source.match(/^\uFEFF?(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*(['"])use (client|server)\1/)?.[2];
}

/** True when a file opens with the 'use client' directive. */
export function isClientFile(source) {
  return directive(source) === 'client';
}

/**
 * Map every file that ends up in the browser to the 'use client' file that brings it in.
 * `sources` maps absolute paths to source code.
 */
async function browserFiles(root, sources) {
  const clients = [...sources.keys()].filter((file) => isClientFile(sources.get(file))).sort();
  const reached = new Map(clients.map((file) => [file, file]));
  const resolve = createResolver(root, sources);
  // A Map also visits the entries added while it is being looped over.
  for (const [file, client] of reached) {
    for (const specifier of findImports(sources.get(file))) {
      const target = await resolve(specifier, file);
      // Server actions stay on the server; the browser only gets a reference to them.
      if (target && !reached.has(target) && directive(sources.get(target)) !== 'server') {
        reached.set(target, client);
      }
    }
  }
  return reached;
}

// A quoted value may span lines. Without a closing quote, only its first line is the value.
const ENV_ENTRY = new RegExp(
  '^\\s*(?:export[ \\t]+)?([A-Za-z_][\\w.-]*)[ \\t]*=' +
    `(?:[ \\t]*(?:${["'", '"', '`'].map((q) => `${q}(?:\\\\${q}|[^${q}])*${q}`).join('|')})[ \\t]*(?:#.*)?$)?`,
  'gm',
);

/** Read variable names (never values) from the text of a .env file. */
export function parseEnvNames(text) {
  return new Set(Array.from(text.matchAll(ENV_ENTRY), (m) => m[1]));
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
  const notInlined = [];

  const root = path.resolve(dir);
  const sources = new Map();
  for await (const file of sourceFiles(root)) sources.set(file, await readFile(file, 'utf8'));
  const inBrowser = await browserFiles(root, sources);

  for (const [file, source] of sources) {
    const client = inBrowser.get(file);
    for (const { name, line, indirect } of findUsages(source, { prismaSchema: file.endsWith('.prisma') })) {
      if (ignored.has(name)) continue;
      const location = `${path.relative(root, file)}:${line}`;
      if (!used.has(name)) used.set(name, []);
      used.get(name).push(location);
      if (!client) continue;
      // Next.js leaves these undefined in the browser: it only replaces public
      // variables, and not where they are destructured or read through a parameter.
      const problems = !name.startsWith('NEXT_PUBLIC_') ? notPublic : indirect ? notInlined : null;
      problems?.push({ name, location, ...(client !== file && { usedBy: path.relative(root, client) }) });
    }
  }

  const byLocation = (a, b) => a.location.localeCompare(b.location);
  return {
    missing: [...used]
      .filter(([name]) => !documented.has(name))
      .map(([name, locations]) => ({ name, locations: locations.sort() }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    unused: [...documented].filter((name) => !used.has(name) && !ignored.has(name)).sort(),
    notPublic: notPublic.sort(byLocation),
    notInlined: notInlined.sort(byLocation),
  };
}
