import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnInit } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Observable } from 'rxjs';
import { Connection } from '../../storage-manager/service/dto/connection';
import { ServerFeatures } from '../../../service/server-config/server-features.service';
import {
    DEFAULT_OLD_VERSION_DAYS, isVersioningNotSupported, NO_VERSIONING_TO_TURN_ON, OpenVersioningRequest, VERSIONING_WARNING,
    VersioningRequestsService,
} from './versioning-requests.service';

@Component({
    selector: 'app-versioning-requests',
    templateUrl: './versioning-requests.component.html',
    changeDetection: ChangeDetectionStrategy.OnPush,
    standalone: false,
})
export class VersioningRequestsComponent implements OnInit {
    /** The owner's connections, from the page's own list. */
    @Input() connections: Connection[] = [];

    requests: OpenVersioningRequest[] = [];
    busy: string | null = null;
    problem: string | null = null;
    readonly warning = VERSIONING_WARNING;
    days = DEFAULT_OLD_VERSION_DAYS;

    constructor(private service: VersioningRequestsService, private serverFeatures: ServerFeatures,
                private cdr: ChangeDetectorRef) {
    }

    ngOnInit(): void {
        if (!this.serverFeatures.shown('assistant')) return;
        this.load();
    }

    nameOf(request: OpenVersioningRequest): string {
        return this.connections.find(c => c.connectionId === request.connectionId)?.connectionName || 'Your connection';
    }

    turnOn(request: OpenVersioningRequest): void {
        this.act(request, this.service.turnOn(request.connectionId, request.bucket, this.days), error => {
            if (isVersioningNotSupported(error)) return NO_VERSIONING_TO_TURN_ON;
            if (error.status === 403) return 'The storage refused to turn on versioning. Its account may not allow it.';
            return 'Versioning could not be turned on. Try again.';
        });
    }

    dismiss(request: OpenVersioningRequest): void {
        this.act(request, this.service.dismiss(request.id), () => 'The request could not be dismissed. Try again.');
    }

    private act(request: OpenVersioningRequest, action$: Observable<unknown>,
                failure: (error: HttpErrorResponse) => string): void {
        this.busy = request.id;
        this.problem = null;
        this.cdr.markForCheck();
        action$.subscribe({
            next: () => {
                this.busy = null;
                this.cdr.markForCheck();
                this.load();
            },
            error: (error: HttpErrorResponse) => {
                this.busy = null;
                this.problem = failure(error);
                this.cdr.markForCheck();
            },
        });
    }

    private load(): void {
        this.service.open().subscribe({
            next: requests => {
                this.requests = requests;
                this.cdr.markForCheck();
            },
            // A server without the route, or the assistant switched off: nothing to show.
            error: () => this.cdr.markForCheck(),
        });
    }
}
