import { InjectionToken, Type } from '@angular/core';

/** A recordings connector, by its id. */
export type RecordingsCompanyConnector = 'zoom' | 'webex';

/** Whose recordings an archive copies. The contributed picker changes it in place. */
export interface ArchiveScope {
    everyone: boolean;
    /** The chosen users' ids, while not everyone. */
    userIds: string[];
    /** The account's users, once they are read. */
    users: { id: string; email?: string }[];
}

/**
 * Connecting a whole company's recordings (Zoom, Webex) rather than one person's. Unprovided, the
 * connect dialog offers only the personal kind, whatever the server has.
 */
export interface CompanyRecordings {
    /** The line under the connect dialog's company choice. */
    detail: Record<RecordingsCompanyConnector, string>;
    /**
     * The archive dialog's choice of users, a component with one input, `scope`. A loader, so the
     * module that provides it keeps the component out of the initial bundle.
     */
    loadArchiveScope: () => Promise<Type<unknown>>;
}

export const COMPANY_RECORDINGS = new InjectionToken<CompanyRecordings>('COMPANY_RECORDINGS');
