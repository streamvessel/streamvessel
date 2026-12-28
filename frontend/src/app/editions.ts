import { EeModule } from './ee/ee.module';

/**
 * The editions this build contains, which `AppModule` imports. The only file outside `ee/` that
 * names it: the `community` configurations in `angular.json` replace this file with
 * `editions.community.ts`, and then nothing needs the folder.
 */
export const EDITION_MODULES = [EeModule];
