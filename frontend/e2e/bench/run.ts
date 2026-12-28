import { exitWith, runSuite } from '../run-suite';

// NO_BUILD=1 reuses dist/extension, so a before/after pair can time two builds made by hand.
exitWith(runSuite('e2e/playwright.bench.config.ts', { build: process.env['NO_BUILD'] !== '1' }));
