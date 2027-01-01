#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { check } from './index.js';

const HELP = `Usage: envcheck [dir] [options]

Finds environment variables your code reads but .env.example doesn't list,
and variables that are undefined in the browser because a Next.js
'use client' file, or a file it imports, reads them without the
NEXT_PUBLIC_ prefix or by destructuring process.env.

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
    const { missing, unused, notPublic, notInlined } = await check(positionals[0] ?? '.', {
      example: values.example,
      ignore: values.ignore.split(',').map((s) => s.trim()).filter(Boolean),
    });

    if (values.json) {
      console.log(JSON.stringify({ missing, unused, notPublic, notInlined }, null, 2));
    } else {
      if (missing.length) console.log('Missing from the example file:');
      for (const { name, locations } of missing) console.log(`  ${name}  (${locations.join(', ')})`);
      if (unused.length) console.log('Listed but never read:');
      for (const name of unused) console.log(`  ${name}`);
      const printClient = (title, reads) => {
        if (reads.length) console.log(title);
        for (const { name, location, usedBy } of reads) {
          console.log(`  ${name}  (${location}${usedBy ? `, used by ${usedBy}` : ''})`);
        }
      };
      printClient('Read in client code without NEXT_PUBLIC_ (undefined in the browser):', notPublic);
      printClient('Destructured in client code (undefined in the browser, write process.env.NAME):', notInlined);
      if (![missing, unused, notPublic, notInlined].some((list) => list.length)) console.log('Everything is in sync.');
    }
    if (missing.length || notPublic.length || notInlined.length || (values.strict && unused.length)) process.exitCode = 1;
  }
} catch (error) {
  console.error(`envcheck: ${error.message}`);
  process.exitCode = 2;
}
