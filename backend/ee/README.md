# Enterprise features

Everything in this folder is under the Stream Vessel Enterprise License (`LICENSE_ENTERPRISE` at this
repository's root), not the AGPL. Its source is public, but it is not open source.

- **What is here:** a storage provider's dedicated install: its branding and sign-in mode
  (`ProviderFront`), the connections its sign-in makes and the storage keys traded for them, opening a
  bucket from its console, and bridge mode (the token signer, the console sign-in, the user lookup and
  the RustFS integration). And company-wide Zoom and Webex connections, which reach everyone's
  recordings (`CompanyZoom`, `CompanyWebex`).
- **What stays in `src/`:** the `provider.*` settings that `src/` checks at start-up, so that a build
  without this folder refuses them; the errors `src/` itself throws; and the connection row, which such a
  build must refuse to use. Of Zoom and Webex, everything a personal connection needs, the calls to their
  APIs, and what a company connection needs to be refused or deleted.
- **Bridge mode's settings** beside `provider.bridge.enabled` are `BridgeSettings`, and what only a
  provider's install refuses is answered by `FederatedRefusalAdvice`. `docs/` here has the design notes.
- **How it is built:** `build.gradle` adds `ee/src` to the server's own source sets. Everything is under
  `com.streamvessel.be.ee`, so an import shows when code is Enterprise; below that the packages follow
  `src/`. The server builds, passes its tests and runs with this folder deleted.
- **The rule:** nothing in `src/` uses a class from here. `src/` declares an interface and this folder
  implements it (`BridgeSettingsCheck`, `FederatedKeySource`, `ProviderFront`,
  `ConsoleSessionFingerprint`, `CompanyZoom`, `CompanyWebex`).
- **The switch:** every bean here is built only while `app.enterprise.enabled`
  (`APP_ENTERPRISE_ENABLED`) is on: `@ConditionalOnEnterprise`, or `@ConditionalOnBridgeMode`, which
  includes it. The signing key's entity and repository are the exception.
