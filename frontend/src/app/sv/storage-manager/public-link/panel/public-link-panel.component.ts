import { Component, EventEmitter, Input, OnInit, Output, inject, ChangeDetectionStrategy } from '@angular/core';
import { rootNoun } from '../../connectors/connector-scheme';
import { ConnectionScope } from '../../common/connection-scope';
import { ExplorerItem } from '../../common/explorer-item';
import { ClipboardService } from '../../../../service/clipboard.service';
import { AppMessagesService } from '../../../../service/app-messages.service';
import { LINK_DATE_FORMAT, PublicLink, PublicLinkApiService, linkIsFor, publicLinkUrl } from '../public-link-api.service';

export interface ExpiryOption { label: string; days: number | null }

/** Never first: a public link lives until it is revoked unless its owner picks a date. */
export const EXPIRY_OPTIONS: ExpiryOption[] = [
    { label: 'Never', days: null },
    { label: '1 day', days: 1 },
    { label: '7 days', days: 7 },
    { label: '30 days', days: 30 },
];

/** The shortest a password may be; the backend refuses anything shorter. */
export const MIN_PASSWORD_LENGTH = 4;

/**
 * The Share dialog's Public link panel: publishes one file or folder as a Stream Vessel link, and
 * lists the links it already has so they can be copied again or revoked. The item's id is already
 * the absolute key, so it goes to the backend as it is, and the scope's root is the bucket.
 */
@Component({
    selector: 'app-public-link-panel',
    templateUrl: './public-link-panel.component.html',
    styleUrls: ['./public-link-panel.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class PublicLinkPanelComponent implements OnInit {
    private readonly api = inject(PublicLinkApiService);
    private readonly clipboard = inject(ClipboardService);
    private readonly messages = inject(AppMessagesService);

    readonly expiryOptions = EXPIRY_OPTIONS;
    readonly minPasswordLength = MIN_PASSWORD_LENGTH;
    readonly dateFormat = LINK_DATE_FORMAT;

    @Input({ required: true }) storageDescriptor!: ConnectionScope;
    @Input({ required: true }) item!: ExplorerItem;

    expiry: ExpiryOption = EXPIRY_OPTIONS[0];
    usePassword = false;
    password = '';
    creating = false;
    loadingLinks = true;
    /** The number of links, whenever `links` is set, once the item's list has been read: before
     *  that, `links` holds only what this panel made, which is no total. */
    @Output() readonly countChange = new EventEmitter<number>();

    get links(): PublicLink[] { return this._links; }
    set links(links: PublicLink[]) {
        this._links = links;
        if (this.listed) { this.countChange.emit(links.length); }
    }
    private _links: PublicLink[] = [];
    private listed = false;
    /** A read started later wins: the list GET is retried on a 5xx, so an older one can land last. */
    private readGeneration = 0;
    /** The link just made, shown at the top until the dialog closes. */
    created: PublicLink | null = null;
    /** The form for a new link. Folded away once one is made, so a second click on the same
     *  button does not make a second link; "Create another link" opens it again, reset. */
    formOpen = true;

    /** What this storage calls its root. */
    get root(): string {
        return rootNoun(this.storageDescriptor.connector);
    }

    ngOnInit(): void {
        this.loadLinks();
    }

    private loadLinks(): void {
        const generation = ++this.readGeneration;
        this.api.list(this.storageDescriptor.connectionId).subscribe({
            next: links => {
                if (generation !== this.readGeneration) { return; }
                this.listed = true;
                this.links = links.filter(link => linkIsFor(link, this.storageDescriptor.rootId, this.item));
                this.loadingLinks = false;
            },
            error: () => {
                if (generation === this.readGeneration) { this.loadingLinks = false; }
            },
        });
    }

    get passwordTooShort(): boolean {
        return this.usePassword && this.password.length < MIN_PASSWORD_LENGTH;
    }

    get audience(): string {
        return this.item.isFolder
            ? 'Anyone with the link can browse, view and download everything in this folder on a Stream Vessel page. Signed-in visitors can add it to their account.'
            : 'Anyone with the link can view and download this file on a Stream Vessel page.';
    }

    create(): void {
        if (this.creating || this.passwordTooShort) { return; }
        this.creating = true;
        this.api.create({
            connectionId: this.storageDescriptor.connectionId,
            bucket: this.storageDescriptor.rootId,
            key: this.item.id,
            folder: this.item.isFolder,
            expiresInDays: this.expiry.days,
            ...(this.usePassword ? { password: this.password } : {}),
        }).subscribe({
            next: link => {
                this.creating = false;
                this.created = link;
                this.links = [link, ...this.links];
                if (!this.listed) { this.loadLinks(); }
                this.resetForm();
                this.formOpen = false;
                void this.copy(link);
            },
            error: err => {
                this.creating = false;
                this.messages.showError(err, 'The public link could not be created');
            },
        });
    }

    createAnother(): void {
        this.resetForm();
        this.formOpen = true;
    }

    url(link: PublicLink): string {
        return publicLinkUrl(link.token);
    }

    /** The address with its middle left out. */
    shortUrl(link: PublicLink): string {
        const url = this.url(link).replace(/^https?:\/\//, '');
        return url.slice(0, url.lastIndexOf('/') + 1) + '…' + link.token.slice(-6);
    }

    get linkHost(): string {
        return publicLinkUrl('').replace(/^https?:\/\//, '') + '…';
    }

    copy(link: PublicLink): Promise<void> {
        return this.clipboard.copy(this.url(link), 'Public link copied');
    }

    revoke(link: PublicLink): void {
        this.api.revoke(link.id).subscribe({
            next: () => {
                this.links = this.links.filter(l => l.id !== link.id);
                if (!this.listed) { this.loadLinks(); }
                if (this.created?.id === link.id) { this.created = null; }
                this.messages.showInfo('Public link revoked');
            },
            error: err => this.messages.showError(err, 'The public link could not be revoked'),
        });
    }

    private resetForm(): void {
        this.expiry = EXPIRY_OPTIONS[0];
        this.password = '';
        this.usePassword = false;
    }
}
