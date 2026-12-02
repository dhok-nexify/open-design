import { execFile } from 'node:child_process';
import { closeSync, cpSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/**
 * Fails when a file that opts out of type checking with `// @ts-nocheck` names
 * an identifier that does not exist.
 *
 * The whole-file opt-out is how `server.ts` carried `commentRecipientCache` (a
 * value nobody defined) and `renderOdNextRuntimeFactsV2` (a function that no
 * longer exists) through review and two builds: tsc never looked at the file,
 * so both surfaced as ReferenceError inside a request instead of as a compile
 * error.
 *
 * The check copies `src/` to a scratch tree with those banners removed,
 * compiles that tree with the real tsconfig options, and reports only the
 * diagnostics that predict a runtime crash: TS2304 and TS2552 (cannot find a
 * name) plus TS2448/TS2454 (used before assigned). Every other diagnostic is
 * ignored so the gate stays actionable for files opted out on purpose.
 */

const NOCHECK_BANNER = /^\/\/ @ts-nocheck\r?\n/u;
const RUNTIME_CRASH_CODES = new Set(['2304', '2448', '2454', '2552', '2580']);
const SOURCE_EXTENSIONS = ['.ts', '.tsx'] as const;

/** Read only the header bytes: a whole-file read here would be I/O bound. */
function hasBanner(filePath: string): boolean {
  const handle = openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(64);
    const read = readSync(handle, header, 0, header.length, 0);
    return read > 0 && header.subarray(0, read).toString('utf8').startsWith('// @ts-nocheck');
  } finally {
    closeSync(handle);
  }
}

/** Paths (relative to `root`) of source files that opt out of checking. */
function collectOptedOutFiles(root: string, directory = root): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectOptedOutFiles(root, absolutePath));
      continue;
    }
    if (!SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) continue;
    if (hasBanner(absolutePath)) found.push(path.relative(root, absolutePath));
  }
  return found;
}

/** Strip the banner in place, keeping its line so reported lines still match. */
function stripBanner(filePath: string): void {
  const text = readFileSync(filePath, 'utf8');
  writeFileSync(filePath, text.replace(NOCHECK_BANNER, '\n'), 'utf8');
}

async function tscEntry(packageRoot: string): Promise<string> {
  const require = createRequire(path.join(packageRoot, 'package.json'));
  const manifestPath = require.resolve('@typescript/native/package.json');
  return path.join(path.dirname(manifestPath), 'bin', 'tsc');
}

async function main(): Promise<void> {
  const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const sourceRoot = path.join(packageRoot, 'src');
  const optedOut = collectOptedOutFiles(sourceRoot);
  if (optedOut.length === 0) {
    console.log('unchecked-identifier check: no @ts-nocheck files');
    return;
  }

  const stagingRoot = path.join(packageRoot, '.tmp', 'unchecked-identifiers');
  rmSync(stagingRoot, { recursive: true, force: true });
  mkdirSync(stagingRoot, { recursive: true });
  try {
    const stagedSource = path.join(stagingRoot, 'src');
    cpSync(sourceRoot, stagedSource, { recursive: true });
    for (const relativePath of optedOut) stripBanner(path.join(stagedSource, relativePath));

    const stagedConfig = path.join(stagingRoot, 'tsconfig.json');
    writeFileSync(stagedConfig, `${JSON.stringify({
      extends: '../../tsconfig.json',
      compilerOptions: { noEmit: true, rootDir: './src', outDir: './out' },
      include: ['./src/**/*.ts', './src/**/*.tsx'],
      exclude: [],
    }, null, 2)}\n`, 'utf8');

    let output = '';
    try {
      const result = await execFileAsync(
        process.execPath,
        [await tscEntry(packageRoot), '-p', stagedConfig],
        { cwd: packageRoot, maxBuffer: 64 * 1024 * 1024 },
      );
      output = result.stdout;
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string };
      output = [failure.stdout ?? '', failure.stderr ?? ''].join('\n');
    }

    const offenders = output
      .split(/\r?\n/u)
      .filter((line) => {
        const match = /error TS(\d+):/u.exec(line);
        return match !== null && RUNTIME_CRASH_CODES.has(match[1] ?? '');
      })
      .map((line) => line
        .replace(stagingRoot + path.sep, '')
        .replace(path.relative(packageRoot, stagingRoot) + path.sep, '')
        .split(path.sep).join('/'));

    if (offenders.length > 0) {
      console.error('unchecked-identifier check failed:');
      for (const offender of offenders) console.error(`  ${offender}`);
      console.error('A file with @ts-nocheck must not name identifiers that do not exist.');
      process.exitCode = 1;
      return;
    }

    console.log(`unchecked-identifier check: ${optedOut.length} @ts-nocheck file(s) clean`);
  } finally {
    rmSync(stagingRoot, { recursive: true, force: true });
  }
}

await main();
