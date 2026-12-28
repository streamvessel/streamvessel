import { Injectable } from '@angular/core';
import { RecordingsConnector } from '../recordings/recordings.connector';
import { ZoomApiService } from './zoom-api.service';

/** Zoom cloud recordings. Zoom trashes and restores one file of a meeting as well as the whole. */
@Injectable({ providedIn: 'root' })
export class ZoomConnector extends RecordingsConnector {

    protected readonly connectorId = 'zoom';
    protected readonly provider = 'Zoom';
    protected readonly perFileTrash = true;
    protected readonly listingHasAllFiles = true;

    constructor(api: ZoomApiService) {
        super(api);
    }
}
