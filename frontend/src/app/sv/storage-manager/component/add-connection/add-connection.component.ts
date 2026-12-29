import { Component, ElementRef, ChangeDetectionStrategy } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { Observable } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { AccountAccess } from '../../../../service/auth.service';
import { ServerFeatures } from '../../../../service/server-config/server-features.service';
import { ConnectionConnectorId } from '../../connectors/connector-id';
import { CONNECTION_TYPES, addable, addableTypes, placesFor } from '../../connectors/connection-types';

/** A connection to make, or the account state that has to be dealt with before one can be. */
export type AddConnectionAnswer =
    | { type: ConnectionConnectorId; place: ConnectionTypeEnum }
    | 'sign-in'
    | 'terms'
    | 'unavailable';

export interface AddConnectionData {
    /** Where this app can save a connection at all. */
    appPlaces: ConnectionTypeEnum[];
    /** Followed while the picker is open; only the account option waits for it. */
    accountAccess$?: Observable<AccountAccess>;
    /** Already chosen (a welcome page provider tile is S3): the picker asks only where. */
    type?: ConnectionConnectorId;
}

interface Tile {
    id: ConnectionConnectorId;
    label: string;
    blurb: string;
    available: boolean;
    signIn: boolean;
}

@Component({
    selector: 'app-add-connection',
    templateUrl: './add-connection.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false
})
export class AddConnectionComponent {

    readonly kinds = ConnectionTypeEnum;
    readonly tiles: Tile[];
    /** The tiles to pick from: the kinds this build and server offer now. */
    readonly ready: Tile[];
    /** The kinds still to come, named on one muted line; '' when there are none. */
    readonly comingLine: string;
    picked: ConnectionConnectorId | null = null;
    accountAccess: AccountAccess = 'signed-out';
    private readonly appPlaces: ConnectionTypeEnum[];

    constructor(private ref: DynamicDialogRef, config: DynamicDialogConfig, server: ServerFeatures,
                private host: ElementRef<HTMLElement>) {
        const data: AddConnectionData = config.data;
        this.appPlaces = data.appPlaces;
        data.accountAccess$?.pipe(takeUntilDestroyed())
            .subscribe(access => this.accountAccess = access);
        this.tiles = addableTypes(server).map(id => {
            const type = CONNECTION_TYPES[id];
            return {
                id, label: type.label, blurb: type.blurb,
                available: addable(id, server, this.appPlaces),
                signIn: type.setup === 'sign-in',
            };
        });
        this.picked = this.tiles.find(tile => tile.id === data.type && tile.available)?.id ?? null;
        this.ready = this.tiles.filter(tile => tile.available);
        const coming = this.tiles.filter(tile => !tile.available).map(tile => tile.label);
        this.comingLine = coming.length ? `More coming: ${coming.join(', ')}` : '';
    }

    get places(): ConnectionTypeEnum[] {
        return this.picked ? placesFor(this.picked, this.appPlaces) : [];
    }

    /** The tag beside the account option, or null when the account can take a connection now. */
    get unreadyTag(): string | null {
        switch (this.accountAccess) {
            case 'ready': return null;
            case 'waiting': return 'Checking your account';
            case 'terms': return 'Review the terms';
            case 'unavailable': return 'Reconnect';
            default: return 'Sign in first';
        }
    }

    pick(tile: Tile): void {
        if (!tile.available) {
            return;
        }
        if (this.appPlaces.length < 2) {
            this.ref.close({ type: tile.id, place: placesFor(tile.id, this.appPlaces)[0] });
            return;
        }
        this.picked = tile.id;
        this.focusFirst('[data-testid^="choose-"][data-testid$="-connection"]');
    }

    choose(place: ConnectionTypeEnum): void {
        if (place === ConnectionTypeEnum.cloud && this.accountAccess !== 'ready') {
            if (this.accountAccess !== 'waiting') {
                this.ref.close(this.accountAccess === 'terms' || this.accountAccess === 'unavailable'
                    ? this.accountAccess : 'sign-in');
            }
            return;
        }
        this.ref.close({ type: this.picked, place });
    }

    back(): void {
        this.picked = null;
        this.focusFirst('[data-testid^="add-type-"]');
    }

    cancel(): void {
        this.ref.close();
    }

    /** The button that had focus is gone once the step changes. */
    private focusFirst(selector: string): void {
        setTimeout(() => this.host.nativeElement
            .querySelector<HTMLButtonElement>(`${selector}:not([disabled])`)?.focus());
    }
}
