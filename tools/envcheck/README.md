# envcheck

Keeps `.env.example` honest. It scans a project's source and reports:

- **missing**: variables the code reads but the example file doesn't list
- **unused**: variables the example lists but nothing reads
- **not public**: variables without the `NEXT_PUBLIC_` prefix read in a Next.js `'use client'` file, where they are `undefined` in the browser

```sh
node tools/envcheck/cli.js ../my-app
```

```
Missing from the example file:
  DATABASE_URL  (lib/db.ts:4)
Read in a 'use client' file without NEXT_PUBLIC_ (undefined in the browser):
  API_URL  (app/contact/form.tsx:12)
```

| Option | Meaning |
| --- | --- |
| `--example <file>` | Example file, relative to the project (default `.env.example`) |
| `--ignore A,B` | Variables to skip |
| `--strict` | Also fail on unused variables |
| `--json` | Print JSON |

It exits with 0 when there are no problems, 1 when there are and 2 when it couldn't run, so it works as a CI step.

## Limits

- It matches text patterns and doesn't parse the code. Names built at runtime, such as `process.env[key]`, are not detected.
- Variables in JavaScript comments are skipped. HTML comments in `.vue` and `.svelte` files are not.
- Client components are recognised by their own `'use client'` line. A file that is only imported by one is not flagged.
- Values in env files are never printed.
