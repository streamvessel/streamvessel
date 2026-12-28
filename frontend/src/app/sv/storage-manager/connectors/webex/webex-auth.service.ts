import { Injectable } from '@angular/core';
import { WebAuthFlow } from '../../../../service/runtime/web-auth-flow';
import { RecordingsAuthService } from '../recordings/recordings-auth';
import { WebexApiService } from './webex-api.service';

/** Webex's sign-in (`RecordingsAuthService`); the extension lands on its own `webex` path. */
@Injectable({ providedIn: 'root' })
export class WebexAuthService extends RecordingsAuthService {

    protected readonly provider = 'Webex';
    protected readonly extensionPath = 'webex';

    constructor(api: WebexApiService, webAuthFlow: WebAuthFlow) {
        super(api, webAuthFlow);
    }
}
