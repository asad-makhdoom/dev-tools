#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { check } from './index.js';

const HELP = `Usage: envcheck [dir] [options]

Finds environment variables your code reads but .env.example doesn't list,
and server-only variables read in Next.js 'use client' files
or in the files they import.

Options:
  --example <file>  example file, relative to dir (default: .env.example)
  --ignore <names>  comma-separated variables to skip
  --strict          also fail when the example lists unused variables
  --json            print the result as JSON
  -h, --help        show this help

Exit codes: 0 no problems, 1 problems found, 2 could not run`;

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      example: { type: 'string' },
      ignore: { type: 'string', default: '' },
      strict: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    console.log(HELP);
  } else {
    const { missing, unused, notPublic } = await check(positionals[0] ?? '.', {
      example: values.example,
      ignore: values.ignore.split(',').map((s) => s.trim()).filter(Boolean),
    });

    if (values.json) {
      console.log(JSON.stringify({ missing, unused, notPublic }, null, 2));
    } else {
      if (missing.length) console.log('Missing from the example file:');
      for (const { name, locations } of missing) console.log(`  ${name}  (${locations.join(', ')})`);
      if (unused.length) console.log('Listed but never read:');
      for (const name of unused) console.log(`  ${name}`);
      if (notPublic.length) console.log("Read in client code without NEXT_PUBLIC_ (undefined in the browser):");
      for (const { name, location, usedBy } of notPublic) {
        console.log(`  ${name}  (${location}${usedBy ? `, used by ${usedBy}` : ''})`);
      }
      if (!missing.length && !unused.length && !notPublic.length) console.log('Everything is in sync.');
    }
    if (missing.length || notPublic.length || (values.strict && unused.length)) process.exitCode = 1;
  }
} catch (error) {
  console.error(`envcheck: ${error.message}`);
  process.exitCode = 2;
}
