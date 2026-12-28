import { Component, NO_ERRORS_SCHEMA, ChangeDetectionStrategy } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject } from 'rxjs';
import { TOPBAR_ITEMS, contributed } from './extension-points';
import { BannerSlot } from './banner-slot.service';
import { AppTopBarComponent } from '../layout/app.topbar.component';
import { LayoutService } from '../layout/service/app.layout.service';
import { AuthService } from '../service/auth.service';
import { FeaturesService } from '../service/features.service';
import { ColorSchemeService } from '../service/color-scheme.service';

@Component({ selector: 'app-test-topbar-item', template: '<span data-testid="contributed">x</span>', changeDetection: ChangeDetectionStrategy.Eager,
 standalone: true })
class ContributedItemComponent {
}

describe('the shell extension points', () => {

    it('read an unprovided point as empty', () => {
        expect(contributed(null)).toEqual([]);
    });

    it('drop the contributions that decided to show nothing', () => {
        expect(contributed([null, ContributedItemComponent, null])).toEqual([ContributedItemComponent]);
    });

    describe('the topbar slot', () => {
        function mount(providers: unknown[]): HTMLElement {
            TestBed.configureTestingModule({
                declarations: [AppTopBarComponent],
                schemas: [NO_ERRORS_SCHEMA],
                providers: [
                    { provide: LayoutService, useValue: { state: {} } },
                    { provide: AuthService, useValue: { signedIn$: new BehaviorSubject(false), signedInEmail$: new BehaviorSubject(null) } },
                    { provide: FeaturesService, useValue: { isEnabled: () => false } },
                    { provide: ColorSchemeService, useValue: { setting: 'system', dark: false } },
                    ...providers as never[],
                ],
            });
            const fixture = TestBed.createComponent(AppTopBarComponent);
            fixture.detectChanges();
            return fixture.nativeElement as HTMLElement;
        }

        it('draws what is contributed', () => {
            const host = mount([{ provide: TOPBAR_ITEMS, useValue: ContributedItemComponent, multi: true }]);

            expect(host.querySelector('[data-testid="contributed"]')).toBeTruthy();
        });

        it('draws nothing when nothing is', () => {
            const host = mount([]);

            expect(host.querySelector('[data-testid="contributed"]')).toBeNull();
        });
    });

    describe('the banner slot', () => {
        afterEach(() => document.body.classList.remove('has-engagement-banner'));

        it('offsets the layout for any claimant, until the last lets go', () => {
            const slot = TestBed.inject(BannerSlot);

            slot.set('one', true);
            slot.set('two', true);
            slot.set('one', false);
            expect(document.body.classList.contains('has-engagement-banner')).toBe(true);

            slot.set('two', false);
            expect(document.body.classList.contains('has-engagement-banner')).toBe(false);
        });
    });
});
