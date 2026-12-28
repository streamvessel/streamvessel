# Lint and template type-checking

The import boundaries lint enforces, and what the template type-checker does and does not catch.

## Lint guardrails

Three `no-restricted-imports` rules in `.eslintrc.json` enforce boundaries the type system cannot:

- **`**/s3-local.service` is banned outside the dispatcher** — `S3LocalService` carries capabilities `S3Service` does not declare and the backend does not implement, so injecting it directly makes a feature extension-only with nothing to say so. When a capability genuinely cannot be served on a target, the answer is *not* to inject the concrete and *not* to leave the method off the contract: declare it on `S3Service` and have the target that cannot serve it return `throwError(() => new UnsupportedOnTarget(op, target))` — see `S3BackendService.copyObject`, which refuses a cross-connection copy, and `service/dto/unsupported-on-target.ts`. The type system stays honest about the surface, and the refusal arrives as a normal error notification.
- **`primeng/*` is banned under `sv/storage-manager/service/`** — view types in the service layer make persistence and dispatch speak one view's model.
- **The two dispatchers and `s3-client.service` are banned under `app/service/`** — that layer is eager and all three reach the AWS SDK, so a static import puts both SDK clients back in the initial bundle (~112 kB transfer) while every build, test and lint stays green. `RoutingService.routeAfterLogin$` shows the alternative: `import()` resolved through the root `Injector`. Specs are excluded — `after-login-saved-path.spec.ts` must import the dispatcher to stub it.

A fourth boundary, **nothing outside `src/app/cloud/` but `app.module.ts` (and its spec) imports from it**, uses `no-restricted-syntax` (matching the source of every `import`, `import()` and `export … from`) rather than a third restricted-imports name, because its scope overlaps all three blocks above. A build may ship that folder replaced, so a shell import of it is a build that breaks only there. A second block applies the same selector to `e2e/**`, excluding `e2e/cloud/**`, the folder the hosted build replaces along with `src/app/cloud/`. Both match `import`, `import()`, `export … from`, `import x = require()` and `require()`, with a source that has a `cloud` path segment, including the bare folder (`'../cloud'`).

A fifth boundary, **nothing outside `src/app/ee/` but `src/app/editions.ts` imports from it**, is the same selector with an `ee` segment, and `e2e/ee/` has its own. Since eslintrc replaces a rule's options, each folder one rule exempts has a block restating the other rules that still apply to it. What the lint cannot see is an import that reaches `sv/` through other files: `scripts/eager-imports.test.mjs` walks the static imports of `editions.ts` and fails when one adds a file under `sv/` to the first load.

**No files may load each other in a loop**: `scripts/import-cycles.test.mjs` walks the static imports of the app and names the files of any loop. Such files work or throw by which is loaded first, so a full test run can pass where one spec run alone fails. A dialog that uses the service opening it is handed to that service by `SvModule` (`file-actions/dialog-components.ts`), not through `import()`: that fetches a file on the click, so the dialog could open late, over the sign-in page, or not at all.

Each rule's `excludedFiles` list is a **ratchet**, but the two rules sit at different points on it. The **primeng** list is now empty — the rule covers every file under `sv/storage-manager/service/`, specs included, with no exclusions, so any new `primeng/*` import there is a lint error. The **s3-local** list bottomed out in Aug 2026: its first entry is structural rather than debt — `connectors/s3/**`, which holds both the implementation (where `s3-local-connection.service.ts` is a legitimate consumer) and the dispatcher that must import the concrete. The second, `**/*.spec.ts`, is broader than it needs to be: the only spec importing the concrete from outside `connectors/s3/extension/` is `dynamic-s3.service.spec.ts`, so it could still narrow to that one path. Do not add to either list to make a build pass.

Two traps when editing these. First, eslintrc **replaces** a rule's options per rule name rather than merging them, so two overlapping `overrides` blocks sharing one rule name silently disable the earlier one. All three are core `no-restricted-imports` (typescript-eslint deprecated its copy of the rule in 8.64, which the second and third used to dodge exactly this), so a block whose files overlap the s3-local block's `src/app/**/*.ts` restates the s3-local pattern beside its own: the `app/service/` block does, and the service-layer rule is two blocks, one with the primeng pattern alone for the files the s3-local rule exempts (specs, `connectors/s3/`) and one with both for the rest. A fourth rule overlapping any of them restates every pattern that applies to its files, and its probes must show the earlier rules still firing there. Second, verify a rule by making it fail: add a violating import, confirm the error, then revert. A rule that has only ever passed is indistinguishable from one that never applies.

Separately, **`e2e/**/*.ts` extends `plugin:playwright/recommended`**, and `maxWarnings: 0` in `angular.json` is what makes its `warn`-severity rules blocking. Those rules have blind spots that make a clean run weaker evidence than it looks — the page-method ones match by variable name, the test-body ones never see `e2e/helpers/` — so read `e2e/README.md` § Linting before trusting a zero.

`electron/**/*.ts` is linted too, with `no-unused-vars` / `no-misused-promises` everywhere and `no-floating-promises` outside the `node:test` files — see `electron/README.md` § Linting for why that needs two `overrides` blocks and why it runs against the root tsconfig rather than `electron/tsconfig.json`.

## Template type-checking

`strictTemplates` is **on** (`tsconfig.json`, `angularCompilerOptions`) — the only thing that
type-checks template expressions. `@angular-eslint/template` lints template *syntax* only, so before
this flag a binding onto a field that did not exist compiled clean and rendered `undefined`; one change
renamed `StorageDescriptor.bucket` and broke three bindings that way, one of which reached master.

Because `strict` is `false` the null-checking half is inert, so what you get is property-existence
and input-type checking. Its one sharp edge: TypeScript will not narrow a discriminated union
through an **optional chain** while `strictNullChecks` is off.

```html
<div *ngIf="testResult?.mode === 'scoped'">{{ testResult.bucket }}</div>   <!-- NG9, does not narrow -->
<div *ngIf="testResult && testResult.mode === 'scoped'">{{ testResult.bucket }}</div>   <!-- narrows -->
```

Both are identical at runtime, and the two connection dialogs are written the second way on purpose
— "simplifying" either back to `?.` puts the build errors back. Prefer widening the type or
restructuring over `$any()`.

**Two blind spots remain, so do not read a green build as "every binding is checked".** First,
PrimeNG's `PrimeTemplate` declares no `ngTemplateContextGuard`, so every `let-` variable in a
`pTemplate` block is `any` — 12 such blocks under `src/app/sv/`, including the explorer row
templates, where `{{ row.name }}` and `{{ rowData.name }}` would survive a rename exactly as those
bindings did. `@let r = asRow(row);` over a one-line identity method restores checking per block if
a template there starts to matter. Second, `SvModule` sets `CUSTOM_ELEMENTS_SCHEMA`
(`sv.module.ts:248`) across its 44 declarations, which suppresses unknown-element and
unknown-property diagnostics: a dropped `imports[]` entry still degrades `<app-file-list>` to an
empty comment with the build, lint and unit tests green. Binding *expressions* are still checked
there, which is why that rename would have been caught.
