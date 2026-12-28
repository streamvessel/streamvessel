import { Component, DestroyRef, EventEmitter, Input, OnChanges, OnDestroy, OnInit, Output, inject, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { MenuItem } from 'primeng/api';
import { Menu } from 'primeng/menu';
import { catchError, forkJoin, map, Observable, of, Subject, switchMap } from 'rxjs';
import { BreadcrumbSegment } from '../file-explorer-types';
import { schemeFor } from '../../../connectors/connector-scheme';
import { ConnectionScope } from '../../../common/connection-scope';
import { ConnectorRegistry } from '../../../connectors/connector-registry.service';
import { LocationAddresses } from '../../../connectors/location-addresses';
import { ARCHIVE_READ_ONLY, isArchivePath } from '../../../common/archive/archive-path';
import { ClipboardService } from '../../../../../service/clipboard.service';
import { KeyValueStorage } from '../../../../../service/runtime/key-value-storage';
import { addressFor, COPY_CHOICE_KEY, COPY_CHOICES, CopyChoice, previewTail } from './copy-path';

/** Which share entries the right-click and copy menus offer for a folder of this connection. */
export interface BreadcrumbSharing {
    /** "Share…": the item menu's gate for a folder (`shareOffered`). */
    share: boolean;
    /** "Use with AI apps…": the item menu's gate too (`aiEntryOffered`). */
    ai: boolean;
}

/** A folder of the breadcrumb to share: its id, and the way to open on. */
export interface BreadcrumbShare {
    id: string;
    method?: 'ai';
}

/** A request for every segment's addresses, and what it is keyed by. */
interface Locate {
    key: string;
    scope: ConnectionScope | null;
    segments: BreadcrumbSegment[];
}

/** What the connector answered for each segment, for the request with this key. */
interface Located {
    key: string;
    addresses: (LocationAddresses | undefined)[];
}

/**
 * What an answer depends on: the scope and the folder ids, never the labels. A relabel (the
 * connector's trail arriving) or a refresh hands over a new array of the same place, and must
 * neither ask again nor drop the answer it has.
 */
function locationKey(scope: ConnectionScope | null, segments: BreadcrumbSegment[]): string {
    return JSON.stringify([scope?.connectionId, scope?.rootId, scope?.connector, scope?.rootPrefix,
                           segments.map(segment => segment.id)]);
}

/**
 * The current location, rendered as the path it is — with the scheme its connector
 * actually uses, which for everything but S3 is none.
 *
 * Hand-rolled rather than p-breadcrumb: this needs a scheme prefix, a `/` separator
 * instead of PrimeNG's chevron, and per-segment inert rendering for the part of the
 * path a scoped connection sits above. PrimeNG's MenuItem model offers none of those,
 * and its links render without an href — which is what left the pointer as a text
 * caret over something clickable.
 *
 * It also hosts the root switcher (the list belongs to the bucket selector) and the copy
 * controls, which copy what the connector says each place's address is
 * (`Connector.locationAddresses`) and are absent where it says nothing.
 */
@Component({
    selector: 'app-explorer-breadcrumb',
    templateUrl: './explorer-breadcrumb.component.html',
    styleUrls: ['../../../common/place-chip.scss', './explorer-breadcrumb.component.scss'],
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class ExplorerBreadcrumbComponent implements OnInit, OnChanges, OnDestroy {

    @Input() segments: BreadcrumbSegment[] = [];

    /** The location's scope, whose connector names the scheme and the addresses. A missing
     *  connector means s3, as it does throughout the scope contract. */
    @Input() scope: ConnectionScope | null = null;

    /** The root caret's label ("Switch bucket"), or null for no caret. */
    @Input() switchRootLabel: string | null = null;

    /** Share entries for a segment's folder, or null for none. */
    @Input() sharing: BreadcrumbSharing | null = null;

    get scheme(): string {
        return schemeFor(this.scope?.connector);
    }

    @Output() navigate = new EventEmitter<string>();

    /** The root caret was pressed; the list opens at the event's target. */
    @Output() switchRoot = new EventEmitter<Event>();

    /** A share entry was chosen for a segment's folder. */
    @Output() shareFolder = new EventEmitter<BreadcrumbShare>();

    /** The Read-only chip's tooltip. */
    readonly readOnlyReason = ARCHIVE_READ_ONLY;

    /** Briefly true after a copy: shows a check instead of the copy icon. */
    copied = false;
    /** Entries of the copy menu or the right-click menu, whichever opened last. */
    menuItems: MenuItem[] = [];
    private menuOf: 'copy' | 'segment' = 'copy';
    private readonly destroyRef = inject(DestroyRef);
    private choice: CopyChoice = 'full';
    private copiedTimer?: ReturnType<typeof setTimeout>;
    private readonly locate$ = new Subject<Locate>();
    /** The key of what is on screen; an answer counts only while it matches. */
    private wanted = '';
    private located: Located = { key: '', addresses: [] };

    constructor(private clipboard: ClipboardService, private storage: KeyValueStorage,
                private registry: ConnectorRegistry) {
        // switchMap: a folder move drops the answer still on its way for the folder before.
        // Subscribed here, before the first ngOnChanges asks.
        this.locate$.pipe(
            switchMap(request => this.locate(request)),
            takeUntilDestroyed(),
        ).subscribe(located => this.located = located);
    }

    /** Once per change, after both inputs are set: asking from each setter paired the new
     *  segments with the previous connection's scope. */
    ngOnChanges(): void {
        const key = locationKey(this.scope, this.segments);
        if (key !== this.wanted) {
            this.wanted = key;
            this.locate$.next({ key, scope: this.scope, segments: this.segments });
        }
    }

    ngOnInit(): void {
        this.storage.get<CopyChoice>(COPY_CHOICE_KEY).then(choice => this.useChoice(choice)).catch(() => undefined);
        // Follow a choice made in another pane.
        this.storage.onChangedWithPrefix(COPY_CHOICE_KEY)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe(change => this.useChoice(change.value));
    }

    private useChoice(choice: unknown): void {
        if (COPY_CHOICES.includes(choice as CopyChoice)) {
            this.choice = choice as CopyChoice;
        }
    }

    /** Every segment's addresses, asked of the connector at once so a right-click needs no wait. */
    private locate({ key, scope, segments }: Locate): Observable<Located> {
        const none = of({ key, addresses: [] });
        if (!scope?.rootId || segments.length === 0) {
            return none;
        }
        const connector = this.registry.for(scope);
        if (!connector.locationAddresses) {
            return none;
        }
        // The port says an answer never fails; the catch keeps one connector that does from
        // ending this subscription, and with it every copy for the life of the pane.
        return forkJoin(segments.map(segment => connector.locationAddresses!(scope, segment.id).pipe(
            catchError(() => of(undefined))))).pipe(
            map(addresses => ({ key, addresses })));
    }

    ngOnDestroy(): void {
        clearTimeout(this.copiedTimer);
    }

    /** The addresses of segment `index`, once the connector has answered for what is on screen. */
    private addressesAt(index: number): LocationAddresses | undefined {
        return this.located.key === this.wanted ? this.located.addresses[index] : undefined;
    }

    /** The location on screen's addresses; none means no copy button. */
    get here(): LocationAddresses | undefined {
        return this.addressesAt(this.segments.length - 1);
    }

    /** Whether the copy button has a menu: where there is more than one way to write it down. */
    get offersChoices(): boolean {
        const here = this.here;
        return !!(here?.key || here?.root);
    }

    /** Label of the one-click copy, which repeats the last choice. */
    get copyLabel(): string {
        const here = this.here;
        if (!here) {
            return '';
        }
        return this.choice !== 'full' && here[this.choice] ? here[this.choice]!.label : here.button ?? here.full.label;
    }

    /**
     * Index-tracked, which is safe because the list is purely positional and every
     * field is re-bound. Without it, `buildBreadcrumb` returning fresh objects on each
     * navigation tears down every anchor — so activating one by keyboard destroys the
     * element that had focus and drops the user back to the top of the page.
     */
    trackSegment(index: number): number {
        return index;
    }

    /**
     * The template only renders an anchor for a navigable segment, so this guard is
     * not reachable from the DOM — it exists for direct callers and to keep the
     * emit-nothing behaviour asserted. It cannot protect against `buildBreadcrumb`
     * marking the wrong segment navigable; that invariant is covered in the mapper's
     * own specs.
     */
    onSegmentClick(segment: BreadcrumbSegment): void {
        if (segment.navigable) {
            this.navigate.emit(segment.prefix);
        }
    }

    copyDefault(): void {
        const here = this.here;
        if (here) {
            void this.copy(addressFor(here, this.choice).text);
        }
    }

    openCopyMenu(event: Event, menu: Menu): void {
        const here = this.here;
        if (!here) {
            return;
        }
        this.menuItems = COPY_CHOICES
            .filter(choice => here[choice] !== undefined)
            .map(choice => {
                const { text, label } = here[choice]!;
                return {
                    label,
                    state: { preview: previewTail(text), full: text, testid: `copy-path-${choice}` },
                    command: () => {
                        this.choice = choice;
                        this.storage.set(COPY_CHOICE_KEY, choice).catch(() => undefined);
                        void this.copy(text);
                    },
                };
            });
        this.menuItems = [...this.menuItems, ...this.shareEntries(this.segments.length - 1)];
        // Shared with the right-click menu: switch to these entries rather than close.
        if (menu.visible && this.menuOf !== 'copy') {
            menu.hide();
        }
        this.menuOf = 'copy';
        menu.toggle(event);
    }

    /** Right-click menu: copy the address up to this segment, where it has one, or its name. */
    onSegmentContextMenu(event: MouseEvent, index: number, menu: Menu): void {
        const segment = this.segments[index];
        if (!segment) {
            return;
        }
        event.preventDefault();
        const addresses = this.addressesAt(index);
        const path = addresses?.full;
        const toHere = `${addresses?.button ?? path?.label} to here`;
        // The root's name is its root address where the two are one (a bucket), and is named so.
        const root = index === 0 && addresses?.root?.text === segment.label ? addresses.root : undefined;
        this.menuItems = [
            ...(path ? [{ label: toHere,
                          state: { preview: previewTail(path.text), full: path.text, testid: 'copy-segment-path' },
                          command: () => void this.copy(path.text) }] : []),
            { label: root?.label ?? (index > 0 ? 'Copy folder name' : 'Copy name'),
              state: { preview: previewTail(segment.label), full: segment.label, testid: 'copy-segment-name' },
              command: () => void this.copy(segment.label) },
            ...this.shareEntries(index),
        ];
        this.menuOf = 'segment';
        menu.show(event);
    }

    /**
     * Share… and AI apps for the folder of segment `index`: one inside the scope (a segment above
     * a limited connection's root is not the user's to give) and outside an archive, which
     * nothing can share. The bucket root shares the whole bucket.
     */
    private shareEntries(index: number): MenuItem[] {
        const segment = this.segments[index];
        const sharing = this.sharing;
        if (!segment?.navigable || !sharing || isArchivePath(segment.id) || (!sharing.share && !sharing.ai)) {
            return [];
        }
        const id = segment.id;
        return [
            { separator: true },
            ...(sharing.share ? [{ label: 'Share…', icon: 'sv-icon sv-icon-share-2', state: { testid: 'breadcrumb-share' },
                                   command: () => this.shareFolder.emit({ id }) }] : []),
            ...(sharing.ai ? [{ label: 'Use with AI apps…',
                                icon: 'sv-icon sv-icon-sparkles', state: { testid: 'breadcrumb-ai' },
                                command: () => this.shareFolder.emit({ id, method: 'ai' as const }) }] : []),
        ];
    }

    private async copy(text: string): Promise<void> {
        if (!text) {
            return;
        }
        if (await this.clipboard.tryCopy(text, 'Path copied', text)) {
            this.copied = true;
            clearTimeout(this.copiedTimer);
            this.copiedTimer = setTimeout(() => this.copied = false, 1200);
        }
    }
}
