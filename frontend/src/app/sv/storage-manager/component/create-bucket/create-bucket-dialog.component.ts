import { AfterViewInit, Component, ElementRef, HostListener, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { ConnectorId } from '../../connectors/connector-id';
import { bucketCreationMessage, isNameRefusal } from '../../common/bucket-creation-error';
import { bucketNameProblem, RegionOffer, regionLabel, regionProblem, sendsRegion } from '../../common/new-bucket';

export interface CreateBucketData {
    connectionId: string;
    connector?: ConnectorId;
    connectionName: string;
    /** The connection's buckets as listed. AWS answers a create of one of them in us-east-1 with
     *  a 200, as MiniStack does everywhere, so only this list can say the name is in use. */
    existing?: string[];
    /** How the region field asks, from `regionOffer`. */
    offer: RegionOffer;
}

export interface RegionOption {
    value: string;
    label: string;
}

@Component({
    selector: 'app-create-bucket-dialog',
    templateUrl: './create-bucket-dialog.component.html',
    changeDetection: ChangeDetectionStrategy.Eager,
    standalone: false,
})
export class CreateBucketDialogComponent implements AfterViewInit {

    @ViewChild('nameInput') private nameInput?: ElementRef<HTMLInputElement>;

    readonly data: CreateBucketData;
    readonly offer: RegionOffer;
    /** The choices as the dropdown shows them, "Europe (Ireland) · eu-west-1". */
    readonly regionOptions: RegionOption[];
    name = '';
    region: string;
    busy = false;
    /** A refusal of the request as a whole: credentials, quota, region, network. */
    serverError = '';
    /** A refusal of the name itself, shown where the name is. */
    nameServerError = '';

    constructor(private config: DynamicDialogConfig<CreateBucketData>,
                private ref: DynamicDialogRef,
                private registry: ConnectorRegistry) {
        this.data = this.config.data;
        this.offer = this.data.offer;
        this.region = this.offer.region;
        this.regionOptions = (this.offer.choices ?? []).map(choice => ({
            value: choice.id, label: regionLabel(choice.id, this.offer.choices),
        }));
    }

    get nameMessage(): string {
        if (this.nameServerError) {
            return this.nameServerError;
        }
        if (this.data.existing?.includes(this.name)) {
            return 'This connection already has a bucket with this name.';
        }
        return bucketNameProblem(this.name);
    }

    /** Only what the user can type is checked; a fixed region came from the endpoint. */
    get regionMessage(): string {
        return this.offer.field === 'choose' || this.offer.field === 'free'
            ? regionProblem(this.regionCode, !!this.offer.aws) : '';
    }

    /**
     * The code the field holds. `region` stays as the user typed it, since writing a
     * normalised value back would move the caret mid-word; a pick arrives as its code, and a
     * label left in the box, partly edited or not, still names one.
     */
    get regionCode(): string {
        const region = this.region.trim();
        const code = this.regionOptions.find(option => option.label === region)?.value
            ?? (region.includes('·') ? region.slice(region.lastIndexOf('·') + 1).trim() : region);
        // AWS codes are lowercase; another server's are its own business.
        return this.offer.aws ? code.toLowerCase() : code;
    }

    /** What the field is called: an R2 hint is a location, not a region. */
    get regionFieldName(): string {
        return this.offer.field === 'choose' && !this.offer.aws ? 'Location' : 'Region';
    }

    /** The label the dropdown would show for the value, for the one shown read-only. */
    get regionText(): string {
        return regionLabel(this.region, this.offer.choices);
    }

    /** AWS names one namespace for every account. */
    get nameHelp(): string {
        return '3–63 characters: lowercase letters, digits, dots and dashes.'
            + (this.offer.aws ? ' Unique across all of AWS.' : '');
    }

    get canSubmit(): boolean {
        return !this.busy && !!this.name && !this.nameMessage && !this.regionMessage
            && (!this.offer.aws || !!this.regionCode);
    }

    ngAfterViewInit(): void {
        this.nameInput?.nativeElement.focus();
    }


    onName(value: string): void {
        // Bucket names are lowercase everywhere; folding here spares a refusal for "MyBucket".
        this.name = value.trim().toLowerCase();
        this.serverError = '';
        this.nameServerError = '';
    }

    /** Escape closes the region list first, and the dialog only on the next one. */
    regionListOpen = false;

    @HostListener('document:keydown.escape')
    onEscape(): void {
        if (!this.regionListOpen) {
            this.cancel();
        }
    }

    cancel(): void {
        if (!this.busy) {
            this.ref.close();
        }
    }

    onRegion(value: string | null): void {
        this.region = value ?? '';
        this.serverError = '';
    }

    onEnter(event: Event): void {
        if (!(event as KeyboardEvent).isComposing) {
            void this.submit();
        }
    }

    async submit(): Promise<void> {
        if (!this.canSubmit) {
            return;
        }
        const connector = this.registry.for({ connectionId: this.data.connectionId, rootId: '', connector: this.data.connector });
        if (!connector.createRoot) {
            this.serverError = 'This storage cannot create buckets.';
            return;
        }
        this.setBusy(true);
        try {
            const created = await firstValueFrom(connector.createRoot(
                this.data.connectionId, this.name, sendsRegion(this.offer) && this.regionCode ? { region: this.regionCode } : undefined));
            this.ref.close(created);
        } catch (error) {
            if (isNameRefusal(error)) {
                this.nameServerError = bucketCreationMessage(error);
            } else {
                this.serverError = bucketCreationMessage(error);
            }
        } finally {
            this.setBusy(false);
        }
        if (this.nameServerError) {
            this.nameInput?.nativeElement.focus();
        }
    }

    private setBusy(busy: boolean): void {
        this.busy = busy;
        this.config.closable = !busy;
    }
}
