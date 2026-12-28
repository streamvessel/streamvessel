import { APP_BOOTSTRAP_LISTENER, APP_INITIALIZER, importProvidersFrom, NgModule, provideZoneChangeDetection } from '@angular/core';
import { startAppMenu } from './service/app-menu-start';
import { HashLocationStrategy, LocationStrategy, PathLocationStrategy } from '@angular/common';
import { AppComponent } from './app.component';
import { ColorSchemeService } from './service/color-scheme.service';
import { AppRoutingModule } from './app-routing.module';
import { AppLayoutModule } from './layout/app.layout.module';
import { NotfoundComponent } from './notfound/notfound.component';
import { HTTP_INTERCEPTORS, HttpClient, HttpClientModule } from "@angular/common/http";
import { NotAuthorizedInterceptor } from "./interceptors/not-authorized.interceptor";
import { RoutingService } from "./service/routing.service";
import { catchError, Observable, of } from "rxjs";
import { AuthService } from "./service/auth.service";
import { MonacoEditorModule } from "ngx-monaco-editor-v2";
import { defineMonacoThemes } from "./service/monaco-theme";
import { installMonacoWorkers } from "./service/monaco-workers/monaco-workers";
import { quietLanguageChecks } from "./service/monaco-workers/language-checks";
import { ButtonModule } from "primeng/button";
import { RippleModule } from "primeng/ripple";
import { StyleClassModule } from "primeng/styleclass";
import { MarkdownModule } from "ngx-markdown";
import { CsrfInterceptor } from "./interceptors/csrf.interceptor";
import { AuthTokenInterceptor } from "./interceptors/auth-token.interceptor";
import { RetryInterceptor } from "./interceptors/retry-interceptor.service";
import { BackendAccessInterceptor } from "./interceptors/backend-access.interceptor";
import { FeaturesService } from "./service/features.service";
import { MessageService } from "primeng/api";
import { providePrimeNG } from "primeng/config";
import { primeNgConfig } from "./service/primeng-theme";
import { ToastModule } from "primeng/toast";
import { provideDialogService } from "./service/app-dialog.service";
import { MessageModule } from "primeng/message";
import { AppMessagesService } from "./service/app-messages.service";
import { AnalyticsService } from './service/analytics.service';
import { CloudModule } from './cloud/cloud.module';
import { EDITION_MODULES } from './editions';
import { RuntimeModule } from './service/runtime/runtime.module.web';
import { KeyValueStorage } from './service/runtime/key-value-storage';
import { HostGrantPrompter } from './sv/storage-manager/service/host-grant-prompter';
import { DialogHostGrantPrompter } from './sv/storage-manager/component/host-access-prompt/dialog-host-grant-prompter';
import { AuthTokenService } from './service/auth-token.service';
import { HostPermissions } from './service/runtime/host-permissions';
import { backendBase, backendOriginPattern } from './service/backend-url';
import { ServerAddressService } from './service/server-address.service';
import { noRetry } from './interceptors/http-context-tokens';
import { usesClientToken } from './service/client-token';
import { loginAvailable } from './service/login-availability';
import { packagedApp } from './service/target';
import { ServerConfigLoader } from './service/server-config/server-config-loader.service';
import { ServerUnreachableComponent } from './server-unreachable/server-unreachable.component';
import { BrandingService } from './service/server-config/branding.service';

function getCsrfToken(httpClient: HttpClient): () => Observable<any> {
    return () => httpClient.get(backendBase() + '/csrf').pipe(catchError(() => of(null)));
}

export function conditionalCsrfInitializer(featuresService: FeaturesService, http: HttpClient): () => Observable<any> {
    if (!featuresService.isEnabled("DISABLE_CSRF")) {
        return getCsrfToken(http);
    }
    return () => of();
}

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * Reports a flag `background.js` left for the next app start, then clears it. A flag that
 * `send` cannot use is cleared too, or every start would read it again.
 */
function forwardPendingFlag<T>(
    storage: KeyValueStorage,
    key: string,
    send: (pending: T) => void
): () => Promise<void> {
    return async () => {
        try {
            const pending = await storage.get<T>(key);
            if (!pending) return;
            await storage.remove(key);
            send(pending);
        } catch {
            // silently ignore storage errors — preserves the prior lastError-swallowing behavior.
        }
    };
}

export function forwardPendingExtensionInstalled(analytics: AnalyticsService, storage: KeyValueStorage) {
    return forwardPendingFlag<{ version?: unknown }>(storage, 'extension_installed_pending', p => {
        if (nonEmpty(p.version)) analytics.trackExtensionInstalled(p.version);
    });
}

/** Any extension update, background or "Update now"; two before the next start arrive as one. */
export function forwardPendingExtensionUpdated(analytics: AnalyticsService, storage: KeyValueStorage) {
    return forwardPendingFlag<{ from?: unknown; to?: unknown }>(storage, 'extension_updated_pending', p => {
        if (nonEmpty(p.from) && nonEmpty(p.to)) analytics.trackExtensionUpdated(p.from, p.to);
    });
}

/**
 * Optimistic startup: a stored token shows signed-in immediately, and one
 * background GET /be/auth reconciles a token revoked elsewhere (the interceptor
 * clears it on the 401). Never awaited — an offline cold start is normal and
 * must not delay bootstrap — and never toasted, for the same reason.
 *
 * The grant is checked with `contains`, never `ensureOrigins`: a user who
 * revoked it must not meet a permission dialog at app start.
 */
export function hydrateClientToken(
    tokens: AuthTokenService,
    http: HttpClient,
    features: FeaturesService,
    permissions: HostPermissions,
    server: Pick<ServerAddressService, 'hydrate'>,
) {
    return async () => {
        if (!loginAvailable(features) || !usesClientToken()) {
            return;
        }
        await Promise.all([server.hydrate(), tokens.hydrate()]);
        if (!tokens.token) {
            return;
        }
        void permissions.contains([backendOriginPattern()]).then(granted => {
            if (!granted) return;
            http.get(backendBase() + '/auth', noRetry()).subscribe({ next: () => {}, error: () => {} });
        });
    };
}

@NgModule({
    declarations: [
        AppComponent, NotfoundComponent, ServerUnreachableComponent
    ],
    imports: [
        AppRoutingModule,
        AppLayoutModule,
        HttpClientModule,
        // Workers first: Monaco starts one as soon as an editor needs it (monaco-workers.ts).
        MonacoEditorModule.forRoot({ onMonacoLoad: () => { installMonacoWorkers(); quietLanguageChecks(); defineMonacoThemes(); } }),
        ButtonModule,
        RippleModule,
        StyleClassModule,
        MarkdownModule.forRoot(),
        ToastModule,
        MessageModule,
        RuntimeModule,
        CloudModule,
        EDITION_MODULES
    ],
    providers: [
        // Angular 21 starts zoneless unless told otherwise; this app runs on zone.js.
        provideZoneChangeDetection(),
        providePrimeNG(primeNgConfig),
        importProvidersFrom(HttpClientModule),
        {
            provide: APP_INITIALIZER,
            useFactory: conditionalCsrfInitializer,
            deps: [FeaturesService, HttpClient],
            multi: true,
        },
        {
            provide: APP_INITIALIZER,
            useFactory: forwardPendingExtensionInstalled,
            deps: [AnalyticsService, KeyValueStorage],
            multi: true
        },
        {
            provide: APP_INITIALIZER,
            useFactory: forwardPendingExtensionUpdated,
            deps: [AnalyticsService, KeyValueStorage],
            multi: true
        },
        {
            provide: APP_INITIALIZER,
            useFactory: hydrateClientToken,
            deps: [AuthTokenService, HttpClient, FeaturesService, HostPermissions, ServerAddressService],
            multi: true,
        },
        {
            // Before the first render, so a dark page never flashes light (or the other way).
            provide: APP_INITIALIZER,
            useFactory: (scheme: ColorSchemeService) => () => scheme.hydrate(),
            deps: [ColorSchemeService],
            multi: true,
        },
        {
            // The web app waits for the server's answer (or a kept one); a packaged app asks only
            // while signed in. docs/feature-flags.md.
            provide: APP_INITIALIZER,
            useFactory: (loader: ServerConfigLoader) => () => loader.start(),
            deps: [ServerConfigLoader],
            multi: true,
        },
        {
            // A provider's dedicated install: its colours and name, as the server's answer arrives.
            provide: APP_INITIALIZER,
            useFactory: (branding: BrandingService) => () => branding.start(),
            deps: [BrandingService],
            multi: true,
        },
        {
            // Before the first route renders, so every backend URL already names the user's server.
            provide: APP_INITIALIZER,
            useFactory: (server: ServerAddressService) => () => server.hydrate(),
            deps: [ServerAddressService],
            multi: true,
        },
        {
            // The desktop menu bar, whole from the first screen and once it is drawn; nothing elsewhere.
            provide: APP_BOOTSTRAP_LISTENER,
            useFactory: startAppMenu,
            multi: true,
        },
        /*{
            provide: APP_INITIALIZER,
            useFactory: redirectAfterLogin,
            deps: [AuthService, ActivatedRoute],
            multi: true,
        },*/
        /*importProvidersFrom(HttpClientXsrfModule),*/
        { provide: LocationStrategy, useClass: packagedApp() ? HashLocationStrategy : PathLocationStrategy },
        { provide: HTTP_INTERCEPTORS, useClass: NotAuthorizedInterceptor, multi: true },
        { provide: HTTP_INTERCEPTORS, useClass: CsrfInterceptor, multi: true },
        { provide: HTTP_INTERCEPTORS, useClass: AuthTokenInterceptor, multi: true },
        { provide: HTTP_INTERCEPTORS, useClass: RetryInterceptor, multi: true },
        // Last is innermost: it sees a blocked answer before the retry above spends half a
        // minute on it. What it throws does pass through that retry, which gives up on it.
        { provide: HTTP_INTERCEPTORS, useClass: BackendAccessInterceptor, multi: true },
        AuthService, RoutingService, MessageService, AppMessagesService,
        // Both bindings serve one chain: HostAccessService → HostGrantPrompter →
        // DialogHostGrantPrompter → DialogService. Both must be at root, not in
        // SvModule — see the comment on HostAccessService. Components that provide
        // their own DialogService (e.g. S3ConnectionsComponent) still shadow this
        // instance.
        provideDialogService(),
        { provide: HostGrantPrompter, useClass: DialogHostGrantPrompter },
    ],
    bootstrap: [AppComponent]
})
export class AppModule {
}
