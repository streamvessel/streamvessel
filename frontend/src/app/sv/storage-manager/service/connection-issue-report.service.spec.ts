import type { MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { HttpClientTestingModule, HttpTestingController } from '@angular/common/http/testing';
import { firstValueFrom } from 'rxjs';
import { ConnectionIssueReportService } from './connection-issue-report.service';
import { HostAccessService } from './host-access.service';
import { RuntimeInfo } from '../../../service/runtime/runtime-info';
import { ReportAttempt } from '../common/connection-report';
import { SKIP_RETRY } from '../../../interceptors/http-context-tokens';
import { spyObj } from '../../../../testing/spy-obj';

const bytes = (value: unknown): number => new Blob([JSON.stringify(value)]).size;

// The dialog caps the note at 2000 characters and scrubbing can replace each one with
// `[redacted]`; Validators.email caps the address at 254 escape-free characters.
const MAXIMAL_CONTACT = { email: `${'e'.repeat(241)}@example.com`, note: '[redacted]'.repeat(2000) };

const attempt = (over: Partial<ReportAttempt> = {}): ReportAttempt => ({
    at: '2026-08-18T10:00:00.000Z', durationMs: 5, operation: 'test', outcome: 'error',
    connection: { region: 'eu-central-1' } as any,
    error: { name: 'NoSuchBucket', message: 'no', fields: {} },
    ...over,
});

describe('ConnectionIssueReportService.build', () => {

    let service: ConnectionIssueReportService;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                { provide: HostAccessService, useValue: spyObj<HostAccessService>('HostAccessService', ['ensureOrigins']) },
                { provide: RuntimeInfo, useValue: { getVersion: () => '1.5.3', applyUpdate: () => { } } },
            ],
        });
        service = TestBed.inject(ConnectionIssueReportService);
    });

    it('builds a draft with a report id and no contact', () => {
        const draft = service.build([attempt()]);
        expect(draft.reportId).toMatch(/[0-9a-f-]{36}/);
        expect(draft.schemaVersion).toBe(1);
        expect((draft as any).contact).toBeUndefined();
        expect(draft.client.appVersion).toBe('1.5.3');
    });

    it('keeps every attempt when the payload is small', () => {
        expect(service.build([attempt(), attempt(), attempt()]).attempts.length).toBe(3);
    });

    // Only consecutive attempts whose snapshot is unchanged collapse — that is what
    // makes the key decidable when each attempt carries its own snapshot.
    it('collapses identical consecutive failures once oversized', () => {
        const many = Array.from({ length: 400 }, () => attempt({ error: { name: 'NoSuchBucket', message: 'x'.repeat(900), fields: {} } }));
        const draft = service.build(many);
        const collapsed = draft.attempts.find(a => a.repeated);
        expect(collapsed.repeated).toBeGreaterThan(1);
        expect(collapsed.lastAt).toBeDefined();
    });

    // Must actually exceed the cap, or collapse() never runs and this passes even if
    // collapseKey ignores `connection` entirely.
    it('does not collapse across a changed connection snapshot', () => {
        const big = { name: 'NoSuchBucket', message: 'x'.repeat(900), fields: {} };
        const a = () => attempt({ connection: { region: 'a' } as any, error: { ...big } });
        const b = () => attempt({ connection: { region: 'b' } as any, error: { ...big } });
        const alternating = Array.from({ length: 400 }, (_, i) => (i % 2 ? a() : b()));

        const draft = service.build(alternating);

        expect(draft.attempts.every(x => !x.repeated)).toBe(true);
    });

    // Dropping from the middle cannot shrink a one-attempt payload; without the
    // degrade step this loops or ships a guaranteed 413.
    it('degrades a single oversized attempt instead of looping', () => {
        const huge = attempt({ error: { name: 'X', message: 'm', fields: { blob: 'z'.repeat(400_000) } } as any });
        const draft = service.build([huge]);
        expect(draft.attempts.length).toBe(1);
        expect(draft.attempts[0].degraded).toBe(true);
        expect(JSON.stringify(draft).length).toBeLessThan(256 * 1024);
    });

    it('announces dropped attempts rather than truncating silently', () => {
        const many = Array.from({ length: 2000 }, (_, i) => attempt({ connection: { region: `r${i}` } as any, error: { name: 'E', message: 'y'.repeat(400), fields: {} } }));
        const draft = service.build(many);
        expect(draft.omittedAttempts).toBeGreaterThan(0);
        expect(bytes(draft)).toBeLessThanOrEqual(256 * 1024);
    });

    // JSON.stringify(...).length counts UTF-16 code units; the backend's 413 is on real
    // bytes, and so is the dialog's preview. A payload heavy in non-ASCII error text
    // passed the guard and was rejected on arrival.
    it('measures the payload in bytes, not UTF-16 code units', () => {
        const euros = attempt({ error: { name: 'E', message: 'm', fields: { body: '€'.repeat(200_000) } } });
        expect(JSON.stringify(euros).length).toBeLessThan(256 * 1024);

        const draft = service.build([euros]);

        expect(bytes(draft)).toBeLessThanOrEqual(256 * 1024);
    });

    // probe.headBucket carries its own fields and responseBody, which the top-level-only
    // degrade never reached — so a single attempt survived all three reduction steps.
    it('degrades the bulk hiding in probe.headBucket', () => {
        const huge = attempt({
            error: {
                name: 'AccessDenied', message: 'denied', fields: {},
                probe: { headBucket: { name: 'AccessDenied', message: 'h', fields: { blob: 'z'.repeat(400_000) } } },
            },
        });

        const draft = service.build([huge]);

        expect(bytes(draft)).toBeLessThanOrEqual(256 * 1024);
        expect(draft.attempts[0].degraded).toBe(true);
    });

    it('degrades the bulk hiding in error.cause', () => {
        const huge = attempt({
            error: {
                name: 'E', message: 'outer', fields: {},
                cause: { name: 'Inner', message: 'i', fields: { blob: 'z'.repeat(400_000) } },
            },
        });

        expect(bytes(service.build([huge]))).toBeLessThanOrEqual(256 * 1024);
    });

    // bucketList is unbounded user input, and no reduction step touches the connection
    // snapshot — with one attempt there is nothing to collapse or drop either.
    it('reduces a single attempt whose connection snapshot alone is oversized', () => {
        const huge = attempt({ error: undefined, connection: { bucketList: 'b'.repeat(400_000) } as any });

        const draft = service.build([huge]);

        expect(bytes(draft)).toBeLessThanOrEqual(256 * 1024);
        expect(draft.attempts[0].degraded).toBe(true);
    });

    // The guard runs on the draft, but send() puts { ...draft, contact } on the wire. The
    // headroom has to be reserved here: the dialog shows the user the literal JSON it will
    // send, so reducing at send time would ship something other than what they approved.
    it('reserves headroom for the contact send() attaches', () => {
        const nearCap = attempt({ error: { name: 'E', message: 'm', fields: { blob: 'z'.repeat(250_000) } } });
        expect(bytes([nearCap])).toBeLessThan(256 * 1024);

        const draft = service.build([nearCap]);

        expect(bytes({ ...draft, contact: MAXIMAL_CONTACT })).toBeLessThanOrEqual(256 * 1024);
    });

    // Reduction must be visible in the payload: support reading a shortened history as a
    // complete one would diagnose a lie.
    it('announces the hard reduction that drops back to the newest attempt', () => {
        // Distinct snapshots, and too few to reach the head/tail drop — so only the hard
        // step can shrink this.
        const huge = (i: number) => attempt({ connection: { bucketList: `${i}${'b'.repeat(200_000)}` } as any, error: undefined });

        const draft = service.build([huge(1), huge(2), huge(3)]);

        expect(bytes(draft)).toBeLessThanOrEqual(256 * 1024);
        expect(draft.attempts.length).toBe(1);
        expect(draft.omittedAttempts).toBe(2);
    });
});

describe('ConnectionIssueReportService.send', () => {

    let http: HttpTestingController;
    let hostAccess: MockedObject<HostAccessService>;
    let service: ConnectionIssueReportService;

    beforeEach(() => {
        hostAccess = spyObj<HostAccessService>('HostAccessService', ['ensureOrigins']);
        hostAccess.ensureOrigins.mockResolvedValue(true);
        TestBed.configureTestingModule({
            imports: [HttpClientTestingModule],
            providers: [
                { provide: HostAccessService, useValue: hostAccess },
                { provide: RuntimeInfo, useValue: { getVersion: () => '1.5.3', applyUpdate: () => { } } },
            ],
        });
        service = TestBed.inject(ConnectionIssueReportService);
        http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => http.verify());

    // send() begins with from(ensureOrigins(...)), so the POST is issued in a microtask.
    // A synchronous expectOne runs first and finds nothing.
    const flushPermission = () => Promise.resolve().then(() => Promise.resolve());

    it('POSTs to the public support endpoint, outside /be/api', async () => {
        service.send(service.build([attempt()]), { email: 'u@e.com' }).subscribe();
        await flushPermission();

        const req = http.expectOne(r => r.url.endsWith('/support/connection-report'));
        expect(req.request.url).not.toContain('/be/api');
        expect(req.request.body.contact.email).toBe('u@e.com');
    });

    // RetryInterceptor would otherwise re-send five times over ~31s and could deliver
    // five copies of a report the backend half-accepted.
    it('opts out of the retry interceptor', async () => {
        service.send(service.build([attempt()]), { email: 'u@e.com' }).subscribe();
        await flushPermission();

        expect(http.expectOne(r => r.url.endsWith('/support/connection-report')).request.context.get(SKIP_RETRY)).toBe(true);
    });

    it('never issues a request when the host permission is denied', async () => {
        hostAccess.ensureOrigins.mockResolvedValue(false);
        await expect(firstValueFrom(service.send(service.build([attempt()]), { email: 'u@e.com' }))).rejects.toThrow();
        http.expectNone(() => true);
    });
});
