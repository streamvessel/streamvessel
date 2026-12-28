import type { MockedObject } from 'vitest';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { of, Subject } from 'rxjs';
import { ButtonModule } from 'primeng/button';
import { BucketSizeComponent } from './bucket-size.component';
import { MaintenanceService } from '../../service/maintenance.service';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { BucketSize, MEASURE_CEILING_OBJECTS } from '../../service/dto/bucket-size';
import { ConnectionTypeEnum, S3Connection } from '../../service/dto/S3Connection';
import { environment } from '../../../../../environments/environment';
import { SvModule } from '../../../sv.module';
import { spyObj } from '../../../../../testing/spy-obj';

const NOW = Date.parse('2026-09-21T14:02:00Z');

/** A blank endpoint is AWS by construction (`isAwsConnection`) — see exposure-probe-url.ts. */
const aws: S3Connection = {
    connectionId: 'c1', connectionName: 'Prod', accessKey: '', secretKey: '',
    serviceEndpoint: '', type: ConnectionTypeEnum.cloud, owned: true,
};
const other: S3Connection = { ...aws, connectionId: 'c2', connectionName: 'Backups' };
const nonAws: S3Connection = { ...aws, connectionId: 'c3', serviceEndpoint: 'https://minio.example.com' };

function size(over: Partial<BucketSize> & {
    bucket: string;
}): BucketSize {
    return {
        bytes: 1000, objects: 10, source: 'walk', partial: false, passes: 1,
        startedAt: new Date(NOW).toISOString(), measuredAt: new Date(NOW).toISOString(), ...over,
    };
}

describe('BucketSizeComponent', () => {
    let fixture: ComponentFixture<BucketSizeComponent>;
    let component: BucketSizeComponent;
    let maintenance: MockedObject<MaintenanceService>;
    let store: MaintenanceResultStore;
    const wasTarget = environment.target;

    const rows = (): HTMLElement[] => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="maintenance-size-row"]'));
    const rowFor = (bucket: string): HTMLElement => rows().find(r => r.getAttribute('data-bucket') === bucket) as HTMLElement;
    const cellIn = (row: HTMLElement, testId: string) => row.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
    const cell = (bucket: string, testId: string) => cellIn(rowFor(bucket), testId);
    const text = (bucket: string, testId: string) => cell(bucket, testId)?.textContent?.trim() ?? '';
    const actionButton = (bucket: string) => cell(bucket, 'maintenance-size-action') as HTMLButtonElement | null;
    const stopButton = (bucket: string) => cell(bucket, 'maintenance-size-stop') as HTMLButtonElement | null;
    const metricsButton = (bucket: string) => cell(bucket, 'maintenance-size-metrics') as HTMLButtonElement | null;
    const exactButton = (bucket: string) => cell(bucket, 'maintenance-size-exact') as HTMLButtonElement | null;
    const errorRows = (): string[] => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="maintenance-size-error"]'))
        .map((el: Element) => el.textContent?.trim() ?? '');

    /** Sets both inputs and settles the async store read the way a real `[connection]` /
     *  `[buckets]` binding change from the parent would, in one batch. */
    function select(connection: S3Connection | null, buckets: string[]): void {
        fixture.componentRef.setInput('connection', connection);
        fixture.componentRef.setInput('buckets', buckets);
        fixture.detectChanges();
        tick();
        fixture.detectChanges();
    }

    beforeEach(async () => {
        maintenance = spyObj<MaintenanceService>('MaintenanceService', ['measureBucket', 'readMetrics']);
        store = new MaintenanceResultStore(new FakeKeyValueStorage());
        await TestBed.configureTestingModule({
            declarations: [BucketSizeComponent],
            imports: [ButtonModule],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: MaintenanceService, useValue: maintenance },
                { provide: MaintenanceResultStore, useValue: store },
            ],
        }).compileComponents();
        fixture = TestBed.createComponent(BucketSizeComponent);
        component = fixture.componentInstance;
    });

    afterEach(() => {
        environment.target = wasTarget;
    });

    it('offers each row its own action label from the stored state', fakeAsync(() => {
        void store.setSize('c1', 'b2', size({ bucket: 'b2', objects: 500, bytes: 500, partial: true, resumeToken: 't', passes: 2 }));
        void store.setSize('c1', 'b3', size({ bucket: 'b3', objects: 900, bytes: 900 }));
        tick();

        select(aws, ['b1', 'b2', 'b3']);

        expect(text('b1', 'maintenance-size-action')).toBe('Measure');
        expect(text('b2', 'maintenance-size-action')).toBe('Continue');
        expect(text('b3', 'maintenance-size-action')).toBe('Re-measure');
    }));

    it('renders no size at all for a row with nothing stored, rather than an empty pipe reading', fakeAsync(() => {
        select(aws, ['b1']);

        expect(text('b1', 'maintenance-size-bytes')).toBe('');
        expect(text('b1', 'maintenance-size-objects')).toBe('');
        expect(text('b1', 'maintenance-size-source')).toBe('');
    }));

    it('says "counted so far" only while the reading is partial', fakeAsync(() => {
        void store.setSize('c1', 'b1', size({ bucket: 'b1', objects: 10, bytes: 10, partial: true, resumeToken: 't' }));
        void store.setSize('c1', 'b2', size({ bucket: 'b2', objects: 10, bytes: 10 }));
        tick();

        select(aws, ['b1', 'b2']);

        expect(text('b1', 'maintenance-size-bytes')).toContain('counted so far');
        expect(text('b2', 'maintenance-size-bytes')).not.toContain('counted so far');
    }));

    it('styles the objects column on the counted number alone, not on partial', fakeAsync(() => {
        // A Stop at 50,000 is partial and is not "over a million".
        void store.setSize('c1', 'b1', size({ bucket: 'b1', objects: 50_000, bytes: 50_000, partial: true, resumeToken: 't' }));
        void store.setSize('c1', 'b2', size({ bucket: 'b2', objects: MEASURE_CEILING_OBJECTS, bytes: 1, partial: true, resumeToken: 't' }));
        tick();

        select(aws, ['b1', 'b2']);

        expect(cell('b1', 'maintenance-size-objects')?.classList.contains('text-orange-500')).toBe(false);
        expect(cell('b2', 'maintenance-size-objects')?.classList.contains('text-orange-500')).toBe(true);
    }));

    it('shows Stop while counting, and Stop fires the loop\'s own stop rather than unsubscribing', fakeAsync(() => {
        const running = new Subject<BucketSize>();
        let capturedStop: Subject<void> | undefined;
        maintenance.measureBucket.mockImplementation((_c, _b, _stored, stop) => {
            capturedStop = stop as Subject<void>;
            return running;
        });
        select(aws, ['b1', 'b2']);

        actionButton('b1')?.click();
        fixture.detectChanges();

        expect(stopButton('b1')).not.toBeNull();
        expect(actionButton('b1')).toBeNull();

        let stopFired = false;
        capturedStop?.subscribe(() => stopFired = true);

        stopButton('b1')?.click();

        expect(stopFired).toBe(true);
        // Not torn down: unsubscribing would throw away the chunk already in flight.
        expect(running.observed).toBe(true);
    }));

    it('allows only one count at a time: a second bucket\'s action is disabled while one runs', fakeAsync(() => {
        maintenance.measureBucket.mockReturnValue(new Subject<BucketSize>());
        select(aws, ['b1', 'b2']);

        actionButton('b1')?.click();
        fixture.detectChanges();

        expect(actionButton('b2')?.disabled).toBe(true);
    }));

    // The template's [disabled] binding is what the test above covers. This calls measure()
    // directly, bypassing the button entirely, to prove the guard inside measure() itself is
    // what actually stops a second count from being started and from overwriting the first
    // count's live `stop` Subject — the thing that would make a running count unstoppable.
    it('measure() itself refuses a second count while one is running, not just the disabled button', fakeAsync(() => {
        maintenance.measureBucket.mockReturnValue(new Subject<BucketSize>());
        select(aws, ['b1', 'b2']);
        const rowA = component.rows.find(r => r.bucket === 'b1')!;
        const rowB = component.rows.find(r => r.bucket === 'b2')!;

        component.measure(rowA);
        fixture.detectChanges();
        const firstStop = vi.mocked(maintenance.measureBucket).mock.calls[0][3] as Subject<void>;
        let firstStopFired = false;
        firstStop.subscribe(() => firstStopFired = true);

        component.measure(rowB);

        expect(maintenance.measureBucket).toHaveBeenCalledTimes(1);
        // If the guard had let the second call through, `stop()` below would either fire a
        // Subject the connector was never handed, or fire this one alongside a second live
        // count — either way the first count would no longer be the one Stop controls.
        component.stop();
        expect(firstStopFired).toBe(true);
    }));

    // A synchronous source — a stubbed connector or a cached reading completing during
    // `subscribe` itself — must not leave `counting` stuck true for the rest of the card's life.
    it('does not leave counting stuck true after a count that completes synchronously', fakeAsync(() => {
        maintenance.measureBucket.mockReturnValue(of(size({ bucket: 'b1', objects: 1, bytes: 1 })));
        select(aws, ['b1', 'b2']);

        actionButton('b1')?.click();
        fixture.detectChanges();

        expect(component.counting).toBe(false);
        expect(actionButton('b2')?.disabled).toBe(false);
    }));

    it('offers no CloudWatch action off an AWS endpoint', fakeAsync(() => {
        select(nonAws, ['b1']);

        expect(metricsButton('b1')).toBeNull();
        expect(exactButton('b1')).toBeNull();
    }));

    it('offers no CloudWatch action on desktop, whatever the endpoint', fakeAsync(() => {
        environment.target = 'desktop';

        select(aws, ['b1']);

        expect(metricsButton('b1')).toBeNull();
        expect(exactButton('b1')).toBeNull();
    }));

    it('offers Read CloudWatch on an AWS endpoint elsewhere', fakeAsync(() => {
        select(aws, ['b1']);

        expect(metricsButton('b1')).not.toBeNull();
        expect(exactButton('b1')).toBeNull();
    }));

    it('offers Count exactly, not Read CloudWatch, beside a metrics-sourced row', fakeAsync(() => {
        void store.setSize('c1', 'b1', size({ bucket: 'b1', source: 'metrics', objects: 5, bytes: 5 }));
        tick();

        select(aws, ['b1']);

        expect(exactButton('b1')?.textContent?.trim()).toBe('Count exactly');
        expect(metricsButton('b1')).toBeNull();
    }));

    it('shows metricsFailureMessage on a failed metrics read, and leaves the counting action alone', fakeAsync(() => {
        const failing = new Subject<BucketSize>();
        maintenance.readMetrics.mockReturnValue(failing);
        select(aws, ['b1']);

        metricsButton('b1')?.click();
        fixture.detectChanges();
        failing.error({ name: 'AccessDenied' });
        fixture.detectChanges();

        expect(errorRows()).toEqual(['b1: These keys cannot read CloudWatch. Counting still works.']);
        expect(component.counting).toBe(false);
        expect(actionButton('b1')?.disabled).toBe(false);
        expect(text('b1', 'maintenance-size-action')).toBe('Measure');
    }));

    it('clears the CloudWatch spinner on a completion with no reading, not only on next/error', fakeAsync(() => {
        const empty = new Subject<BucketSize>();
        maintenance.readMetrics.mockReturnValue(empty);
        select(aws, ['b1']);

        metricsButton('b1')?.click();
        fixture.detectChanges();
        expect(component.rows.find(r => r.bucket === 'b1')?.reading).toBe(true);
        expect(metricsButton('b1')?.disabled).toBe(true);

        empty.complete();
        fixture.detectChanges();

        expect(component.rows.find(r => r.bucket === 'b1')?.reading).toBe(false);
        expect(metricsButton('b1')?.disabled).toBe(false);
    }));

    it('drops the rows and re-reads the store when the connection changes', fakeAsync(() => {
        void store.setSize('c1', 'b1', size({ bucket: 'b1', objects: 1, bytes: 1 }));
        void store.setSize('c2', 'x1', size({ bucket: 'x1', objects: 2, bytes: 2 }));
        tick();

        select(aws, ['b1']);
        expect(rows().map(r => r.getAttribute('data-bucket'))).toEqual(['b1']);

        select(other, ['x1']);

        expect(rows().map(r => r.getAttribute('data-bucket'))).toEqual(['x1']);
        expect(text('x1', 'maintenance-size-bytes')).not.toBe('');
    }));

    // THE ORDER THE PAGE ACTUALLY USES. `MaintenanceComponent` sets `selected` and clears
    // `bucketNames` in one turn, then fills the names only when its own check answers the network.
    // So this component reads the store before it knows which buckets to show, and a stored
    // position is only reachable if the two are joined afterwards. Every other test in this file
    // sets both inputs in one batch, which hides it.
    it('offers Continue for a stored partial reading when the bucket names arrive after the store read', fakeAsync(() => {
        void store.setSize('c1', 'b1', size({ bucket: 'b1', objects: 42, bytes: 4200, partial: true, resumeToken: 't1' }));
        tick();

        // Turn one: the connection, with no names yet.
        fixture.componentRef.setInput('connection', aws);
        fixture.componentRef.setInput('buckets', []);
        fixture.detectChanges();
        tick();
        fixture.detectChanges();
        expect(rows().length).toBe(0);

        // Turn two: the names, once the page's check has answered.
        fixture.componentRef.setInput('buckets', ['b1']);
        fixture.detectChanges();
        tick();
        fixture.detectChanges();

        expect(text('b1', 'maintenance-size-objects')).toBe('42 objects');
        expect(text('b1', 'maintenance-size-bytes')).toContain('counted so far');
        expect(actionButton('b1')?.textContent?.trim()).toBe('Continue');
    }));

    it('seeds a stored reading onto rows that arrived before the store read answered', fakeAsync(() => {
        void store.setSize('c1', 'b1', size({ bucket: 'b1', objects: 7, bytes: 700 }));
        tick();

        // Names first, connection second — the reverse race, which must land on the same screen.
        fixture.componentRef.setInput('buckets', ['b1']);
        fixture.componentRef.setInput('connection', aws);
        fixture.detectChanges();
        tick();
        fixture.detectChanges();

        expect(text('b1', 'maintenance-size-objects')).toBe('7 objects');
        expect(actionButton('b1')?.textContent?.trim()).toBe('Re-measure');
    }));

    it('shows only the row `bucket` names, and keeps a count running for a row it hides', fakeAsync(() => {
        const running = new Subject<BucketSize>();
        maintenance.measureBucket.mockReturnValue(running);
        select(aws, ['b1', 'b2']);
        fixture.componentRef.setInput('bucket', 'b1');
        fixture.detectChanges();

        expect(cell('b1', 'maintenance-size-action')).not.toBeNull();
        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-size-row"][data-bucket="b2"]')).toBeNull();

        actionButton('b1')!.click();
        running.next(size({ bucket: 'b1', objects: 3, bytes: 300, partial: true, resumeToken: 't' }));
        fixture.componentRef.setInput('bucket', 'b2');
        fixture.detectChanges();

        expect(fixture.nativeElement.querySelector('[data-testid="maintenance-size-row"][data-bucket="b1"]')).toBeNull();
        expect(running.observed).toBe(true);

        fixture.componentRef.setInput('bucket', 'b1');
        fixture.detectChanges();

        expect(text('b1', 'maintenance-size-objects')).toBe('3 objects');
        expect(stopButton('b1')).not.toBeNull();
    }));

    it('leaving a connection mid-count stops the loop rather than cancelling it', fakeAsync(() => {
        // The feature exists because a count that takes minutes used to be thrown away when the
        // user navigated off it. Leaving a connection therefore asks the loop to stop the way the
        // Stop button does — the chunk already in flight finishes and is stored — instead of
        // unsubscribing, which would discard up to CHUNK_OBJECTS objects' worth of walking.
        const running = new Subject<BucketSize>();
        let capturedStop: Subject<void> | undefined;
        maintenance.measureBucket.mockImplementation((_c, _b, _stored, stop) => {
            capturedStop = stop as Subject<void>;
            return running;
        });
        select(aws, ['b1']);
        actionButton('b1')?.click();
        fixture.detectChanges();
        let stopFired = false;
        capturedStop?.subscribe(() => stopFired = true);

        select(other, ['x1']);

        expect(stopFired).toBe(true);
        // Still subscribed, so the in-flight chunk can still land and be written.
        expect(running.observed).toBe(true);
    }));

    it('a count that completes after the user left does not touch the new connection\'s rows', fakeAsync(() => {
        const running = new Subject<BucketSize>();
        maintenance.measureBucket.mockReturnValue(running);
        void store.setSize('c2', 'b1', size({ bucket: 'b1', objects: 99, bytes: 99 }));
        tick();
        select(aws, ['b1']);
        actionButton('b1')?.click();
        fixture.detectChanges();

        // Same bucket name on the new connection: the ownership test, not the name, is what
        // keeps the old count's completion off this row.
        select(other, ['b1']);
        running.next(size({ bucket: 'b1', objects: 5, bytes: 5 }));
        running.complete();
        fixture.detectChanges();

        expect(text('b1', 'maintenance-size-objects')).toBe('99 objects');
        expect(stopButton('b1')).toBeNull();
    }));

    it('keeps a running row\'s live total and counting flag across a [buckets] change', fakeAsync(() => {
        const running = new Subject<BucketSize>();
        maintenance.measureBucket.mockReturnValue(running);
        select(aws, ['b1', 'b2']);

        actionButton('b1')?.click();
        running.next(size({ bucket: 'b1', objects: 123, bytes: 123 }));
        fixture.detectChanges();

        expect(component.rows.find(r => r.bucket === 'b1')?.counting).toBe(true);

        // An equal-but-new array — the parent's own upload check can hand over a fresh array
        // of the same names — must not be read as a reason to discard the running count.
        fixture.componentRef.setInput('buckets', ['b1', 'b2']);
        fixture.detectChanges();

        const b1 = component.rows.find(r => r.bucket === 'b1');
        expect(b1?.counting).toBe(true);
        expect(b1?.size?.objects).toBe(123);
        expect(stopButton('b1')).not.toBeNull();
    }));

    it('ignores a late store read for a connection the user has since left', fakeAsync(() => {
        let resolveA: (sizes: Record<string, BucketSize>) => void = () => undefined;
        let resolveB: (sizes: Record<string, BucketSize>) => void = () => undefined;
        const promiseA = new Promise<Record<string, BucketSize>>(resolve => { resolveA = resolve; });
        const promiseB = new Promise<Record<string, BucketSize>>(resolve => { resolveB = resolve; });
        vi.spyOn(store, 'allSizes').mockReturnValueOnce(promiseA).mockReturnValueOnce(promiseB);

        // Both connections happen to have a bucket of the same name, so a missing ownership
        // check would land A's numbers on B's own row rather than merely adding a stray row.
        fixture.componentRef.setInput('connection', aws);
        fixture.componentRef.setInput('buckets', ['shared']);
        fixture.detectChanges();

        fixture.componentRef.setInput('connection', other);
        fixture.componentRef.setInput('buckets', ['shared']);
        fixture.detectChanges();

        resolveB({ shared: size({ bucket: 'shared', objects: 5, bytes: 5 }) });
        tick();
        fixture.detectChanges();

        expect(component.rows.find(r => r.bucket === 'shared')?.size?.objects).toBe(5);

        // A's slow read answers late, after the user has already moved on to B.
        resolveA({ shared: size({ bucket: 'shared', objects: 999, bytes: 999 }) });
        tick();
        fixture.detectChanges();

        expect(component.rows.find(r => r.bucket === 'shared')?.size?.objects).toBe(5);
    }));
});

// Guards the CUSTOM_ELEMENTS_SCHEMA hazard (docs/design-notes/lint-and-type-checking.md): SvModule sets
// that schema across its declarations, so a component missing from SvModule.declarations
// degrades <app-bucket-size> to an empty comment with the build, lint and every hand-rolled
// TestBed spec above still green — none of those exercise SvModule's own wiring, only a
// component the spec declared directly. This reads Angular's own compiled module metadata
// (ɵmod, JIT-populated as soon as the class is evaluated — no TestBed compile needed) rather
// than re-declaring the component in a parallel TestBed, so it fails exactly when the real
// declarations array stops naming it, including a declaration dropped while tidying an
// unrelated import.
describe('SvModule', () => {
    it('declares BucketSizeComponent', () => {
        const declarations = (SvModule as unknown as {
            ɵmod: {
                declarations: unknown[];
            };
        }).ɵmod.declarations;

        expect(declarations).toContain(BucketSizeComponent);
    });
});
