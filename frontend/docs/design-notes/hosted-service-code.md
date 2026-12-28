# The hosted service's own code

What only the hosted service builds in, and the seams it reaches the app through.

## `src/app/cloud/`

**`src/app/cloud/` is what only the hosted service builds in.** It is the folder a private overlay later replaces by copying over it, so `AppModule` imports `CloudModule` (`cloud/cloud.module.ts`) and **nothing else under `cloud/` is imported from outside it**; the code inside may import public code freely. A public seam is a `providedIn: 'root'` class whose default does nothing, which `CloudModule` rebinds. It holds GA4 and the engagement prompts. For GA4, `AnalyticsService` (public, every call site) sends through `AnalyticsSink` (`service/analytics-sink.ts`), and `CloudModule` imports `NgGa4Module`, binds `Ga4AnalyticsSink` and puts `RedactingGa4Service` (`cloud/analytics/`) in place of `NgGa4Service`. An overlay's sink `implements AnalyticsSink`, never `extends` it, so a method it misses fails the build instead of falling back to the no-op. Do not import `@stream-vessel/ng-ga4` outside `cloud/`.

## Shell extension points

**Shell extension points** (`extension-points/`): `SHELL_BANNERS`, `TOPBAR_ITEMS`, `MENU_ITEMS` (rows per sidebar section), `PUBLIC_LINK_PANELS` (a public link's page, read through `PublicLinkVisit`) are empty unless something provides them, and the shell renders nothing for an empty one. `ActivationEvents` is a root service the shell always emits on (`first-bucket-listed`), whether or not anything listens. Startup work is a contributed `APP_INITIALIZER`, not a point of its own. `CloudModule` is the only provider of these; the `no-restricted-syntax` rule in `.eslintrc.json` enforces the import boundary above. Two more points, `CONSOLE_SIGN_IN_PAGE` and `SIGNED_IN_PAGES`, are the Enterprise code's (`src/app/ee/docs/dedicated-install.md`). A banner claims `BannerSlot` while it is up, which is what offsets the layout.

## The welcome flow

**Welcome flow**: the first-run page's wording, the steps before it and whether it offers sign-in come from the `WELCOME_FLOW` token (`service/welcome-flow.ts`), whose default is today's flow. A build changes them by providing the token; the page keeps the behaviour behind each call to action.
