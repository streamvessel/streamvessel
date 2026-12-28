import { BreakpointObserver } from '@angular/cdk/layout';
import { of } from 'rxjs';
import { isPhoneScreen, LayoutService, NARROW_SCREEN_QUERY } from './app.layout.service';

describe('LayoutService.isNarrow$', () => {
    it('observes the narrow-screen media query and emits its match state', () => {
        const observe = vi.fn().mockReturnValue(of({ matches: true, breakpoints: {} }));
        const service = new LayoutService({ observe } as unknown as BreakpointObserver);

        let emitted: boolean | undefined;
        service.isNarrow$.subscribe(v => emitted = v);

        expect(observe).toHaveBeenCalledWith(NARROW_SCREEN_QUERY);
        expect(emitted).toBe(true);
    });

    it('emits false when the query does not match', () => {
        const observe = vi.fn().mockReturnValue(of({ matches: false, breakpoints: {} }));
        const service = new LayoutService({ observe } as unknown as BreakpointObserver);

        let emitted: boolean | undefined;
        service.isNarrow$.subscribe(v => emitted = v);

        expect(emitted).toBe(false);
    });
});

describe('LayoutService.menuOpened$', () => {
    let service: LayoutService;
    let opened: number;

    function at(desktop: boolean): void {
        vi.spyOn(service, 'isDesktop').mockReturnValue(desktop);
    }

    beforeEach(() => {
        service = new LayoutService({ observe: () => of() } as unknown as BreakpointObserver);
        opened = 0;
        service.menuOpened$.subscribe(() => opened++);
    });

    it('emits when the toggle opens the menu on a wide screen', () => {
        at(true);
        service.onMenuToggle();

        expect(opened).toBe(1);
    });

    it('emits when the toggle opens the menu on a narrow screen', () => {
        at(false);
        service.onMenuToggle();

        expect(opened).toBe(1);
    });

    it('does not emit when the toggle closes the menu', () => {
        at(true);
        service.onMenuToggle();
        service.onMenuToggle();

        expect(opened).toBe(1);
    });

    // A narrow screen shows the sidebar by staticMenuMobileActive; the overlay flag the same
    // toggle flips there moves nothing on screen.
    it('reads the flag that shows the sidebar at the current width', () => {
        at(false);
        service.state.overlayMenuActive = true;
        service.onMenuToggle();

        expect(opened).toBe(1);
    });

    it('does not count the profile sidebar', () => {
        service.showProfileSidebar();

        expect(opened).toBe(0);
    });
});

describe('isPhoneScreen', () => {

    // A phone asked to show the desktop site reports a wide viewport and a desktop user
    // agent. Neither its pointer nor its screen changes, which is why both are read.
    it('is a phone when touch is the primary input and the screen is small', () => {
        expect(isPhoneScreen(true, 390)).toBe(true);
    });

    it('is not a phone on a tablet, which has the width for two panes', () => {
        expect(isPhoneScreen(true, 820)).toBe(false);
    });

    // A laptop with a touchscreen still has a mouse, so it reports a fine primary pointer
    // and hover -- the query behind this argument is false there.
    it('is not a phone when a pointer can hover, whatever the screen size', () => {
        expect(isPhoneScreen(false, 390)).toBe(false);
    });

    it('is not a phone when the screen cannot be read', () => {
        expect(isPhoneScreen(true, 0)).toBe(false);
    });
});
