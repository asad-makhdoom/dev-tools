import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { blankComments, check, findUsages, isClientFile, parseEnvNames } from './index.js';

const CLI = fileURLToPath(new URL('./cli.js', import.meta.url));
const names = (source) => findUsages(source).map((u) => u.name);

async function project(t, files) {
  const dir = await mkdtemp(path.join(tmpdir(), 'envcheck-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), text);
  }
  return dir;
}

test('finds dot, bracket and Vite access', () => {
  assert.deepEqual(names('process.env.A; import.meta.env.VITE_B'), ['A', 'VITE_B']);
  assert.deepEqual(names(`process.env['C']; process.env["D"]`), ['C', 'D']);
});

test('finds destructured variables with aliases and defaults', () => {
  assert.deepEqual(names(`const {\n  A,\n  B: b,\n  C = 'x',\n  ...rest\n} = process.env;`), ['A', 'B', 'C']);
  assert.deepEqual(names('const { length } = process.env.LIST'), ['LIST']);
});

test('finds destructured variables around complex defaults', () => {
  for (const value of [`'{}'`, `'a,X,b'`, '`http://${h({ X: 1 })}/}`', 'pick({ X: 1 }, X)', '[X, X]']) {
    const source = `const { A = ${value}, B } = process.env;`;
    assert.deepEqual(names(source), ['A', 'B'], source);
  }
  assert.deepEqual(names(`const { 'A': a, "B": b } = process.env`), ['A', 'B']);
});

test('finds destructured variables with a TypeScript annotation', () => {
  for (const type of ['NodeJS.ProcessEnv', `Record<'A' | 'B', string>`, '{ A?: string; B?: string }']) {
    assert.deepEqual(names(`const { A, B }: ${type} = process.env;`), ['A', 'B'], type);
    assert.deepEqual(names(`function f({ A, B }: ${type} = process.env) {}`), ['A', 'B'], type);
  }
});

test('ignores braces that are not destructuring the environment', () => {
  for (const source of [
    'function f({ X }: Props, env = process.env) {}',
    'const x = c ? { X: 1 } : other\nenv = process.env',
    'const { X } = config;\nconst env = process.env;',
    'go({ X: 1 }); env = process.env',
  ]) {
    assert.deepEqual(names(source), [], source);
  }
});

test('gives each destructured variable its own line', () => {
  assert.deepEqual(findUsages('const {\n  PORTAL,\n  PORT,\n} = process.env;'), [
    { name: 'PORTAL', line: 2 },
    { name: 'PORT', line: 3 },
  ]);
});

test('skips commented-out lines and keeps line numbers', () => {
  assert.deepEqual(findUsages('// process.env.OLD\n\nprocess.env.NEW'), [{ name: 'NEW', line: 3 }]);
});

test('skips trailing, block and JSX comments', () => {
  assert.deepEqual(names('go(); // was process.env.OLD\n/*\nprocess.env.OLD\n*/'), []);
  assert.deepEqual(names('<p>{/* process.env.OLD */}</p>'), []);
});

test('finds variables next to comments', () => {
  assert.deepEqual(names('const {\n  A, // the port\n  /* url */ B,\n} = process.env;'), ['A', 'B']);
  assert.deepEqual(names('/* istanbul ignore next */ process.env.A'), ['A']);
  assert.deepEqual(names('const n = 2\n  * process.env.A;'), ['A']);
});

test('does not mistake strings, templates, regexes or JSX text for comments', () => {
  for (const source of [
    `const a = "//cdn", b = '/*', c = 'it\\'s //'; process.env.A`,
    '`//\${x ? `//\${{ y }.y}` : "//"}//\${process.env.A}`',
    's.replace(/^https?:\\/\\//, process.env.A)',
    'x = /[/*"]/.test(y) || process.env.A',
    "<p>Don't see https://example.com <br /> {process.env.A}</p>",
    'a / 2 / process.env.A',
  ]) {
    assert.equal(blankComments(source), source);
    assert.deepEqual(names(source), ['A'], source);
  }
});

test('parses names from env files', () => {
  assert.deepEqual([...parseEnvNames('# X=1\nA=1\r\nexport B = 2\n\nC=')], ['A', 'B', 'C']);
});

test('reports missing and unused variables, skipping node_modules', async (t) => {
  const dir = await project(t, {
    '.env.example': 'PORT=\nOLD=\n',
    'src/app.js': 'process.env.PORT;\nprocess.env.DB_URL;\nprocess.env.NODE_ENV;',
    'node_modules/x/index.js': 'process.env.NOPE',
  });
  assert.deepEqual(await check(dir), {
    missing: [{ name: 'DB_URL', locations: [`${path.join('src', 'app.js')}:2`] }],
    unused: ['OLD'],
    notPublic: [],
  });
});

test('recognises the use client directive', () => {
  assert.ok(isClientFile(`/* header */\n// note\n'use client';`));
  assert.ok(!isClientFile(`import x from 'x';\nconst s = 'use client';`));
});

test('flags server-only variables in Next.js client files', async (t) => {
  const dir = await project(t, {
    '.env.example': 'API_KEY=\nNEXT_PUBLIC_URL=\n',
    'app/form.tsx': `'use client';\nprocess.env.NEXT_PUBLIC_URL;\nprocess.env.API_KEY;`,
    'app/page.tsx': 'process.env.API_KEY;',
  });
  const { missing, unused, notPublic } = await check(dir);
  assert.deepEqual([missing, unused], [[], []]);
  assert.deepEqual(notPublic, [{ name: 'API_KEY', location: `${path.join('app', 'form.tsx')}:3` }]);
});

test('CLI exit codes', async (t) => {
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' }).status;
  const dir = await project(t, { '.env.example': 'A=\nOLD=\n', 'a.js': 'process.env.A' });
  assert.equal(run(dir), 0);
  assert.equal(run(dir, '--strict'), 1);
  await writeFile(path.join(dir, 'b.js'), 'process.env.B');
  assert.equal(run(dir), 1);
  assert.equal(run(dir, '--ignore', 'B'), 0);
  assert.equal(run(dir, '--example', 'nope'), 2);
});
