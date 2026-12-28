import { Injectable } from '@angular/core';
import { RecordingsConnector } from '../recordings/recordings.connector';
import { WebexApiService } from './webex-api.service';

/**
 * Webex meeting recordings. A meeting folder is one Webex recording, whose video, audio and
 * transcript are its files. Webex moves a whole recording to its recycle bin and back, never one
 * file of it, so Delete and Restore are offered on the folder alone. A month's listing names only
 * the video; the folder's files come from the recording's own details (`GET /meeting`).
 */
@Injectable({ providedIn: 'root' })
export class WebexConnector extends RecordingsConnector {

    protected readonly connectorId = 'webex';
    protected readonly provider = 'Webex';
    protected readonly perFileTrash = false;
    protected readonly listingHasAllFiles = false;

    constructor(api: WebexApiService) {
        super(api);
    }
}
