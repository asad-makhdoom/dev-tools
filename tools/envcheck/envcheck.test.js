import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, findUsages, isClientFile, parseEnvNames } from './index.js';
import { findImports } from './imports.js';
import { blankComments } from './lexer.js';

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

test('does not count setting or deleting a variable as reading it', () => {
  for (const source of [
    `process.env.A = 'x'`,
    `process.env['A']='x'`,
    `process.env.A\n  = 'x'`,
    'delete process.env.A',
    'delete process.env["A"]',
  ]) {
    assert.deepEqual(names(source), [], source);
  }
  assert.deepEqual(names('process.env.A = process.env.B'), ['B']);
});

test('counts comparisons and compound assignments as reads', () => {
  for (const operator of ['==', '===', '!==', '??=', '||=', '+=']) {
    assert.deepEqual(names(`process.env.A ${operator} 'x'`), ['A'], operator);
    assert.deepEqual(names(`process.env['A'] ${operator} 'x'`), ['A'], operator);
  }
  assert.deepEqual(names('delete cache[process.env.A]'), ['A']);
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

test('finds variables read through an alias of the environment', () => {
  for (const source of [
    `const env = process.env; env.A; env['B'];`,
    'let env: NodeJS.ProcessEnv = process.env;\nconst { A, B: b } = env;',
    'const $e = process.env ?? {}; $e?.A; [...$e.B];',
    'const x = 1, env = process.env; `${env.A}/env.X`; x / env.B;',
    `import { argv, env } from 'node:process';\nenv.A; env.B;`,
    `import process, { env as e } from "process";\ne.A; e.B; env.X;`,
    `const { env: e } = require('process'); e.A; e.B;`,
    'const { env } = process; env.A; env.B;',
    'function load(env: Env = process.env): Config { return { a: env.A, b: env.B }; } env.X;',
    'const load = (x, env = process.env) => x(env.A, env.B); env.X;',
  ]) {
    assert.deepEqual(names(source), ['A', 'B'], source);
  }
});

test('follows an alias only where it is in scope', () => {
  for (const source of [
    'function f() { const env = process.env; } env.X;',
    'const env = process.env;\nexport default { fetch(request, env) { return env.X; } };',
    'const env = process.env;\nconst f = (env: Env) => env.X, g = env => env.X;',
    'const env = process.env;\n{ const env = load(); env.X; }',
    'const env = process.env === other; env.X;',
    'const env = process.env;\nconfig.env.X; this.#env.X; myenv.X;',
    `const env = process.env;\nimport './env.js'; 'see env.X'; // env.X`,
    `const env = process.env; env.X = 'x'; delete env.X;`,
    `import { env } from './env';\nenv.X;`,
  ]) {
    assert.deepEqual(names(source), [], source);
  }
  assert.deepEqual(names('const env = process.env;\nif (env) { env.A; }\nrun(x, env);\nenv.B;'), ['A', 'B']);
});

test('gives each destructured variable its own line', () => {
  assert.deepEqual(findUsages('const {\n  PORTAL,\n  PORT,\n} = process.env;'), [
    { name: 'PORTAL', line: 2, indirect: true },
    { name: 'PORT', line: 3, indirect: true },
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

test('finds env() calls in Prisma schemas', () => {
  const schema = `datasource db {
  url       = env("A") // was env("OLD")
  directUrl = env( "B" )
}
/// Don't use env("OLD")
model User { name String @default("env") }`;
  assert.deepEqual(findUsages(schema, { prismaSchema: true }), [
    { name: 'A', line: 2 },
    { name: 'B', line: 3 },
  ]);
});

test('finds env() calls only when env comes from prisma/config', () => {
  assert.deepEqual(names(`import { defineConfig, env } from 'prisma/config';\nenv('A'); env<Env>("B"); x.env('C');`), ['A', 'B']);
  assert.deepEqual(names(`import {\n  env as $e,\n} from "prisma/config";\n$e('A'); env('B');`), ['A']);
  assert.deepEqual(names(`import { defineConfig } from 'prisma/config';\nenv('A');`), []);
  assert.deepEqual(names(`import { env } from './env';\nenv('A');`), []);
});

test('parses names from env files', () => {
  assert.deepEqual([...parseEnvNames('# X=1\nA=1\r\nexport B = 2\n\nC=')], ['A', 'B', 'C']);
});

test('does not read names inside multi-line env values', () => {
  for (const quote of ['"', "'", '`']) {
    for (const eol of ['\n', '\r\n']) {
      const text = ['A=' + quote + 'first', 'c2FtcGxl==', `NOT_A_NAME=\\${quote}x`, `last${quote} # note`, 'B=1'].join(eol);
      assert.deepEqual([...parseEnvNames(text)], ['A', 'B'], JSON.stringify(text));
    }
  }
});

test('an unclosed quote in an env file does not hide later names', () => {
  assert.deepEqual([...parseEnvNames(`A="open\nB="x"\nC=it's\nD='y' # it's\nE=""\n\n  F=`)], ['A', 'B', 'C', 'D', 'E', 'F']);
  assert.deepEqual([...parseEnvNames('\uFEFFA=\n"B=1"\nC=2')], ['A', 'C']);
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
    notInlined: [],
  });
});

test('checks Prisma schemas along with the code', async (t) => {
  const dir = await project(t, {
    '.env.example': 'DATABASE_URL=\n',
    'prisma/schema.prisma': 'datasource db {\n  url = env("DATABASE_URL")\n  directUrl = env("DIRECT_URL")\n}',
  });
  assert.deepEqual(await check(dir), {
    missing: [{ name: 'DIRECT_URL', locations: [`${path.join('prisma', 'schema.prisma')}:3`] }],
    unused: [],
    notPublic: [],
    notInlined: [],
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

test('flags public variables that client code destructures', async (t) => {
  const dir = await project(t, {
    '.env.example': 'NEXT_PUBLIC_A=\nNEXT_PUBLIC_B=\nNEXT_PUBLIC_C=\nKEY=\n',
    'app/form.tsx': `'use client';
import '../lib/b';
const { NEXT_PUBLIC_A: a = 'x', KEY } = process.env;
process.env.NEXT_PUBLIC_A; process.env['NEXT_PUBLIC_B'];
const { NEXT_PUBLIC_C } = import.meta.env;`,
    'app/page.tsx': 'const { NEXT_PUBLIC_C } = process.env;',
    'lib/b.ts': 'export const f = ({ NEXT_PUBLIC_B } = process.env) => NEXT_PUBLIC_B;',
  });
  const form = path.join('app', 'form.tsx');
  assert.deepEqual(await check(dir), {
    missing: [],
    unused: [],
    notPublic: [{ name: 'KEY', location: `${form}:3` }],
    notInlined: [
      { name: 'NEXT_PUBLIC_A', location: `${form}:3` },
      { name: 'NEXT_PUBLIC_B', location: `${path.join('lib', 'b.ts')}:1`, usedBy: form },
    ],
  });
  assert.deepEqual((await check(dir, { ignore: ['NEXT_PUBLIC_A', 'NEXT_PUBLIC_B'] })).notInlined, []);
});

test('flags public variables only for aliases that Next.js does not see through', async (t) => {
  const flagged = async (code) => {
    const dir = await project(t, { '.env.example': 'NEXT_PUBLIC_A=\n', 'a.tsx': `'use client';\n${code}` });
    const { missing, unused, notInlined } = await check(dir);
    assert.deepEqual([missing, unused], [[], []], code);
    return notInlined.length === 1;
  };
  for (const code of [
    'const env = process.env; env.NEXT_PUBLIC_A;',
    `const env = process.env as Env; env?.['NEXT_PUBLIC_A'];`,
    'const env = import.meta.env; const { NEXT_PUBLIC_A } = env;',
  ]) {
    assert.ok(!(await flagged(code)), code);
  }
  for (const code of [
    'const env = process.env; const { NEXT_PUBLIC_A } = env;',
    'const env = process.env ?? {}; env.NEXT_PUBLIC_A;',
    'const url = (env = process.env) => env.NEXT_PUBLIC_A;',
    'const { env } = process; env.NEXT_PUBLIC_A;',
    `import { env } from 'process'; env.NEXT_PUBLIC_A;`,
  ]) {
    assert.ok(await flagged(code), code);
  }
});

test('finds imports, leaving out type-only ones', () => {
  const source = `import a, { type T } from './a';
import {\n  b,\n} from "./b";
import './c';
export * from './d';
const e = await import('./e'), f = require('./f');
import type from './g';
// import './no1';
import type { X } from './no2';
import type Y from './no3';
import { type Z, type W } from './no4';
export type { V } from './no5';
let t: typeof import('./no6');`;
  assert.deepEqual(findImports(source).sort(), ['./a', './b', './c', './d', './e', './f', './g']);
  assert.deepEqual(findImports(`export type { V }\nimport b from './b'`), ['./b']);
});

test('follows imports from client files', async (t) => {
  const dir = await project(t, {
    '.env.example': 'A=\nB=\nC=\nD=\nE=\n',
    'app/form.tsx': `'use client';\nimport { a } from '../lib/a.js';\nimport { save } from './actions';\nimport type { E } from '../lib/e';`,
    'app/actions.ts': `'use server';\nimport '../lib/d';\nprocess.env.C;`,
    'app/page.tsx': `import '../lib/d';`,
    'lib/a.ts': `import './b';\nprocess.env.A;`,
    'lib/b/index.ts': `import '../a';\nprocess.env.B;`,
    'lib/d.ts': 'process.env.D;',
    'lib/e.ts': 'process.env.E;',
  });
  const usedBy = path.join('app', 'form.tsx');
  assert.deepEqual((await check(dir)).notPublic, [
    { name: 'A', location: `${path.join('lib', 'a.ts')}:2`, usedBy },
    { name: 'B', location: `${path.join('lib', 'b', 'index.ts')}:2`, usedBy },
  ]);
});

test('follows tsconfig path aliases and baseUrl', async (t) => {
  const flagged = async (config, specifier) => {
    const dir = await project(t, {
      '.env.example': 'A=\n',
      'web/tsconfig.json': config,
      'web/app/form.tsx': `'use client';\nimport '${specifier}';`,
      'web/src/lib/a.ts': 'process.env.A;',
    });
    return (await check(dir)).notPublic.length === 1;
  };
  const alias = `{
    // comments and trailing commas are allowed
    "compilerOptions": { "paths": { "@/*": ["./src/*"], "@/x/*": ["./other/*"], "config": ["./src/lib/a.ts"], }, },
  }`;
  assert.ok(await flagged(alias, '@/lib/a'));
  assert.ok(await flagged(alias, 'config'));
  assert.ok(!(await flagged(alias, '@/x/lib/a')));
  assert.ok(await flagged('{ "compilerOptions": { "baseUrl": "src" } }', 'lib/a'));
  assert.ok(!(await flagged('{}', 'lib/a')));
  assert.ok(!(await flagged('not json', '@/lib/a')));
  for (const options of ['{ "paths": null }', '{ "baseUrl": 1, "paths": { "@/*": [null] } }']) {
    assert.ok(!(await flagged(`{ "compilerOptions": ${options} }`, '@/lib/a')), options);
  }
});

test('follows aliases inherited through extends', async (t) => {
  const flagged = async (files) => {
    const dir = await project(t, {
      'web/.env.example': 'A=\n',
      'web/app/form.tsx': `'use client';\nimport '@/a';`,
      'web/src/a.ts': 'process.env.A;',
      ...Object.fromEntries(Object.entries(files).map(([name, json]) => [name, JSON.stringify(json)])),
    });
    return (await check(path.join(dir, 'web'))).notPublic.length === 1;
  };
  const config = (paths, rest) => ({ ...rest, compilerOptions: { paths } });
  const right = { '@/*': ['./src/*'] };
  const wrong = { '@/*': ['./other/*'] };

  // Targets are relative to the file that sets them, through any number of files.
  assert.ok(await flagged({
    'web/tsconfig.json': { extends: '../config/next' },
    'config/next.json': { extends: './base.json' },
    'config/base.json': config({ '@/*': ['../web/src/*'] }),
  }));
  assert.ok(await flagged({
    'web/tsconfig.json': { extends: '../base.json' },
    'base.json': config({ '@/*': ['${configDir}/src/*'] }),
  }));
  // An inherited baseUrl applies to the project's own paths.
  assert.ok(await flagged({
    'web/tsconfig.json': config({ '@/*': ['./web/src/*'] }, { extends: '../base.json' }),
    'base.json': { compilerOptions: { baseUrl: '.' } },
  }));

  // The project's own paths win over inherited ones, and later bases over earlier ones.
  const bases = { 'web/right.json': config(right), 'web/wrong.json': config(wrong) };
  assert.ok(await flagged({ ...bases, 'web/tsconfig.json': config(right, { extends: './wrong.json' }) }));
  assert.ok(!(await flagged({ ...bases, 'web/tsconfig.json': config(wrong, { extends: './right.json' }) })));
  assert.ok(await flagged({ ...bases, 'web/tsconfig.json': { extends: ['./wrong.json', './right.json'] } }));
  assert.ok(!(await flagged({ ...bases, 'web/tsconfig.json': { extends: ['./right.json', './wrong.json'] } })));

  // Bases that are missing, circular or in a package don't get in the way.
  assert.ok(await flagged({
    'web/tsconfig.json': config(right, { extends: ['./nope', '@tsconfig/next', './loop'] }),
    'web/loop.json': { extends: './tsconfig' },
  }));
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
  await writeFile(path.join(dir, 'b.js'), `'use client';\nconst { NEXT_PUBLIC_C } = process.env;`);
  await writeFile(path.join(dir, '.env.example'), 'A=\nNEXT_PUBLIC_C=\n');
  assert.equal(run(dir), 1);
});
