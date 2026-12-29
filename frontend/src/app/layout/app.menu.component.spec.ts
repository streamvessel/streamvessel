import type { Mock, MockedObject } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { AppMenuComponent } from './app.menu.component';
import { LayoutService } from './service/app.layout.service';
import { MENU_ITEMS } from '../extension-points/extension-points';
import { AnalyticsService } from '../service/analytics.service';
import { FeaturesService } from '../service/features.service';
import { KeyValueStorage } from '../service/runtime/key-value-storage';
import { FakeKeyValueStorage } from '../service/runtime/testing/fake-key-value-storage';
import { environment } from '../../environments/environment';
import { AuthService } from '../service/auth.service';
import { ServerConfigStateService } from '../service/server-config/server-config-state.service';
import { configServing, dedicatedInstall } from '../service/server-config/server-features.testing';
import { spyObj } from '../../testing/spy-obj';

interface MenuItem {
    label: string;
    icon?: string;
    url?: string;
    target?: string;
    visible?: boolean;
    disabled?: boolean;
    routerLink?: string[];
    command?: (e: {
        originalEvent: Event;
    }) => void;
    items?: MenuItem[];
}

describe('AppMenuComponent — Help & feedback section', () => {
    let component: AppMenuComponent;
    let contributed: MenuItem[];
    let originalTarget: string;

    beforeEach(() => {
        originalTarget = environment.target;
        environment.target = 'extension';
        contributed = [{ label: 'Contributed row' }];

        TestBed.configureTestingModule({
            providers: [
                AppMenuComponent,
                { provide: LayoutService, useValue: { menuOpened$: new Subject<void>() } },
                { provide: MENU_ITEMS, multi: true, useValue: { section: 'help', items: () => contributed } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown']) },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: FeaturesService, useValue: { isEnabled: (flag: string) => flag === 'DISABLE_LOGIN' } },
                { provide: AuthService, useValue: { signedIn$: new BehaviorSubject(true) } }
            ]
        });
        component = TestBed.inject(AppMenuComponent);
        component.ngOnInit();
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    function section(label: string): MenuItem | undefined {
        return (component.model as MenuItem[]).find(m => m.label === label);
    }
    function item(sectionLabel: string, itemLabel: string): MenuItem | undefined {
        return section(sectionLabel)?.items?.find(i => i.label === itemLabel);
    }

    it('adds the Help & feedback section on a packaged app', () => {
        expect(section('Help & feedback')).toBeDefined();
    });

    it('puts contributed rows ahead of its own', () => {
        expect(section('Help & feedback')!.items!.map(i => i.label))
            .toEqual(['Contributed row', 'Privacy policy']);
    });

    it('asks the contributor again on every rebuild', () => {
        contributed = [{ label: 'Later row' }];
        component.ngOnInit();

        expect(item('Help & feedback', 'Later row')).toBeDefined();
    });

    it('Privacy policy is a static external link', () => {
        const privacy = item('Help & feedback', 'Privacy policy')!;
        expect(privacy.url).toBe('https://streamvessel.com/privacy');
        expect(privacy.target).toBe('_blank');
        expect(privacy.command).toBeUndefined();
        expect(privacy.visible).toBe(true);
    });

    it('hides Privacy policy where the build links to none', () => {
        const original = environment.legal.privacyUrl;
        environment.legal.privacyUrl = '';
        try {
            component.ngOnInit();
            expect(item('Help & feedback', 'Privacy policy')!.visible).toBe(false);
        }
        finally {
            environment.legal.privacyUrl = original;
        }
    });

    it('does not add the Help & feedback section in non-extension builds', () => {
        environment.target = 'web';
        component.ngOnInit();
        expect(section('Help & feedback')).toBeUndefined();
    });
});

let menuOpened$: Subject<void>;

function build(target: string, sharingOn: boolean, signedIn$: Observable<boolean> = new BehaviorSubject(true), loginOff = false, maintenanceOn = false, extraFlags: string[] = []): AppMenuComponent {
    menuOpened$ = new Subject<void>();
    environment.target = target;
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
        providers: [
            AppMenuComponent,
            { provide: LayoutService, useValue: { menuOpened$ } },
            { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown', 'trackSignInPromptClicked']) },
            { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
            { provide: FeaturesService,
                useValue: { isEnabled: (flag: string) => (flag === 'CONNECTION_SHARING' && sharingOn) || (flag === 'DISABLE_LOGIN' && loginOff)
                        || (flag === 'MAINTENANCE' && maintenanceOn) || flag === 'MCP' || extraFlags.includes(flag) } },
            { provide: AuthService, useValue: { signedIn$, saveLoginSource: vi.fn() } }
        ]
    });
    const component = TestBed.inject(AppMenuComponent);
    component.ngOnInit();
    return component;
}

describe('AppMenuComponent — S3 section', () => {
    let originalTarget: string;

    function s3Labels(component: AppMenuComponent): string[] {
        const s3 = (component.model as MenuItem[]).find(m => m.label === 'Storage');
        return (s3?.items ?? []).map(i => i.label);
    }

    beforeEach(() => {
        originalTarget = environment.target;
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    it('offers Shared access on the web when the sharing flag is on', () => {
        expect(s3Labels(build('web', true))).toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log', 'Shared access']);
    });

    it('hides Shared access when the sharing flag is off', () => {
        expect(s3Labels(build('web', false))).toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log']);
    });

    it('offers Shared access in the extension once signed in', () => {
        expect(s3Labels(build('extension', true))).toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log', 'Shared access']);
    });

    // The page itself asks a signed-out user to sign in or create an account.
    it('offers Shared access in the extension while signed out too', () => {
        expect(s3Labels(build('extension', true, new BehaviorSubject(false))))
            .toEqual(['Connections', 'Explorer', 'AI apps', 'Shared access']);
    });

    it('hides Shared access on desktop even with the flag on', () => {
        expect(s3Labels(build('desktop', true))).toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log']);
    });

    it('offers Maintenance after Explorer when the flag is on', () => {
        expect(s3Labels(build('extension', false, new BehaviorSubject(true), false, true)))
            .toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log', 'Maintenance']);
    });

    it('hides Maintenance when the flag is off', () => {
        expect(s3Labels(build('extension', false))).toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log']);
    });

    it('offers Automations after Public links on the web, signed in, with the flag on', () => {
        expect(s3Labels(build('web', false, new BehaviorSubject(true), false, false, ['PUBLIC_LINKS', 'AUTOMATIONS'])))
            .toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log', 'Public links', 'Automations']);
    });

    it('hides Automations with the flag off', () => {
        expect(s3Labels(build('web', false, new BehaviorSubject(true), false, false, ['PUBLIC_LINKS'])))
            .toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log', 'Public links']);
    });

    // The backend refuses the extension's token, and desktop has no backend.
    it('hides Automations in the extension and on desktop even with the flag on', () => {
        expect(s3Labels(build('extension', false, new BehaviorSubject(true), false, false, ['AUTOMATIONS'])))
            .toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log']);
        expect(s3Labels(build('desktop', false, new BehaviorSubject(true), false, false, ['AUTOMATIONS'])))
            .toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log']);
    });
});

describe('AppMenuComponent — Account section', () => {

    let signedIn$: BehaviorSubject<boolean>;
    let component: AppMenuComponent;
    let originalTarget: string;

    function account(): MenuItem | undefined {
        return (component.model as MenuItem[]).find(m => m.label === 'Account');
    }

    function accountRows(): (string | string[])[][] {
        return (account()!.items ?? []).map(i => [i.label, i.routerLink]);
    }

    function accountItem(itemLabel: string): MenuItem | undefined {
        return account()?.items?.find(i => i.label === itemLabel);
    }

    beforeEach(() => {
        originalTarget = environment.target;
        environment.target = 'extension';
        signedIn$ = new BehaviorSubject<boolean>(false);

        component = build('extension', false, signedIn$);
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    it('offers a way in while signed out, next to the feature that needs one', () => {
        expect(accountRows()).toEqual([
            ['Sign in or sign up', ['/login']],
        ]);
    });

    it('lists the AI apps page right after Explorer, where it is found', () => {
        const s3 = (component.model as MenuItem[]).find(m => m.label === 'Storage');

        expect((s3!.items ?? []).slice(0, 3).map(i => [i.label, i.routerLink]))
            .toEqual([['Connections', ['s3-connections']], ['Explorer', ['s3-explorer']], ['AI apps', ['mcp']]]);
    });

    it('swaps the first row for the profile once signed in', () => {
        signedIn$.next(true);

        expect(accountRows()).toEqual([
            ['My profile', ['my-profile']],
        ]);
    });

    it('follows the change rather than the state it was built with', () => {
        signedIn$.next(true);
        expect(accountRows()[0][0]).toBe('My profile');

        signedIn$.next(false);

        expect(accountRows()[0][0]).toBe('Sign in or sign up');
    });

    it('sits between the storage and the help sections', () => {
        expect((component.model as MenuItem[]).map(m => m.label))
            .toEqual(['Storage', 'Account', 'Help & feedback']);
    });

    it('reports the menu prompt shown when the menu opens while signed out', () => {
        const analytics = TestBed.inject(AnalyticsService) as MockedObject<AnalyticsService>;

        menuOpened$.next();

        expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(1);

        expect(analytics.trackSignInPromptShown).toHaveBeenCalledWith('menu');
    });

    // The menu is an overlay: building it puts nothing on screen.
    it('does not report the prompt before the menu opens', () => {
        const analytics = TestBed.inject(AnalyticsService) as MockedObject<AnalyticsService>;

        expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
    });

    it('reports each opening as an impression of its own', () => {
        const analytics = TestBed.inject(AnalyticsService) as MockedObject<AnalyticsService>;

        menuOpened$.next();
        menuOpened$.next();

        expect(analytics.trackSignInPromptShown).toHaveBeenCalledTimes(2);
    });

    it('does not report the prompt when the menu opens signed in', () => {
        const analytics = TestBed.inject(AnalyticsService) as MockedObject<AnalyticsService>;
        signedIn$.next(true);

        menuOpened$.next();

        expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
    });

    // The row on screen then is the seed's; a signed-in user's answer may be on its way.
    it('does not report the prompt before the sign-in answer arrives', () => {
        component = build('extension', false, new Subject<boolean>());
        const analytics = TestBed.inject(AnalyticsService) as MockedObject<AnalyticsService>;

        menuOpened$.next();

        expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
    });

    it('records the click and remembers the source for the /login page that follows', () => {
        const analytics = TestBed.inject(AnalyticsService) as MockedObject<AnalyticsService>;
        const auth = TestBed.inject(AuthService) as unknown as {
            saveLoginSource: Mock;
        };

        accountItem('Sign in or sign up')!.command!({ originalEvent: new Event('click') });

        expect(analytics.trackSignInPromptClicked).toHaveBeenCalledWith('menu');
        expect(auth.saveLoginSource).toHaveBeenCalledWith('menu');
    });

    it('never reports the row visible on the web, where signed out means the login page', () => {
        const webSignedIn$ = new BehaviorSubject<boolean>(false);
        component = build('web', false, webSignedIn$);
        const analytics = TestBed.inject(AnalyticsService) as MockedObject<AnalyticsService>;

        menuOpened$.next();

        expect(analytics.trackSignInPromptShown).not.toHaveBeenCalled();
    });

    it('says nothing about accounts on the web, where signed out means the login page', () => {
        // The only sidebar a signed-out web visitor sees is the one beside the login form,
        // where a Sign in row points at the page they are on and the MCP page cannot open.
        component = build('web', false, new BehaviorSubject<boolean>(false));

        expect(account()).toBeUndefined();
    });

    it('offers no account at all where this build ships without login', () => {
        component = build('extension', false, signedIn$, true);

        expect(account()).toBeUndefined();
    });

    it('shows the rest of the menu before the sign-in answer arrives', () => {
        // On web the answer costs a backend round trip. Waiting for it would leave the whole
        // sidebar — Connections and Explorer included — empty until the backend replies.
        component = build('extension', false, new Subject<boolean>());

        expect((component.model as MenuItem[]).map(m => m.label))
            .toEqual(['Storage', 'Account', 'Help & feedback']);
    });
});

describe('AppMenuComponent — what the server serves', () => {
    let component: AppMenuComponent;
    let state: ServerConfigStateService;
    let originalTarget: string;

    const flags: Record<string, string> = {
        MCP: 'on', LOG_AGENTS: 'on', CONNECTION_SHARING: 'on', PUBLIC_LINKS: 'on', AUTOMATIONS: 'coming-soon', MAINTENANCE: 'on',
    };

    beforeEach(() => {
        originalTarget = environment.target;
        environment.target = 'web';
        TestBed.configureTestingModule({
            providers: [
                AppMenuComponent,
                { provide: LayoutService, useValue: { menuOpened$: new Subject<void>() } },
                { provide: AnalyticsService, useValue: spyObj<AnalyticsService>('AnalyticsService', ['trackSignInPromptShown']) },
                { provide: KeyValueStorage, useValue: new FakeKeyValueStorage() },
                { provide: FeaturesService, useValue: {
                        isEnabled: (flag: string) => flags[flag] === 'on',
                        state: (flag: string) => flags[flag] ?? 'off',
                    } },
                { provide: AuthService, useValue: { signedIn$: new BehaviorSubject(true) } }
            ]
        });
        state = TestBed.inject(ServerConfigStateService);
        component = TestBed.inject(AppMenuComponent);
        component.ngOnInit();
    });

    afterEach(() => {
        environment.target = originalTarget;
    });

    const s3 = () => (component.model as MenuItem[]).find(m => m.label === 'Storage')!.items!;
    const labels = () => s3().filter(i => !(i as any).comingSoon).map(i => i.label);

    it('shows what the build offers while the server has not answered, Log agents on a page of their own', () => {
        expect(labels()).toEqual(['Connections', 'Explorer', 'AI apps', 'Activity log', 'Log agents', 'Maintenance',
            'Shared access', 'Public links']);
    });

    it('shows a coming-soon feature as a disabled entry, linking nowhere', () => {
        const automations = s3().find(i => i.label === 'Automations') as any;
        expect(automations.comingSoon).toBe(true);
        expect(automations.routerLink).toBeUndefined();
    });

    it('rebuilds without what the server switches off', () => {
        state.set(configServing({ sharing: true, publicLinks: true, mcp: false, logIngest: false, automations: false, maintenance: false }));

        expect(labels()).toEqual(['Connections', 'Explorer', 'Shared access', 'Public links']);
        expect(s3().some(i => i.label === 'Automations')).toBe(false);
    });

    it('offers My profile on the shared install', () => {
        state.set(configServing({}));

        expect((component.model as MenuItem[]).find(m => m.label === 'Account')?.items?.map(i => i.label))
            .toEqual(['My profile']);
    });

    it('has no Account section on a provider\'s install, which has no profile page', () => {
        state.set(dedicatedInstall());

        expect((component.model as MenuItem[]).some(m => m.label === 'Account')).toBe(false);
    });

    it('keeps a coming-soon entry on a server that serves the feature', () => {
        state.set(configServing({ automations: true }));

        expect((s3().find(i => i.label === 'Automations') as any)?.comingSoon).toBe(true);
    });
});
