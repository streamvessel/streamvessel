import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RadioButtonModule } from 'primeng/radiobutton';
import { InputTextModule } from 'primeng/inputtext';
import { ButtonModule } from 'primeng/button';
import { MessageModule } from 'primeng/message';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DynamicDialogConfig, DynamicDialogRef } from 'primeng/dynamicdialog';
import { NEVER, of, Subject, throwError } from 'rxjs';
import { RecordingsConnectComponent, RecordingsConnectData } from './recordings-connect.component';
import { ZoomApiService } from '../../connectors/zoom/zoom-api.service';
import { RecordingAvailability } from '../../connectors/recordings/recordings-api';
import { ZoomAuthService } from '../../connectors/zoom/zoom-auth.service';
import { RecordingsAuthorizationDeclined } from '../../connectors/recordings/recordings-auth';
import { ZoomConnection } from '../../service/dto/connection';
import { WebexApiService } from '../../connectors/webex/webex-api.service';
import { WebexAuthService } from '../../connectors/webex/webex-auth.service';
import { COMPANY_RECORDINGS, CompanyRecordings } from '../../../../extension-points/company-recordings';
import { fromOutsideZone } from '../../../../service/runtime/testing/outside-zone';
import { spyObj } from '../../../../../testing/spy-obj';

const SAVED = { connectionId: 'z1', connectionName: 'Zoom', connector: 'zoom', account: 'a@acme.io',
    grantKind: 'personal', grantStatus: 'active' } as ZoomConnection;

describe('RecordingsConnectComponent', () => {
    let fixture: ComponentFixture<RecordingsConnectComponent>;
    let component: RecordingsConnectComponent;
    let api: MockedObject<ZoomApiService>;
    let auth: MockedObject<ZoomAuthService>;
    let ref: MockedObject<DynamicDialogRef>;

    function render(available: RecordingAvailability, data: RecordingsConnectData = {},
            companyRecordings: Partial<CompanyRecordings> | null = { detail: { zoom: 'Everyone in Zoom.', webex: 'Everyone in Webex.' } }) {
        api = spyObj<ZoomApiService>('ZoomApiService', ['availability']);
        api.availability.mockReturnValue(of(available));
        auth = spyObj<ZoomAuthService>('ZoomAuthService', ['connect', 'prepare', 'signIn']);
        // Unless a test says otherwise the prefetch never answers, so the click does both steps.
        auth.prepare.mockReturnValue(NEVER);
        ref = spyObj<DynamicDialogRef<any>>('DynamicDialogRef', ['close']);
        TestBed.configureTestingModule({
            imports: [FormsModule, NoopAnimationsModule, RadioButtonModule, InputTextModule, ButtonModule, MessageModule],
            declarations: [RecordingsConnectComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: ZoomApiService, useValue: api },
                { provide: ZoomAuthService, useValue: auth },
                { provide: DynamicDialogRef, useValue: ref },
                { provide: DynamicDialogConfig, useValue: { data } },
                { provide: COMPANY_RECORDINGS, useValue: companyRecordings },
            ],
        });
        fixture = TestBed.createComponent(RecordingsConnectComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();
    }

    const el = (testId: string): HTMLElement | null => fixture.nativeElement.querySelector(`[data-testid="${testId}"]`);

    it('explains that the server has no Zoom app when it offers neither kind', () => {
        render({ personal: false, company: false });

        expect(el('recordings-connect-unconfigured')).not.toBeNull();
        expect(el('recordings-connect-submit')).toBeNull();
    });

    it('offers only the kinds the server has', () => {
        render({ personal: false, company: true });

        expect(component.kinds().map(k => k.kind)).toEqual(['company']);
        expect(component.kind).toBe('company');
        expect(el('recordings-connect-one-kind')).not.toBeNull();
    });

    it('offers no company kind in a build without the code for it', () => {
        render({ personal: true, company: true }, {}, null);

        expect(component.kinds().map(k => k.kind)).toEqual(['personal']);
    });

    it('does not sign a company connection in again as a personal one', () => {
        render({ personal: true, company: false }, { connectionId: 'z1', connectionName: 'Zoom', grantKind: 'company' });

        expect(el('recordings-connect-company-off')).not.toBeNull();
        expect(el('recordings-connect-reauth')).toBeNull();
        expect(el('recordings-connect-submit')).toBeNull();
        expect(auth.prepare).not.toHaveBeenCalled();
    });

    it('opens the sign-in from an authorization fetched before the click', () => {
        const prepared = { authorizeUrl: 'https://zoom.us/oauth/authorize?state=s', state: 's',
            kind: 'personal' as const, connectionId: undefined, preparedAt: Date.now() };
        render({ personal: true, company: false });
        auth.prepare.mockReturnValue(of(prepared));
        component.prepare();
        auth.signIn.mockReturnValue(of(SAVED));

        component.connect();

        expect(auth.signIn).toHaveBeenCalledTimes(1);

        expect(auth.signIn).toHaveBeenCalledWith(prepared, 'Zoom');
        expect(auth.connect).not.toHaveBeenCalled();
    });

    it('fetches a fresh authorization when the kind changes', () => {
        render({ personal: true, company: true });
        auth.prepare.mockClear();

        component.kind = 'company';
        component.prepare();

        expect(auth.prepare).toHaveBeenCalledTimes(1);

        expect(auth.prepare).toHaveBeenCalledWith('company', undefined);
    });

    it('connects, then offers to set up the archive', () => {
        render({ personal: true, company: true });
        auth.connect.mockReturnValue(of(SAVED));
        component.connectionName = 'My Zoom';

        component.connect();
        fixture.detectChanges();

        expect(auth.connect).toHaveBeenCalledTimes(1);

        expect(auth.connect).toHaveBeenCalledWith('personal', 'My Zoom', undefined);
        expect(el('recordings-connect-archive')).not.toBeNull();
        expect(el('recordings-connect-done').textContent).toContain('Connected as a@acme.io.');
        component.finish(true);
        expect(ref.close).toHaveBeenCalledTimes(1);
        expect(ref.close).toHaveBeenCalledWith({ connection: SAVED, archive: true });
    });

    it('signs an existing connection in again and closes', () => {
        render({ personal: true, company: true }, { connectionId: 'z1', connectionName: 'Zoom', grantKind: 'company' });
        auth.connect.mockReturnValue(of(SAVED));

        expect(component.kind).toBe('company');
        component.connect();

        expect(auth.connect).toHaveBeenCalledTimes(1);

        expect(auth.connect).toHaveBeenCalledWith('company', undefined, 'z1');
        expect(ref.close).toHaveBeenCalledTimes(1);
        expect(ref.close).toHaveBeenCalledWith({ connection: SAVED, archive: false });
    });

    // A sign-in answered outside Angular's zone saved the connection and left the dialog spinning.
    it('shows the connection even when the sign-in answers outside Angular\'s zone', async () => {
        render({ personal: true, company: false });
        const answer = new Subject<ZoomConnection>();
        auth.connect.mockReturnValue(answer);
        fixture.autoDetectChanges();
        component.connect();
        await fixture.whenStable();

        fromOutsideZone(() => answer.next(SAVED));
        await fixture.whenStable();

        expect(el('recordings-connect-done')).not.toBeNull();
    });

    it('says Zoom declined, and stays open to try again', () => {
        render({ personal: true, company: false });
        auth.connect.mockReturnValue(throwError(() => new RecordingsAuthorizationDeclined('access_denied')));

        component.connect();
        fixture.detectChanges();

        expect(el('recordings-connect-error').textContent).toContain('did not authorize');
        expect(ref.close).not.toHaveBeenCalled();
    });

    it('offers a retry when the server cannot be asked', () => {
        render({ personal: true, company: false });
        api.availability.mockReturnValue(throwError(() => new Error('offline')));

        component.loadAvailability();
        fixture.detectChanges();

        expect(el('recordings-connect-unreachable')).not.toBeNull();
    });

    it('connects Webex through Webex\'s services when the data names it', () => {
        const webexApi = spyObj<WebexApiService>('WebexApiService', ['availability']);
        webexApi.availability.mockReturnValue(of({ personal: true, company: true }));
        const webexAuth = spyObj<WebexAuthService>('WebexAuthService', ['connect', 'prepare', 'signIn']);
        webexAuth.prepare.mockReturnValue(NEVER);
        TestBed.configureTestingModule({
            imports: [FormsModule, NoopAnimationsModule, RadioButtonModule, InputTextModule, ButtonModule],
            declarations: [RecordingsConnectComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: WebexApiService, useValue: webexApi },
                { provide: WebexAuthService, useValue: webexAuth },
                { provide: DynamicDialogRef, useValue: spyObj<DynamicDialogRef>('DynamicDialogRef', ['close']) },
                { provide: DynamicDialogConfig, useValue: { data: { connector: 'webex' } } },
            ],
        });
        fixture = TestBed.createComponent(RecordingsConnectComponent);
        component = fixture.componentInstance;
        fixture.detectChanges();

        expect(webexApi.availability).toHaveBeenCalled();
        expect(webexAuth.prepare).toHaveBeenCalledWith('personal', undefined);
        expect(component.connectionName).toBe('Webex');
        expect(fixture.nativeElement.textContent).toContain('Webex recycle bin');
    });

    it('leaves the introduction out when signing an existing connection in again', () => {
        render({ personal: true, company: true }, { connectionId: 'z1', connectionName: 'Team Zoom', grantKind: 'personal' });

        expect(el('recordings-connect-reauth').textContent).toContain('Team Zoom');
        expect(el('recordings-connect-blurb')).toBeNull();
    });

    it('names the connection it signs in again, or calls it this connection', () => {
        render({ personal: true, company: false }, { connectionId: 'z1' });

        expect(el('recordings-connect-reauth').textContent).toContain('Signing this connection in to Zoom again');
    });
});
