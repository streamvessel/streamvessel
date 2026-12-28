import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { CHECKOUT_ROOT } from '../env';
import { exitWith, runSuite } from '../run-suite';
import { summarize } from './summary';

/*
 * The transfer UX smoke test: `pnpm run e2e:smoke`. Starts this checkout's MiniStack, builds the
 * extension, runs every scenario with a video each, and writes the results into one folder.
 *
 *   SMOKE_GREP="E1 |D7 "   only these scenarios (the id, then a space, so D1 is not D10)
 *   NO_BUILD=1             reuse dist/extension; rebuild after any change under src/
 *   OUT=<dir>              where results go (default smoke-results/)
 *
 * Exits with Playwright's status: a scenario that breaks an expectation fails the run.
 */

const out = path.resolve(CHECKOUT_ROOT, process.env['OUT'] || 'smoke-results');
const MARK = '.transfer-ux-smoke';

/** Empties `out` only when it is a previous run's (or empty), never some other folder. */
function prepare(): void {
    if (existsSync(out) && readdirSync(out).length > 0) {
        if (!existsSync(path.join(out, MARK))) {
            throw new Error(`${out} is not empty and holds no earlier smoke run; choose another OUT`);
        }
        rmSync(out, { recursive: true, force: true });
    }
    mkdirSync(path.join(out, 'videos'), { recursive: true });
    writeFileSync(path.join(out, MARK), '');
}

async function main(): Promise<number> {
    prepare();
    process.env['E2E_VIDEO_DIR'] = path.join(out, 'videos');
    process.env['PLAYWRIGHT_JSON_OUTPUT_NAME'] = path.join(out, 'results.json');
    const status = await runSuite('e2e/playwright.smoke.config.ts',
        { args: ['--trace', 'off', '--reporter=line,json'], build: !process.env['NO_BUILD'] });
    // Again, in case OUT is inside Playwright's outputDir, which it empties when a run starts.
    writeFileSync(path.join(out, MARK), '');
    const results = path.join(out, 'results.json');
    if (existsSync(results)) {
        writeFileSync(path.join(out, 'summary.md'), summarize(results));
        console.log(`[smoke] summary: ${path.join(out, 'summary.md')}`);
    } else {
        console.error('[smoke] no results.json: the run ended before Playwright reported');
    }
    console.log(`[smoke] videos:  ${path.join(out, 'videos')}`);
    return status;
}

exitWith(main());
