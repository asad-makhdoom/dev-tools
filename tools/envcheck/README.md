# envcheck

Keeps `.env.example` honest. It scans a project's source and reports:

- **missing**: variables the code reads but the example file doesn't list
- **unused**: variables the example lists but nothing reads
- **not public**: variables without the `NEXT_PUBLIC_` prefix read in a Next.js `'use client'` file or a file it imports, where they are `undefined` in the browser
- **not inlined**: `NEXT_PUBLIC_` variables that such a file destructures, as in `const { NEXT_PUBLIC_URL } = process.env`, or reads through a parameter, as in `(env = process.env) => env.NEXT_PUBLIC_URL`, or through `env` taken from `process`. Next.js replaces `process.env.NEXT_PUBLIC_URL` but not these (for `env` from `process` it depends on the bundler), so they end up `undefined` in the browser too. Reads through a plain `const env = process.env` do get replaced and aren't reported

```sh
node tools/envcheck/cli.js ../my-app
```

```
Missing from the example file:
  DATABASE_URL  (lib/db.ts:4)
Read in client code without NEXT_PUBLIC_ (undefined in the browser):
  API_URL  (app/contact/form.tsx:12)
  API_KEY  (lib/api.ts:3, used by app/contact/form.tsx)
Not inlined in client code (undefined in the browser, write process.env.NAME):
  NEXT_PUBLIC_URL  (app/share.tsx:5)
```

| Option | Meaning |
| --- | --- |
| `--example <file>` | Example file, relative to the project (default `.env.example`) |
| `--ignore A,B` | Variables to skip |
| `--strict` | Also fail on unused variables |
| `--json` | Print JSON |

Besides `process.env` and `import.meta.env`, it understands Prisma's `env("DATABASE_URL")`, both in `.prisma` files and in config files that import `env` from `prisma/config`.

It also follows other names for the environment within a file: `const env = process.env`, `function load(env = process.env)` and `import { env } from 'node:process'`.

It exits with 0 when there are no problems, 1 when there are and 2 when it couldn't run, so it works as a CI step.

## Limits

- It matches text patterns and doesn't parse the code. Names built at runtime, such as `process.env[key]`, are not detected.
- An alias such as `const env = process.env` is followed from its declaration to the end of the block or function it belongs to, not into other files that import it. Variables and parameters that reuse the name inside that scope are recognised, except when they are destructured, as in `({ env }) => env.PORT`.
- Setting or deleting a variable, as in `process.env.TZ = 'UTC'`, doesn't count as reading it. `??=`, `||=` and `+=` do count.
- Variables in JavaScript comments are skipped. HTML comments in `.vue` and `.svelte` files are not.
- Client code is every file with a `'use client'` line plus what those files import, directly or through other files. Type-only imports and `'use server'` files are left out.
- Imports are followed when they are relative or use `paths` or `baseUrl` from the nearest `tsconfig.json` or `jsconfig.json` inside the project, including settings it inherits with `extends` from another file, even one outside the project folder. Configs extended from a package, and imports of packages, including workspace packages, are not followed.
- A shared file is flagged even if the client only uses an export that doesn't read the variable. Move server-only code to its own file, or use `--ignore`.
- Values in env files are never printed. A value that spans several lines, such as a private key, has to be in quotes; otherwise its lines are read as separate entries.
