import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, ParamMap, Router, RouterLink } from '@angular/router';
import { ButtonModule } from 'primeng/button';
import { switchMap } from 'rxjs';
import { S3BackendConnectionService } from '../../sv/storage-manager/connectors/s3/backend/s3-backend-connection.service';
import { FolderOpener } from '../../sv/storage-manager/service/folder-opener.service';
import { AuthService } from '../../service/auth.service';
import { BrandingService } from '../../service/server-config/branding.service';
import { OPEN_LINK_SIGN_IN, OpenLink, OpenLinkFailure, folderOf, keptLinkUrl, openLinkFailure } from './open-link';
import { Location } from '@angular/common';
import { FederatedSignIn } from '../../service/federated-sign-in';
import { providerNameAtStart, providerNameOrDefault } from '../../service/server-config/provider-name';

export type OpenLinkView = 'opening' | 'signing-in' | 'failed';

/**
 * `/open?bucket=<name>&prefix=<path>`, the link a provider's console opens a bucket with.
 *
 * The parent route's guard has signed the user in: a signed-out user's link is saved and they go to
 * the provider's sign-in, which brings them back here, and a sign-in that fails stops on the sign-in
 * page (`ConsoleSignInAttempt`) rather than coming round again. A 401 from the resolve itself is this
 * page's to answer, and it stops the same way (`OPEN_LINK_SIGN_IN`). A provider sign-in that expired
 * while the Stream Vessel session lives (`FederatedSignInRequired`) is `FederatedSignIn`'s, as on a
 * connection's listing: the app's own sign-in page would send the user straight back. This page asks the server which of the
 * user's connections opens the bucket and opens the folder there with `FolderOpener`, through the
 * workspace: the explorer takes this page's place in history, so Back does not open it again.
 *
 * The link is read once and erased from the address, like `?open=`, and kept in its history entry's
 * state, so a reload of this page asks again and Try again uses what was read. Once the explorer
 * opens it takes the entry's place, so nothing reads the link again.
 */
@Component({
    selector: 'app-open-link',
    imports: [ButtonModule, RouterLink],
    templateUrl: './open-link.component.html',
    providers: [FolderOpener],
    // The page assigns its fields from HTTP callbacks; Eager draws them, as the app's other pages are.
    changeDetection: ChangeDetectionStrategy.Eager,
})
export class OpenLinkComponent implements OnInit {

    private readonly route = inject(ActivatedRoute);
    private readonly router = inject(Router);
    private readonly connections = inject(S3BackendConnectionService);
    private readonly folders = inject(FolderOpener);
    private readonly auth = inject(AuthService);
    private readonly branding = inject(BrandingService);
    private readonly destroyRef = inject(DestroyRef);
    private readonly location = inject(Location);
    private readonly signIn = inject(OPEN_LINK_SIGN_IN);
    readonly federatedSignIn = inject(FederatedSignIn);

    view: OpenLinkView = 'opening';
    failure: OpenLinkFailure | null = null;
    /** What the link asked for; null when it named no bucket. */
    link: OpenLink | null = null;

    /** The link as it arrived, kept for a sign-in to return to once it is erased. */
    private arrivedAt = '';

    get provider(): string {
        return providerNameOrDefault();
    }

    /** The same at the start of a sentence. */
    get providerAtStart(): string {
        return providerNameAtStart();
    }

    get consoleUrl(): string | null {
        return this.branding.branding?.consoleUrl ?? null;
    }

    ngOnInit(): void {
        const params = this.route.snapshot.queryParamMap;
        if (params.has('bucket') || params.has('prefix')) {
            this.arrivedAt = this.router.url;
            // Erased from the address, kept in the entry's state: a reload of this page (a slow open,
            // a refusal worth retrying) still knows what the link asked for, and no other entry does.
            const state: KeptLink = { openLinkUrl: this.arrivedAt };
            keptLinkUrl.write(this.arrivedAt);
            void this.router.navigate([], {
                relativeTo: this.route,
                queryParams: { bucket: null, prefix: null },
                queryParamsHandling: 'merge',
                replaceUrl: true,
                state,
            });
        } else {
            // The entry's own state after a reload; the tab's copy after a signed-out reload, which
            // came back through sign-in to a new entry.
            const kept = (this.location.getState() as Partial<KeptLink> | null)?.openLinkUrl ?? keptLinkUrl.read();
            this.arrivedAt = typeof kept === 'string' ? kept : this.router.url;
        }
        this.link = linkOf(this.router.parseUrl(this.arrivedAt).queryParamMap);
        this.open();
    }

    /** Asks again with what the link held. */
    open(): void {
        const link = this.link;
        if (!link) {
            this.fail({ kind: 'invalid-bucket' });
            return;
        }
        this.view = 'opening';
        this.failure = null;
        this.connections.resolveFederated(link.bucket, link.folder).pipe(
            switchMap(({ connectionId }) => {
                // Signed in: a later 401 is a session ending, not this link's sign-in failing.
                this.signIn.clear();
                keptLinkUrl.clear();
                return this.folders.open(connectionId, link.bucket, link.folder, { replaceUrl: true });
            }),
            takeUntilDestroyed(this.destroyRef),
        ).subscribe({
            next: result => {
                if (result === 'connectionGone') this.fail({ kind: 'connection-gone' });
            },
            error: (error: unknown) => {
                if (error instanceof HttpErrorResponse && error.status === 401) {
                    this.signInFor401();
                    return;
                }
                this.signIn.clear();
                this.fail(openLinkFailure(error));
            },
        });
    }

    /**
     * Sign in again after the provider sign-in expired (`FederatedSignInRequired`): the provider's
     * sign-in, which returns through the app's saved path, so it is told the link as it arrived.
     */
    federatedSignInAgain(): void {
        this.auth.saveRequestPath(this.arrivedAt);
        this.federatedSignIn.signIn();
    }

    /** The Sign in button after a failed one: a press is the user's own choice, so it always goes. */
    signInAgain(): void {
        this.signIn.started();
        this.leaveToSignIn();
    }

    /**
     * The resolve leaves its 401 to this page (`HANDLES_UNAUTHORIZED`). The first sends the user to
     * sign in and back to the link as it arrived, which the page has since erased; one more within
     * the minute means that sign-in did not take, and the page says so rather than going round again.
     * So does a tab that keeps no record, where nothing would stop the next 401 from going round.
     */
    private signInFor401(): void {
        if (!this.signIn.mayStart() || !this.signIn.started()) {
            this.fail({ kind: 'sign-in-failed' });
            return;
        }
        this.leaveToSignIn();
    }

    private leaveToSignIn(): void {
        this.view = 'signing-in';
        this.auth.login(this.arrivedAt, 'forced');
    }

    /** Try again is offered where asking again can get another answer. */
    get retryable(): boolean {
        const kind = this.failure?.kind;
        return kind === 'keys-unavailable' || kind === 'failed';
    }

    private fail(failure: OpenLinkFailure): void {
        this.view = 'failed';
        this.failure = failure;
    }
}

/** What the erased link leaves in its history entry's state: the address it arrived on. */
interface KeptLink {
    openLinkUrl: string;
}

/** What a link's query asks for; null when it names no bucket. */
function linkOf(params: ParamMap): OpenLink | null {
    const bucket = params.get('bucket')?.trim();
    return bucket ? { bucket, folder: folderOf(params.get('prefix')) } : null;
}
