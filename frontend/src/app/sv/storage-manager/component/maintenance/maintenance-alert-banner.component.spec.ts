import type { MockedObject } from 'vitest';
import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { NO_ERRORS_SCHEMA } from '@angular/core';
import { Router } from '@angular/router';
import { MaintenanceAlertBannerComponent } from './maintenance-alert-banner.component';
import { MaintenanceResultStore } from '../../service/maintenance-result.store';
import { FakeKeyValueStorage } from '../../../../service/runtime/testing/fake-key-value-storage';
import { ServerConfigStateService } from '../../../../service/server-config/server-config-state.service';
import { configServing } from '../../../../service/server-config/server-features.testing';
import { spyObj } from '../../../../../testing/spy-obj';

describe('MaintenanceAlertBannerComponent', () => {
    let fixture: ComponentFixture<MaintenanceAlertBannerComponent>;
    let component: MaintenanceAlertBannerComponent;
    let store: MaintenanceResultStore;
    let kv: FakeKeyValueStorage;
    let router: MockedObject<Router>;

    beforeEach(async () => {
        kv = new FakeKeyValueStorage();
        store = new MaintenanceResultStore(kv);
        router = spyObj<Router>('Router', ['navigate']);
        await TestBed.configureTestingModule({
            declarations: [MaintenanceAlertBannerComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [{ provide: MaintenanceResultStore, useValue: store }, { provide: Router, useValue: router }],
        }).compileComponents();
        await store.set('c1', { checkedAt: '2026-09-19T10:00:00Z', total: 4, stale: 3, bucketsChecked: 2, bucketsFailed: 0 });
        await store.set('c2', { checkedAt: '2026-09-20T10:00:00Z', total: 1, stale: 0, bucketsChecked: 1, bucketsFailed: 0 });
        await store.set('c3', { checkedAt: '2026-09-20T11:00:00Z', total: 0, stale: 0, bucketsChecked: 1, bucketsFailed: 0 });
        fixture = TestBed.createComponent(MaintenanceAlertBannerComponent);
        component = fixture.componentInstance;
    });

    it('counts the connections holding uploads, the stale ones, and dates itself by the oldest check', fakeAsync(() => {
        fixture.detectChanges();
        tick();

        expect(component.visible).toBe(true);
        expect(component.connectionsWithUploads).toBe(2);
        expect(component.stale).toBe(3);
        expect(component.oldestCheckedAt).toBe('2026-09-19T10:00:00Z');
    }));

    it('reviews the connection with the most stale uploads', fakeAsync(() => {
        fixture.detectChanges();
        tick();

        component.review();

        expect(router.navigate).toHaveBeenCalledWith(['maintenance'], { queryParams: { connection: 'c1' } });
    }));

    it('stays hidden after Later until the counts change', fakeAsync(() => {
        fixture.detectChanges();
        tick();

        component.later();
        tick();
        expect(component.visible).toBe(false);

        void store.set('c2', { checkedAt: '2026-09-20T12:00:00Z', total: 2, stale: 1, bucketsChecked: 1, bucketsFailed: 0 });
        tick();
        expect(component.visible).toBe(true);
    }));

    describe('public-bucket exposure', () => {
        // Zero out the upload holdings seeded above so these cases isolate the exposure
        // finding: a second-line-only implementation would still pass every test that leaves
        // stale uploads in the picture, since `visible` already goes true on those.
        function clearUploads(): void {
            void store.set('c1', { checkedAt: '2026-09-19T10:00:00Z', total: 0, stale: 0, bucketsChecked: 1, bucketsFailed: 0 });
            void store.set('c2', { checkedAt: '2026-09-20T10:00:00Z', total: 0, stale: 0, bucketsChecked: 1, bucketsFailed: 0 });
        }

        // The only assertion in this file that reads the rendered banner rather than the
        // component's fields, and it is here because the bug it guards is invisible from the
        // fields: with the uploads block unguarded, an exposure-only banner renders "holding
        // space on 0 connections" while `connectionsWithUploads` is correctly 0 and every
        // field-level assertion passes. A review found it by deleting the *ngIf and watching
        // all ten tests stay green.
        it('says nothing about uploads when no connection is holding any', fakeAsync(() => {
            clearUploads();
            void store.setExposure('c1', { checkedAt: '2026-09-20T10:00:00Z', publicBuckets: ['b1'], checked: 1, unknown: 0 });
            fixture.detectChanges();
            tick();
            fixture.detectChanges();

            const banner: HTMLElement = fixture.nativeElement;
            expect(banner.textContent).toContain('can be read by anyone');
            expect(banner.textContent).not.toContain('holding space');
            expect(banner.textContent).not.toContain('0 connections');
        }));

        it('makes the banner visible for public buckets alone, with no stale uploads holding space', fakeAsync(() => {
            clearUploads();
            void store.setExposure('c1', { checkedAt: '2026-09-20T10:00:00Z', publicBuckets: ['b1'], checked: 1, unknown: 0 });
            tick();

            fixture.detectChanges();
            tick();

            expect(component.visible).toBe(true);
            expect(component.publicCount).toBe(1);
        }));

        it('stays hidden when there is neither a stale upload nor a public bucket', fakeAsync(() => {
            clearUploads();
            tick();

            fixture.detectChanges();
            tick();

            expect(component.visible).toBe(false);
            expect(component.publicCount).toBe(0);
        }));

        it('sums public buckets across every connection', fakeAsync(() => {
            clearUploads();
            void store.setExposure('c1', { checkedAt: '2026-09-20T10:00:00Z', publicBuckets: ['b1', 'b2'], checked: 2, unknown: 0 });
            void store.setExposure('c2', { checkedAt: '2026-09-20T11:00:00Z', publicBuckets: ['b3'], checked: 1, unknown: 0 });
            tick();

            fixture.detectChanges();
            tick();

            expect(component.publicCount).toBe(3);
        }));

        it('treats a dismissal written before dismissedPublic existed as dismissing zero public buckets, not un-dismissing a clean banner', fakeAsync(() => {
            // c1/c2 still hold the uploads seeded in the outer beforeEach: total 5, stale 3.
            // A dismissal recorded against those exact counts, before this field existed, has
            // no `dismissedPublic` at all — write that shape directly, bypassing the typed
            // `dismiss()` helper, the way an already-stored record actually looks.
            void kv.set('maintenance_banner_dismissed', { dismissedTotal: 5, dismissedStale: 3 });
            tick();

            fixture.detectChanges();
            tick();

            expect(component.publicCount).toBe(0);
            expect(component.visible).toBe(false);
        }));

        it('re-shows once the public-bucket count rises above what was dismissed', fakeAsync(() => {
            clearUploads();
            void store.setExposure('c1', { checkedAt: '2026-09-20T10:00:00Z', publicBuckets: ['b1'], checked: 1, unknown: 0 });
            tick();
            fixture.detectChanges();
            tick();

            component.later();
            tick();
            expect(component.visible).toBe(false);

            void store.setExposure('c2', { checkedAt: '2026-09-20T11:00:00Z', publicBuckets: ['b2'], checked: 1, unknown: 0 });
            tick();
            expect(component.visible).toBe(true);
        }));

        it('reviews the first connection with a public bucket when there is no stale upload to navigate to', fakeAsync(() => {
            clearUploads();
            void store.setExposure('c2', { checkedAt: '2026-09-20T11:00:00Z', publicBuckets: ['b2'], checked: 1, unknown: 0 });
            tick();

            fixture.detectChanges();
            tick();

            component.review();

            expect(router.navigate).toHaveBeenCalledWith(['maintenance'], { queryParams: { connection: 'c2' } });
        }));

        it('reviews the most-stale connection over a public-bucket connection when both findings are present', fakeAsync(() => {
            // c1 is mostStale from the outer beforeEach (stale: 3); give c2 the public bucket.
            void store.setExposure('c2', { checkedAt: '2026-09-20T11:00:00Z', publicBuckets: ['b2'], checked: 1, unknown: 0 });
            tick();

            fixture.detectChanges();
            tick();

            component.review();

            expect(router.navigate).toHaveBeenCalledWith(['maintenance'], { queryParams: { connection: 'c1' } });
        }));
    });

    describe('with maintenance switched off on the server', () => {
        beforeEach(() => { TestBed.inject(ServerConfigStateService).set(configServing({ maintenance: false })); });

        it("shows the device connections' saved results alone", fakeAsync(() => {
            component.deviceConnectionIds = ['c2', 'c3'];
            fixture.detectChanges();
            tick();

            expect(component.visible).toBe(true);
            expect(component.connectionsWithUploads).toBe(1);
            expect(component.stale).toBe(0);
        }));

        it('shows nothing until the Connections list says which connections are on the device, nor when none are', fakeAsync(() => {
            fixture.detectChanges();
            tick();
            expect(component.visible).toBe(false);

            fixture.componentRef.setInput('deviceConnectionIds', []);
            fixture.detectChanges();
            tick();
            expect(component.visible).toBe(false);
        }));
    });

    it('counts every connection while the server has not answered, as before', fakeAsync(() => {
        component.deviceConnectionIds = [];
        fixture.detectChanges();
        tick();

        expect(component.connectionsWithUploads).toBe(2);
    }));
});
