import { InjectionToken, Type } from '@angular/core';

/**
 * Dialogs that use the service opening them. That service importing its dialog would close an import
 * loop (`scripts/import-cycles.test.mjs`), so `SvModule`, which declares the dialogs, hands them over.
 */
export const RENAME_DIALOG = new InjectionToken<Type<unknown>>('RENAME_DIALOG');
export const CREATE_FOLDER_DIALOG = new InjectionToken<Type<unknown>>('CREATE_FOLDER_DIALOG');
/** Loops through the file viewer, which opens Properties, which opens this dialog, which opens the viewer. */
export const VERSION_HISTORY_DIALOG = new InjectionToken<Type<unknown>>('VERSION_HISTORY_DIALOG');
