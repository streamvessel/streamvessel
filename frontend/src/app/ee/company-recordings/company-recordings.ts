import type { CompanyRecordings } from '../../extension-points/company-recordings';

/** Everyone's recordings in a company, for Zoom and Webex; a server offers it with its Enterprise features on. */
export const COMPANY_RECORDINGS_FEATURE: CompanyRecordings = {
    detail: {
        zoom: 'Every user\'s recordings in the Zoom account. A Zoom admin has to approve it.',
        webex: 'Every host\'s recordings in your Webex organization. Needs a Webex admin or'
            + ' compliance officer to sign in.',
    },
    loadArchiveScope: () => import('./archive-scope.component').then(m => m.ArchiveScopeComponent),
};
