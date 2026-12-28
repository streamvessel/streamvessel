import { Component, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { ClipboardService } from '../../../../service/clipboard.service';
import { AppMessagesService, summarizeError } from '../../../../service/app-messages.service';
import { packagedApp } from '../../../../service/target';
import { LINK_DATE_FORMAT, PublicLink, PublicLinkApiService, publicLinkUrl } from '../public-link-api.service';

/** Every public link the user has published, to copy again or revoke. Made from the item menu. */
@Component({
    selector: 'app-public-links',
    templateUrl: './public-links.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class PublicLinksComponent implements OnInit {
    private readonly api = inject(PublicLinkApiService);
    private readonly clipboard = inject(ClipboardService);
    private readonly messages = inject(AppMessagesService);
    private readonly server = inject(ServerFeatures);

    /** Adding a link to an account, and the Shared access page that lists who did, need sharing served. */
    get sharingShown(): boolean {
        return this.server.shown('sharing');
    }

    readonly dateFormat = LINK_DATE_FORMAT;

    links: PublicLink[] = [];
    loading = true;
    error = '';

    ngOnInit(): void {
        this.api.list().subscribe({
            next: links => {
                this.links = links;
                this.loading = false;
            },
            error: err => {
                this.loading = false;
                this.error = summarizeError(err, 'Your public links could not be loaded');
            },
        });
    }

    /** Restores template type-checking inside the `pTemplate` row, whose `let-` is `any`. */
    asLink(link: PublicLink): PublicLink {
        return link;
    }

    location(link: PublicLink): string {
        return link.key ? `${link.bucket}/${link.key}` : `${link.bucket}/`;
    }

    addedLabel(link: PublicLink): string {
        const count = link.addedCount;
        return count === 0 ? 'No one yet' : count === 1 ? '1 person' : `${count} people`;
    }

    expired(link: PublicLink): boolean {
        return !!link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now();
    }

    /**
     * Open goes to the app's own `p/:token` page: in a new tab on web, and in place in a packaged
     * app, where the web address that Copy hands out would leave the extension or the desktop app.
     */
    readonly opensInApp = packagedApp();

    /** The address others open, which Copy hands out on every target. */
    url(link: PublicLink): string {
        return publicLinkUrl(link.token);
    }

    copy(link: PublicLink): void {
        void this.clipboard.copy(this.url(link), 'Public link copied');
    }

    revoke(link: PublicLink): void {
        this.api.revoke(link.id).subscribe({
            next: () => {
                this.links = this.links.filter(l => l.id !== link.id);
                this.messages.showInfo('Public link revoked');
            },
            error: err => this.messages.showError(err, 'The public link could not be revoked'),
        });
    }
}
