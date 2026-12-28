import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of, throwError } from 'rxjs';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { CreateBucketData, CreateBucketDialogComponent } from './create-bucket-dialog.component';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { Connector } from '../../connectors/connector';
import { fakeConnector } from '../../connectors/testing/fake-connector';
import { RegionOffer, regionOffer } from '../../common/new-bucket';
import { S3Connection } from '../../service/dto/S3Connection';
import { spyObj } from '../../../../../testing/spy-obj';

const offerFor = (serviceEndpoint: string, region?: string): RegionOffer => regionOffer({ connectionId: 'c', connectionName: 'C', accessKey: 'a', secretKey: 's', serviceEndpoint, region } as S3Connection);
const AWS = offerFor('', 'eu-west-1');
const AWS_ENDPOINT = offerFor('https://s3.eu-central-1.amazonaws.com');
const R2 = offerFor('https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com');
const SPACES = offerFor('https://fra1.digitaloceanspaces.com');
const MINIO = offerFor('http://127.0.0.1:9000');

describe('CreateBucketDialogComponent', () => {
    let connector: MockedObject<Connector>;
    let ref: MockedObject<DynamicDialogRef>;
    let config: DynamicDialogConfig<CreateBucketData>;

    function render(over: Partial<CreateBucketData> = {}): ComponentFixture<CreateBucketDialogComponent> {
        const data: CreateBucketData = { connectionId: 'c', connectionName: 'C', offer: MINIO, ...over };
        config = { data } as DynamicDialogConfig<CreateBucketData>;
        TestBed.configureTestingModule({
            declarations: [CreateBucketDialogComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicDialogConfig, useValue: config },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: ConnectorRegistry, useValue: { for: () => connector } },
            ],
        });
        const fixture = TestBed.createComponent(CreateBucketDialogComponent);
        fixture.detectChanges();
        return fixture;
    }

    const el = (fixture: ComponentFixture<unknown>, selector: string) => (fixture.nativeElement as HTMLElement).querySelector(selector);

    beforeEach(() => {
        connector = fakeConnector();
        connector.createRoot.mockReturnValue(of({ name: 'fresh', region: 'eu-west-1', cors: null }));
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
    });

    it('asks the region the way the provider takes one, and says what it means there', () => {
        const kinds: [
            RegionOffer,
            string | null
        ][] = [
            [AWS, 'P-SELECT'], [R2, 'P-SELECT'], [AWS_ENDPOINT, 'INPUT'], [SPACES, 'INPUT'], [MINIO, 'INPUT'],
        ];
        for (const [offer, tag] of kinds) {
            const fixture = render({ offer });
            expect(el(fixture, '[data-testid="create-bucket-region"]')?.tagName, offer.help).toBe(tag);
            expect(el(fixture, '[data-testid="create-bucket-region-help"]')?.textContent).toContain(offer.help);
            TestBed.resetTestingModule();
        }
        expect(el(render({ offer: { field: 'none', region: '', help: '' } }), '#bucket-region')).toBeNull();
    });

    it('starts on the default and shows a fixed region by its name', () => {
        expect(render({ offer: AWS }).componentInstance.region).toBe('eu-west-1');
        TestBed.resetTestingModule();
        expect(render({ offer: R2 }).componentInstance.region).toBe('');
        TestBed.resetTestingModule();
        const fixture = render({ offer: offerFor('https://s3.eu-west-2.amazonaws.com') });
        expect((el(fixture, '#bucket-region') as HTMLInputElement).value).toBe('Europe (London) · eu-west-2');
        expect((el(fixture, '#bucket-region') as HTMLInputElement).readOnly).toBe(true);
    });

    it('reads an AWS region picked, typed, or left as a label', () => {
        const dialog = render({ offer: AWS }).componentInstance;
        dialog.onRegion('ap-south-2');
        expect(dialog.regionCode).toBe('ap-south-2');
        dialog.onRegion(' EU-WEST-3 ');
        expect(dialog.regionCode, 'typed').toBe('eu-west-3');
        expect(dialog.region, 'the field keeps what was typed').toBe(' EU-WEST-3 ');
        dialog.onRegion('Europe (Frankfurt) · eu-central-1');
        expect(dialog.regionCode, 'the label').toBe('eu-central-1');
        dialog.onRegion('xx-newest-1');
        expect(dialog.regionCode, 'newer than the list').toBe('xx-newest-1');
        expect(dialog.regionMessage).toBe('');
    });

    it('calls the field what the provider calls it, to a screen reader too', () => {
        expect(render({ offer: AWS }).componentInstance.regionFieldName).toBe('Region');
        TestBed.resetTestingModule();
        const fixture = render({ offer: R2 });
        expect(fixture.componentInstance.regionFieldName).toBe('Location');
        expect(el(fixture, 'label[for="bucket-region"]')?.textContent).toContain('Location');
    });

    it('folds the name to lowercase and refuses a bad one before asking the provider', () => {
        const fixture = render();
        const dialog = fixture.componentInstance;

        dialog.onName('  My..Bucket ');
        fixture.detectChanges();

        expect(dialog.name).toBe('my..bucket');
        expect(dialog.canSubmit).toBe(false);
        expect(el(fixture, '[data-testid="create-bucket-name-error"]')?.textContent).toContain('Two dots');
    });

    it('refuses a name the connection already lists', () => {
        const dialog = render({ existing: ['alpha'] }).componentInstance;
        dialog.onName('alpha');

        expect(dialog.nameMessage).toContain('already has');
        expect(dialog.canSubmit).toBe(false);
    });

    it('sends the region the connection\'s endpoint fixes', async () => {
        const dialog = render({ offer: AWS_ENDPOINT }).componentInstance;
        dialog.onName('fresh');
        await dialog.submit();
        expect(connector.createRoot).toHaveBeenCalledWith('c', 'fresh', { region: 'eu-central-1' });
    });

    it('refuses a region that is not a region code', () => {
        const dialog = render({ offer: AWS }).componentInstance;
        dialog.onName('fresh');
        dialog.onRegion('Ireland');

        expect(dialog.regionMessage).not.toBe('');
        expect(dialog.canSubmit).toBe(false);
    });

    it('creates through the connector and closes with what it answered', async () => {
        const dialog = render({ connector: 's3', offer: AWS }).componentInstance;
        dialog.onName('fresh');

        await dialog.submit();

        expect(connector.createRoot).toHaveBeenCalledWith('c', 'fresh', { region: 'eu-west-1' });
        expect(ref.close).toHaveBeenCalledWith({ name: 'fresh', region: 'eu-west-1', cors: null });
    });

    it('sends a region only where the provider takes one, and only when there is one', async () => {
        const sent = async (offer: RegionOffer, region?: string) => {
            TestBed.resetTestingModule();
            connector.createRoot.mockClear();
            const dialog = render({ offer }).componentInstance;
            dialog.onName('fresh');
            if (region !== undefined) {
                dialog.onRegion(region);
            }
            await dialog.submit();
            return vi.mocked(connector.createRoot).mock.lastCall[2];
        };
        expect(await sent(SPACES), 'Spaces refuses one').toBeUndefined();
        expect(await sent(offerFor('https://s3.us-west-004.backblazeb2.com'))).toBeUndefined();
        expect(await sent(R2), 'Automatic').toBeUndefined();
        expect(await sent(R2, 'weur')).toEqual({ region: 'weur' });
        expect(await sent(MINIO), 'the server\'s default').toBeUndefined();
        expect(await sent(MINIO, 'Lab-Rack-7')).toEqual({ region: 'Lab-Rack-7' });
    });

    it('refuses a free-text region a server could not be sent', () => {
        const dialog = render({ offer: MINIO }).componentInstance;
        dialog.onName('fresh');
        dialog.onRegion('eu west');
        expect(dialog.canSubmit).toBe(false);
    });

    it('shows a refusal of the name under the name, and clears it on the next keystroke', async () => {
        connector.createRoot.mockReturnValue(throwError(() => Object.assign(new Error('taken'), { name: 'BucketAlreadyExists' })));
        const fixture = render();
        const dialog = fixture.componentInstance;
        dialog.onName('taken');

        await dialog.submit();
        fixture.detectChanges();

        expect(ref.close).not.toHaveBeenCalled();
        expect(el(fixture, '[data-testid="create-bucket-name-error"]')?.textContent).toContain('taken by another account');
        expect(el(fixture, '#bucket-name')?.classList).toContain('ng-invalid');
        expect(el(fixture, '[data-testid="create-bucket-error"]')).toBeNull();
        expect(dialog.canSubmit, 'the same name would be refused again').toBe(false);
        expect(dialog.busy).toBe(false);
        expect(config.closable).toBe(true);

        dialog.onName('taken2');
        expect(dialog.nameMessage).toBe('');
        expect(dialog.canSubmit).toBe(true);
    });

    it('shows a refusal of the request below the form, the name left alone', async () => {
        connector.createRoot.mockReturnValue(throwError(() => Object.assign(new Error('no'), { name: 'AccessDenied' })));
        const fixture = render();
        fixture.componentInstance.onName('fresh');

        await fixture.componentInstance.submit();
        fixture.detectChanges();

        expect(el(fixture, '[data-testid="create-bucket-error"]')?.textContent).toContain('not allowed to create buckets');
        expect(el(fixture, '[data-testid="create-bucket-name-error"]')).toBeNull();
    });

    it('says how unique a name must be, by provider', () => {
        expect(render({ offer: AWS }).componentInstance.nameHelp).toContain('all of AWS');
        TestBed.resetTestingModule();
        expect(render().componentInstance.nameHelp).not.toContain('AWS');
    });

    it('closes with nothing on Cancel', () => {
        render().componentInstance.cancel();
        expect(ref.close).toHaveBeenCalledWith();
    });

    // On web the backend refused before applying CORS, so opening it as created would hide that.
    it('says the user already owns a name the list did not show, rather than opening it', async () => {
        connector.createRoot.mockReturnValue(throwError(() => Object.assign(new Error('mine'), { name: 'BucketAlreadyOwnedByYou' })));
        const dialog = render({ offer: AWS }).componentInstance;
        dialog.onName('mine');

        await dialog.submit();

        expect(ref.close).not.toHaveBeenCalled();
        expect(dialog.nameMessage).toContain('already have');
    });

    it('cannot be closed with Escape while the create is in flight', () => {
        const dialog = render().componentInstance;
        dialog.busy = true;
        dialog.onEscape();
        expect(ref.close).not.toHaveBeenCalled();
    });

    it('lets Escape close the region list without closing the dialog', () => {
        const dialog = render({ offer: AWS }).componentInstance;
        dialog.regionListOpen = true;
        dialog.onEscape();
        expect(ref.close).not.toHaveBeenCalled();

        dialog.regionListOpen = false;
        dialog.onEscape();
        expect(ref.close).toHaveBeenCalled();
    });
});
