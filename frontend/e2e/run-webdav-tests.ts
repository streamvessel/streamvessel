import { WEBDAV_PORT } from './env';
import { exitWith, runSuite } from './run-suite';

// The WebDAV server alone: this suite never talks to MiniStack.
exitWith(runSuite('e2e/playwright.webdav.config.ts', { service: 'webdav', ports: [['WebDAV', WEBDAV_PORT]] }));
