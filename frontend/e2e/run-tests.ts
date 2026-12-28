import { exitWith, runSuite } from './run-suite';

console.log('[e2e] siblings — web: pnpm run e2e:web, desktop: pnpm run e2e:electron, smoke: pnpm run e2e:smoke');
exitWith(runSuite('e2e/playwright.config.ts'));
