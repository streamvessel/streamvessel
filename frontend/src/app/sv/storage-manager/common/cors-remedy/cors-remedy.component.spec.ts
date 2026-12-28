import type { MockedObject } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { ButtonModule } from 'primeng/button';
import { DialogModule } from 'primeng/dialog';
import { MessageService } from 'primeng/api';
import { of, Subject } from 'rxjs';
import { CorsRemedyComponent } from './cors-remedy.component';
import { BrowserReadBlocked } from './browser-read-blocked';
import { AllowReadOutcome, BrowserReadDiagnosis, ReadDiagnosis } from './read-diagnosis';
import { ConnectorRegistry } from '../../connectors/connector-registry.service';
import { fakeRegistry } from '../../connectors/testing/fake-registry';
import { Connector } from '../../connectors/connector';
import { AnalyticsService } from '../../../../service/analytics.service';
import { spyObj } from '../../../../../testing/spy-obj';

describe('CorsRemedyComponent', () => {
    let fixture: ComponentFixture<CorsRemedyComponent>;
    let connector: Partial<Connector>;
    let allow$: Subject<AllowReadOutcome>;
    let analytics: MockedObject<AnalyticsService>;
    let messages: MockedObject<MessageService>;

    const failure = new BrowserReadBlocked({ connectionId: 'c', rootId: 'media-archive' }, 'reports/a.pdf', 'https://link');
    const button = (id: string) => fixture.nativeElement.querySelector(`[data-testid="${id}"]`) as HTMLButtonElement | null;
    const text = (id: string) => button(id)?.textContent?.trim() ?? null;

    function setUp(found: Partial<BrowserReadDiagnosis> & {
        diagnosis: ReadDiagnosis;
    } | null, inputs: Partial<CorsRemedyComponent> = {}): void {
        allow$ = new Subject<AllowReadOutcome>();
        connector = found ? {
            diagnoseBrowserRead: vi.fn().mockReturnValue(of({
                bucket: 'media-archive', fix: 'apply', connectionName: 'Prod archive', ...found,
            })),
            allowBrowserRead: vi.fn().mockReturnValue(allow$),
        } : {};
        analytics = spyObj<AnalyticsService>('AnalyticsService', ['trackCorsFixOffered', 'trackCorsFixApplied', 'trackCorsFixResult']);
        messages = spyObj<MessageService>('MessageService', ['add']);
        TestBed.configureTestingModule({
            declarations: [CorsRemedyComponent],
            imports: [ButtonModule, DialogModule, NoopAnimationsModule],
            providers: [
                { provide: ConnectorRegistry, useValue: fakeRegistry(connector as Connector) },
                { provide: AnalyticsService, useValue: analytics },
                { provide: MessageService, useValue: messages },
            ],
        });
        fixture = TestBed.createComponent(CorsRemedyComponent);
        fixture.componentRef.setInput('failure', failure);
        fixture.componentRef.setInput('place', 'viewer');
        for (const [name, value] of Object.entries(inputs)) {
            fixture.componentRef.setInput(name, value);
        }
        fixture.detectChanges();
    }

    afterEach(() => fixture?.destroy());

    it('states CORS and offers the owner the fix when both checks agree', () => {
        setUp({ diagnosis: { kind: 'cors', sure: true } });

        expect(text('cors-remedy-title')).toBe('Your browser blocked reading this file');
        expect(text('cors-remedy-body')).toBe(`Bucket media-archive has no CORS rule that lets ${location.host} read from it. `
            + 'StreamVessel can add its rule to this bucket; the bucket\'s other rules stay as they are.');
        expect(button('cors-remedy-allow')?.textContent).toContain('Allow and try again');
        expect(button('cors-remedy-download')).not.toBeNull();
        expect(analytics.trackCorsFixOffered).toHaveBeenCalledWith('viewer', 'cors_sure', 'apply');
    });

    it('hedges on one signal', () => {
        setUp({ diagnosis: { kind: 'cors', sure: false } });

        expect(text('cors-remedy-title')).toBe('The browser couldn\'t read this file');
        expect(text('cors-remedy-body')).toContain('This is most likely the CORS rules on bucket media-archive.');
        expect(button('cors-remedy-allow')).not.toBeNull();
    });

    it('offers no CORS fix when the storage could not be reached', () => {
        setUp({ diagnosis: { kind: 'unreachable' } });

        expect(text('cors-remedy-title')).toBe('Couldn\'t reach the storage');
        expect(text('cors-remedy-body')).toContain('Check your internet connection, VPN or ad blocker');
        expect(button('cors-remedy-allow')).toBeNull();
        expect(button('cors-remedy-retry')).not.toBeNull();
        expect(analytics.trackCorsFixOffered).toHaveBeenCalledWith('viewer', 'unreachable', 'none');
    });

    it('tells a shared recipient to ask the owner, with no button to press', () => {
        setUp({ diagnosis: { kind: 'cors', sure: true }, fix: 'ask-owner' });

        expect(text('cors-remedy-body')).toContain('Only the owner of this connection can add one: ask them to press '
            + 'Apply CORS on the connection, then try again.');
        expect(button('cors-remedy-allow')).toBeNull();
        expect(button('cors-remedy-retry')).not.toBeNull();
    });

    it('applies, toasts and hands the read back once it works', () => {
        setUp({ diagnosis: { kind: 'cors', sure: true } });
        const fixed = vi.fn();
        fixture.componentInstance.fixed.subscribe(fixed);

        button('cors-remedy-allow')!.click();
        fixture.detectChanges();
        expect(button('cors-remedy-allow')?.textContent).toContain('Allowing CORS on media-archive');
        expect(analytics.trackCorsFixApplied).toHaveBeenCalledWith('viewer');

        allow$.next({ result: 'worked' });
        expect(fixed).toHaveBeenCalled();
        expect(messages.add).toHaveBeenCalledWith(expect.objectContaining({
            severity: 'success', summary: 'CORS rule added to media-archive',
        }));
        expect(analytics.trackCorsFixResult).toHaveBeenCalledWith('viewer', 'worked');
    });

    it('says CORS wasn\'t the cause when reads still fail after the rule went in', () => {
        setUp({ diagnosis: { kind: 'cors', sure: false } });
        button('cors-remedy-allow')!.click();
        allow$.next({ result: 'still-failing' });
        fixture.detectChanges();

        expect(text('cors-remedy-title')).toBe('This file can\'t be read in the browser');
        expect(text('cors-remedy-chip')).toBe('CORS on media-archive allows this app');
        expect(text('cors-remedy-body')).toContain('So CORS wasn\'t the cause.');
        expect(button('cors-remedy-allow')).toBeNull();
        expect(button('cors-remedy-download')).not.toBeNull();
        expect(analytics.trackCorsFixResult).toHaveBeenCalledWith('viewer', 'still_failing');
    });

    it('shows the provider\'s reason when the change is refused', () => {
        setUp({ diagnosis: { kind: 'cors', sure: true } });
        button('cors-remedy-allow')!.click();
        allow$.next({ result: 'refused', reason: 'AccessDenied: User is not authorized to perform s3:PutBucketCORS' });
        fixture.detectChanges();

        expect(text('cors-remedy-title')).toBe('Couldn\'t change the bucket\'s CORS rules');
        expect(text('cors-remedy-said')).toContain('AccessDenied: User is not authorized to perform s3:PutBucketCORS');
        expect(analytics.trackCorsFixResult).toHaveBeenCalledWith('viewer', 'refused');
    });

    it('asks before turning automatic CORS back on', async () => {
        setUp({ diagnosis: { kind: 'cors', sure: true }, fix: 'confirm' });

        button('cors-remedy-allow')!.click();
        fixture.detectChanges();
        expect(connector.allowBrowserRead).not.toHaveBeenCalled();
        const dialog = document.querySelector('.p-dialog');
        expect(dialog?.textContent).toContain('Turn CORS back on?');
        expect(dialog?.textContent).toContain('Prod archive');

        (document.querySelector('[data-testid="cors-remedy-confirm-allow"]') as HTMLButtonElement).click();
        fixture.detectChanges();
        await fixture.whenStable();
        expect(connector.allowBrowserRead).toHaveBeenCalledWith(failure);
        // The modal is gone, and so is the body class it set, which would block other specs' focus.
        // PrimeNG 21 lifts it once the dialog's leave animation has ended, which whenStable()
        // does not wait for.
        for (let waited = 0; waited < 2000 && document.body.classList.contains('p-overflow-hidden'); waited += 50) {
            await new Promise(resolve => setTimeout(resolve, 50));
        }
        expect(document.body.classList).not.toContain('p-overflow-hidden');
    });

    it('rules CORS out up front on a known fact', () => {
        setUp({ diagnosis: { kind: 'not-cors', reason: 'http' } });

        expect(text('cors-remedy-title')).toBe('This file can\'t be read in the browser');
        expect(text('cors-remedy-body')).toContain('http://');
        expect(button('cors-remedy-allow')).toBeNull();
        // No Download in some places, so Try again is always there.
        expect(button('cors-remedy-retry')).not.toBeNull();
    });

    // Each place's words, and its fix's label.
    for (const [subject, sure, title, allow] of [
        ['logs', true, 'Your browser blocked reading these logs', 'Allow and load the logs'],
        ['archive', true, 'Your browser blocked opening this archive', 'Allow and try again'],
        ['files', false, 'The browser couldn\'t read the first file', 'Allow and continue'],
    ] as const) {
        it(`words ${subject} as such, with no Download`, () => {
            setUp({ diagnosis: { kind: 'cors', sure } }, { subject, fileCount: 38, offersDownload: false });

            expect(text('cors-remedy-title')).toBe(title);
            expect(button('cors-remedy-allow')?.textContent).toContain(allow);
            expect(button('cors-remedy-download')).toBeNull();
        });
    }

    it('counts the logs that could not be read', () => {
        setUp({ diagnosis: { kind: 'cors', sure: true } }, { subject: 'logs', fileCount: 1 });

        expect(text('cors-remedy-body')).toMatch(/^The log file could not be read\. Bucket media-archive/);
    });

    it('finds the connector by the failure\'s own connection', () => {
        setUp({ diagnosis: { kind: 'cors', sure: true } });

        expect(connector.diagnoseBrowserRead).toHaveBeenCalledWith(failure);
    });

    it('keeps the error\'s own message where the connector cannot diagnose', () => {
        setUp(null);

        expect(text('cors-remedy-body')).toBe(failure.message);
        expect(button('cors-remedy-retry')).not.toBeNull();
    });
});
