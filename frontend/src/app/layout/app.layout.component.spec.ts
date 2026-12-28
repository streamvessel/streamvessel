import { NO_ERRORS_SCHEMA } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { NavigationEnd, Router } from '@angular/router';
import { Subject } from 'rxjs';
import { AppLayoutComponent } from './app.layout.component';
import { LayoutService } from './service/app.layout.service';

describe('AppLayoutComponent skip link', () => {
    let fixture: ComponentFixture<AppLayoutComponent>;
    let router: {
        url: string;
        events: Subject<unknown>;
    };

    beforeEach(() => {
        router = { url: '/s3-explorer', events: new Subject() };
        TestBed.configureTestingModule({
            declarations: [AppLayoutComponent],
            schemas: [NO_ERRORS_SCHEMA],
            providers: [
                { provide: LayoutService, useValue: { overlayOpen$: new Subject(), config: {}, state: {} } },
                { provide: Router, useValue: router },
            ],
        });
        fixture = TestBed.createComponent(AppLayoutComponent);
        fixture.detectChanges();
        document.body.appendChild(fixture.nativeElement);
    });

    afterEach(() => fixture.nativeElement.remove());

    const link = () => fixture.nativeElement.querySelector('[data-testid="skip-link"]') as HTMLAnchorElement;
    const main = () => fixture.nativeElement.querySelector('main') as HTMLElement;

    function list(where: string): HTMLElement {
        main().insertAdjacentHTML('beforeend', where);
        return main().querySelector('[data-target]') as HTMLElement;
    }

    // Tab used to start in the sign-up banner and walk the whole sidebar first.
    it('comes before the banners and the sidebar', () => {
        const wrapper = fixture.nativeElement.querySelector('.layout-wrapper') as HTMLElement;
        expect(wrapper.firstElementChild).toBe(link());
        expect(link().textContent?.trim()).toBe('Skip to files');
    });

    it('lands on the focused pane\'s file list, not its folder tree or another pane', () => {
        list(`<div><app-file-list><table data-keyboard-list tabindex="0"><tr><td>x</td></tr></table></app-file-list></div>
              <div class="focused-pane">
                <table data-keyboard-list tabindex="0"><tr><td>tree</td></tr></table>
                <app-file-list><table data-keyboard-list tabindex="0" data-target><tr><td>x</td></tr></table></app-file-list>
              </div>`);

        link().click();

        expect(document.activeElement).toBe(main().querySelector('[data-target]'));
    });

    it('lands on the page\'s content where there is no list, without navigating', () => {
        router.url = '/';
        router.events.next(new NavigationEnd(1, '/', '/'));
        fixture.detectChanges();
        expect(link().textContent?.trim()).toBe('Skip to content');

        const event = new MouseEvent('click', { cancelable: true });
        link().dispatchEvent(event);

        expect(event.defaultPrevented).toBe(true);
        expect(document.activeElement).toBe(main());
    });

    // A visitor without an account: every row of the app's menu would only ask them to sign in.
    it('leaves the app\'s menu out on a public link\'s page, and only there', () => {
        const wrapper = () => fixture.nativeElement.querySelector('.layout-wrapper') as HTMLElement;
        expect(wrapper().classList).not.toContain('layout-public-link');

        router.url = '/p/svpl_abc?path=a%2F';
        router.events.next(new NavigationEnd(2, router.url, router.url));
        fixture.detectChanges();
        expect(wrapper().classList).toContain('layout-public-link');

        router.url = '/public-links';
        router.events.next(new NavigationEnd(3, router.url, router.url));
        fixture.detectChanges();
        expect(wrapper().classList).not.toContain('layout-public-link');
    });
});
