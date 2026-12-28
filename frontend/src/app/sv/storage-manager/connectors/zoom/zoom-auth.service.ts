import { Injectable } from '@angular/core';
import { WebAuthFlow } from '../../../../service/runtime/web-auth-flow';
import { RecordingsAuthService } from '../recordings/recordings-auth';
import { ZoomApiService } from './zoom-api.service';

/** Zoom's sign-in (`RecordingsAuthService`). */
@Injectable({ providedIn: 'root' })
export class ZoomAuthService extends RecordingsAuthService {

    protected readonly provider = 'Zoom';
    protected readonly extensionPath = 'zoom';

    constructor(api: ZoomApiService, webAuthFlow: WebAuthFlow) {
        super(api, webAuthFlow);
    }
}
