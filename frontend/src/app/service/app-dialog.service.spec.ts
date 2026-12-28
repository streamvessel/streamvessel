import { ApplicationRef, Component, EnvironmentInjector, createEnvironmentInjector, ChangeDetectionStrategy } from '@angular/core';
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { DialogService, DynamicDialogModule } from 'primeng/dynamicdialog';
import { provideDialogService } from './app-dialog.service';

@Component({ standalone: true, changeDetection: ChangeDetectionStrategy.Eager,
 template: '' })
class BlankComponent {
}

describe('AppDialogService', () => {
    let dialogs: DialogService;
    let router: Router;

    beforeEach(() => {
        TestBed.configureTestingModule({
            imports: [NoopAnimationsModule, DynamicDialogModule],
            providers: [
                provideRouter([
                    { path: 'login', component: BlankComponent },
                    { path: 'login/verify', component: BlankComponent },
                    { path: 'elsewhere', component: BlankComponent },
                ]),
                provideDialogService(),
            ],
        });
        dialogs = TestBed.inject(DialogService);
        router = TestBed.inject(Router);
    });

    afterEach(() => document.querySelectorAll('p-dynamicdialog').forEach(el => el.remove()));

    function openOne(service = dialogs, config = {}) {
        const ref = service.open(BlankComponent, config);
        TestBed.inject(ApplicationRef).tick();
        let closed = false;
        ref.onClose.subscribe(() => closed = true);
        return () => closed;
    }

    const cases: [
        url: string,
        closes: boolean
    ][] = [
        ['/login', true],
        ['/login/verify?token=t', true],
        ['/elsewhere', false],
    ];

    cases.forEach(([url, closes]) => {
        it(`${closes ? 'closes' : 'leaves'} open dialogs on a navigation to ${url}`, fakeAsync(() => {
            const closed = openOne();

            void router.navigateByUrl(url);
            tick();

            expect(closed()).toBe(closes);
        }));
    });

    it('closes its dialogs when the screen that provided it goes away', () => {
        const screen = createEnvironmentInjector([provideDialogService()], TestBed.inject(EnvironmentInjector));
        const closed = openOne(screen.get(DialogService));

        screen.destroy();

        expect(closed()).toBe(true);
    });

    it('leaves a panel that does not block the page, such as upload progress, to its own controls', fakeAsync(() => {
        const closed = openOne(dialogs, { modal: false });

        void router.navigateByUrl('/login');
        tick();

        expect(closed()).toBe(false);
    }));

    // PrimeNG 21 passes `closable` through as it is; unset, a dialog had no X and Esc did nothing.
    it('opens a dialog closable, with its X, unless told not to', () => {
        dialogs.open(BlankComponent, { header: 'Closable', modal: true });
        dialogs.open(BlankComponent, { header: 'Locked', modal: true, closable: false });
        TestBed.inject(ApplicationRef).tick();
        const closeButtons = (header: string) => Array.from(document.querySelectorAll('.p-dialog'))
            .filter(dialog => dialog.textContent?.includes(header))
            .flatMap(dialog => Array.from(dialog.querySelectorAll('.p-dialog-close-button'))).length;
        expect(closeButtons('Closable')).toBe(1);
        expect(closeButtons('Locked')).toBe(0);
    });
});
