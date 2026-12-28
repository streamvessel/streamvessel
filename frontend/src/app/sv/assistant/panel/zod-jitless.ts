import { config } from 'zod/v4/core';

/**
 * Zod 4 (`@ag-ui/*` imports `zod/v4`) compiles schemas with `new Function` and probes for eval as
 * each is made; the app runs no eval. Imported first, so it runs before any schema is made.
 */
config({ jitless: true });
