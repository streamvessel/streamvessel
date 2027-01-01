import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { ServerConfigStateService } from '../../../../service/server-config/server-config-state.service';
import { ServerConfigState } from '../../../../service/server-config/server-config';
import { configServing } from '../../../../service/server-config/server-features.testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ButtonModule } from 'primeng/button';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { AddConnectionComponent, AddConnectionData } from './add-connection.component';
import { ConnectionTypeEnum } from '../../service/dto/S3Connection';
import { FeaturesService } from '../../../../service/features.service';
import { AccountAccess } from '../../../../service/auth.service';
import { BehaviorSubject, of } from 'rxjs';
import { spyObj } from '../../../../../testing/spy-obj';

const DEVICE = ConnectionTypeEnum.local;
const ACCOUNT = ConnectionTypeEnum.cloud;
const BOTH_READY: AddConnectionData = { appPlaces: [DEVICE, ACCOUNT], accountAccess$: of<AccountAccess>('ready') };

describe('AddConnectionComponent', () => {

    let fixture: ComponentFixture<AddConnectionComponent>;
    let ref: MockedObject<DynamicDialogRef>;

    /** Flags not named are coming soon, as the builds ship the connector flags; `off` leaves one out. */
    function render(data: AddConnectionData, flagsOn: string[] = ['WEBDAV'], off: string[] = [], server: ServerConfigState = { kind: 'not-read' }) {
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
            imports: [ButtonModule],
            declarations: [AddConnectionComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: { data } },
                { provide: FeaturesService, useValue: {
                        isEnabled: (f: string) => flagsOn.includes(f),
                        state: (f: string) => flagsOn.includes(f) ? 'on' : off.includes(f) ? 'off' : 'coming-soon',
                    } },
            ],
        });
        TestBed.inject(ServerConfigStateService).set(server);
        fixture = TestBed.createComponent(AddConnectionComponent);
        fixture.detectChanges();
    }

    const el = (testId: string): HTMLButtonElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

    function click(testId: string): void {
        const button = el(testId);
        expect(button, testId).not.toBeNull();
        button!.click();
        fixture.detectChanges();
    }

    describe('the types', () => {

        it('shows every type that can be added', () => {
            render(BOTH_READY);

            expect(el('add-type-s3')).not.toBeNull();
            expect(el('add-type-webdav')).not.toBeNull();
            // Coming soon: named, not offered as a tile.
            expect(el('add-type-github')).toBeNull();
            expect(el('add-types-coming')!.textContent).toContain('GitHub');
            expect(el('add-types-coming')!.textContent).toContain('Zoom');
            expect(el('add-type-drive')).toBeNull();
            expect(el('add-types-coming')!.textContent).not.toContain('Drive');
        });

        // Zoom lives on the account alone: the backend holds its tokens.
        it('saves Zoom to the account straight away on an app that saves only there', () => {
            render({ appPlaces: [ACCOUNT] }, ['ZOOM']);

            click('add-type-zoom');

            expect(ref.close).toHaveBeenCalledWith({ type: 'zoom', place: ACCOUNT });
        });

        it('offers only the account for Zoom where the app saves in both places', () => {
            render(BOTH_READY, ['ZOOM']);

            click('add-type-zoom');

            expect(el('choose-device-connection')).toBeNull();
            expect(el('choose-account-connection')).not.toBeNull();
        });

        it('names the types whose flag is off on one muted line, not as tiles', () => {
            render(BOTH_READY, []);

            expect(el('add-type-webdav')).toBeNull();
            expect(el('add-types-coming')!.textContent!.trim()).toContain('More coming: ');
            expect(el('add-types-coming')!.textContent).toContain('WebDAV');
            expect(el('add-types-coming')!.textContent).not.toContain('S3');
            expect(el('add-type-s3')!.disabled).toBe(false);
        });

        it('has no coming line where every type is offered', () => {
            render(BOTH_READY, ['WEBDAV'], ['AZURE_BLOB', 'GITHUB'],
                configServing({ zoom: { personal: false, company: false }, webex: { personal: false, company: false } }));

            expect(el('add-type-webdav')).not.toBeNull();
            expect(el('add-types-coming')).toBeNull();
        });

        it('leaves out a type whose flag is off', () => {
            render(BOTH_READY, [], ['GITHUB']);

            expect(el('add-type-github')).toBeNull();
            expect(el('add-types-coming')!.textContent).not.toContain('GitHub');
            expect(el('add-types-coming')!.textContent).toContain('WebDAV');
        });

        it('leaves out a type the server switched off, and keeps one it serves', () => {
            render(BOTH_READY, ['ZOOM', 'WEBEX'], [], configServing({ zoom: { personal: false, company: false }, webex: { personal: true, company: true } }));

            expect(el('add-type-zoom')).toBeNull();
            expect(el('add-type-webex')!.disabled).toBe(false);
        });

        it('does nothing when an unavailable type is picked anyway', () => {
            render(BOTH_READY, []);

            fixture.componentInstance.pick(fixture.componentInstance.tiles.find(t => t.id === 'webdav')!);

            expect(ref.close).not.toHaveBeenCalled();
            expect(fixture.componentInstance.picked).toBeNull();
        });

        it('answers with nothing when it is dismissed', () => {
            render(BOTH_READY);

            click('choose-connection-cancel');

            expect(ref.close).toHaveBeenCalledWith();
        });
    });

    describe('where to save, on an app that can save in both places', () => {

        it('asks for S3', () => {
            render(BOTH_READY);

            click('add-type-s3');

            expect(el('choose-device-connection')).not.toBeNull();
            expect(el('choose-account-connection')).not.toBeNull();
            expect(el('choose-account-unready')).toBeNull();
            expect(ref.close).not.toHaveBeenCalled();
        });

        // A provider tile on the welcome page has said S3 already.
        it('starts on where to save when the type is already chosen', () => {
            render({ ...BOTH_READY, type: 's3' });

            expect(el('add-type-s3')).toBeNull();
            click('choose-device-connection');

            expect(ref.close).toHaveBeenCalledWith({ type: 's3', place: DEVICE });
        });

        it('asks the type as usual when the one chosen cannot be added', () => {
            render({ ...BOTH_READY, type: 'webdav' }, []);

            expect(el('add-type-s3')).not.toBeNull();
        });

        it('answers with the device when that is what was picked', () => {
            render(BOTH_READY);

            click('add-type-s3');
            click('choose-device-connection');

            expect(ref.close).toHaveBeenCalledWith({ type: 's3', place: DEVICE });
        });

        it('answers with the account when that is what was picked', () => {
            render(BOTH_READY);

            click('add-type-s3');
            click('choose-account-connection');

            expect(ref.close).toHaveBeenCalledWith({ type: 's3', place: ACCOUNT });
        });

        it('offers WebDAV the device only', () => {
            render(BOTH_READY);

            click('add-type-webdav');

            expect(el('choose-device-connection')).not.toBeNull();
            expect(el('choose-account-connection')).toBeNull();
            click('choose-device-connection');
            expect(ref.close).toHaveBeenCalledWith({ type: 'webdav', place: DEVICE });
        });

        it('moves focus onto the next step, and back again', fakeAsync(() => {
            render(BOTH_READY);
            document.body.appendChild(fixture.nativeElement);

            click('add-type-s3');
            tick();
            expect(document.activeElement).toBe(el('choose-device-connection'));

            click('add-connection-back');
            tick();
            expect(document.activeElement).toBe(el('add-type-s3'));
            fixture.nativeElement.remove();
        }));

        it('goes back to the types', () => {
            render(BOTH_READY);

            click('add-type-s3');
            click('add-connection-back');

            expect(el('add-type-s3')).not.toBeNull();
            expect(el('choose-device-connection')).toBeNull();
        });
    });

    describe('when the account cannot be used yet', () => {

        function accountOption(access: 'signed-out' | 'terms' | 'unavailable') {
            render({ appPlaces: [DEVICE, ACCOUNT], accountAccess$: of<AccountAccess>(access) });
            click('add-type-s3');
            return el('choose-account-unready')?.textContent?.trim();
        }

        it('asks a signed-out visitor to sign in', () => {
            expect(accountOption('signed-out')).toBe('Sign in first');
            click('choose-account-connection');
            expect(ref.close).toHaveBeenCalledWith('sign-in');
        });

        it('sends someone who has not accepted the terms to do that', () => {
            expect(accountOption('terms')).toBe('Review the terms');
            click('choose-account-connection');
            expect(ref.close).toHaveBeenCalledWith('terms');
        });

        it('offers to reach an account it could not read, rather than a login page', () => {
            expect(accountOption('unavailable')).toBe('Reconnect');
            click('choose-account-connection');
            expect(ref.close).toHaveBeenCalledWith('unavailable');
        });

        it('still saves on this device without any of that', () => {
            accountOption('signed-out');
            click('choose-device-connection');
            expect(ref.close).toHaveBeenCalledWith({ type: 's3', place: DEVICE });
        });
    });

    describe('while the account is still being read', () => {

        it('holds the account option until the answer arrives, and leaves the device free', () => {
            const access$ = new BehaviorSubject<AccountAccess>('waiting');
            render({ appPlaces: [DEVICE, ACCOUNT], accountAccess$: access$ });
            click('add-type-s3');

            expect(el('choose-account-connection')!.disabled).toBe(true);
            expect(el('choose-account-unready')!.textContent!.trim()).toBe('Checking your account');
            expect(el('choose-device-connection')!.disabled).toBe(false);

            access$.next('ready');
            fixture.detectChanges();

            expect(el('choose-account-connection')!.disabled).toBe(false);
            expect(el('choose-account-unready')).toBeNull();
        });

        it('does not answer for the account before it is known', () => {
            render({ appPlaces: [DEVICE, ACCOUNT], accountAccess$: new BehaviorSubject<AccountAccess>('waiting') });
            click('add-type-s3');

            fixture.componentInstance.choose(ACCOUNT);

            expect(ref.close).not.toHaveBeenCalled();
        });
    });

    describe('on an app that saves in one place', () => {

        it('answers as soon as a type is picked', () => {
            render({ appPlaces: [ACCOUNT] });

            click('add-type-s3');

            expect(ref.close).toHaveBeenCalledWith({ type: 's3', place: ACCOUNT });
        });

        // The web app has no device store, and WebDAV has no account side yet.
        it('names a type that cannot be saved there yet on the coming line', () => {
            render({ appPlaces: [ACCOUNT] });

            expect(el('add-type-webdav')).toBeNull();
            expect(el('add-types-coming')!.textContent).toContain('WebDAV');
        });

        it('offers WebDAV on an app that saves only on the device', () => {
            render({ appPlaces: [DEVICE] });

            click('add-type-webdav');

            expect(ref.close).toHaveBeenCalledWith({ type: 'webdav', place: DEVICE });
        });
    });
});
