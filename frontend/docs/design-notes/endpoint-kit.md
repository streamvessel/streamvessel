# `@stream-vessel/s3-endpoint-kit`

The package that parses endpoints and names providers.

Endpoint parsing, provider detection and bucket-in-endpoint correction live in
`packages/s3-endpoint-kit/` — a plain-TypeScript, zero-dependency package (no `ng-packagr`)
consumed through a `tsconfig` `paths` alias that points at **source**, so there is no build step
and no `postinstall`.

`pnpm run check:kit` type-checks the package against its own tsconfig, which declares no
`chrome`/`node`/`vitest` types. That is what proves the zero-dependency claim — the app build
cannot, because it would happily compile a stray framework import. **Do not add a dependency, an
Angular import, or a `chrome.*` reference to this package.**

**Spec discovery and spec type-checking are separate mechanisms, and both need wiring.** The unit-test
builder globs its own `test.options.include` in `angular.json` with `cwd: <sourceRoot>` (`src/`) —
it never reads `tsconfig.spec.json` for discovery. That is why the array there is
`["**/*.spec.ts", "../packages/*/src/**/*.spec.ts"]`: supplying it overrides the builder's
`['**/*.spec.ts']` default (so that entry must be restated), and the `../` prefix is what escapes
`sourceRoot`. `tsconfig.spec.json`'s `packages/*/src/**/*.spec.ts` entry is for type-checking only.
Getting only the tsconfig half **silently drops the package's tests** — the suite still reports
passing, just at a lower count. Also note the builder's schema rejects unknown properties, so you
cannot document this with a sibling `"comment-*"` key in `angular.json`.

**Adding a storage provider** is four edits in `packages/s3-endpoint-kit/src/providers.ts` — see
"Adding a provider" in that package's README. Two are build errors if you skip them, one is a spec
failure, and the fourth (the hand-ordered `PROVIDER_TEMPLATES` array) is caught by nothing for a
host-less provider.

App-side counterparts that deliberately did *not* move: `bucketPathValidator`
(`sv/common/validators/`) is intentionally more permissive than the package's
`isConfidentBucketName`, and `isConnectivityError` (`sv/storage-manager/common/connectivity-error.ts`) matches on
`HostNameError`, a name `S3LocalService` invents.
