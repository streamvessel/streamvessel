import { Component, ChangeDetectionStrategy } from '@angular/core';
import { ServerConfigLoader } from '../service/server-config/server-config-loader.service';

/**
 * Shown instead of the web app while it has no answer from the server, fresh or kept, since what
 * the app shows depends on it. The loader asks again every few seconds; the app opens once it answers.
 */
@Component({
    selector: 'app-server-unreachable',
    templateUrl: './server-unreachable.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ServerUnreachableComponent {

    constructor(private loader: ServerConfigLoader) {
    }

    retry(): void {
        this.loader.retryNow();
    }
}
