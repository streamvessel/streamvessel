# Federated connections — design notes

A federated connection (`s3_connections.credential_mode = 'federated'`) is an S3 connection that
stores no keys: they are traded for its user at a storage provider. Making one, trading its keys and
opening a bucket from the provider's console are Enterprise features
(`ee/docs/design-notes/federated-connections.md`). This note is what the server does with such a row
whether or not it has that code. Every connection the user typed keeps `credential_mode = 'stored-key'`.

## Rules that are load-bearing

**The row**

- It is `Connector.S3` with `CredentialMode.FEDERATED`, never a new `Connector`. Every S3 path
  (`ConnectorGuard`, the transfer worker, automations, the recordings archive, log ingest, public
  links, MCP, the exposure check) must keep accepting it.
- One per user and identity provider: `(user_id, identity_issuer)`, unique among federated rows
  (`uq_s3_connections_federated`, V050), and a federated row always names its issuer.
- No access key, secret or salt is stored.
- `POST /api/s3/connections` cannot make one: the DTO's `credentialMode` is read-only, and a
  created row is always `stored-key`. Clients read it to show the connection as locked.

**Locked**

- The user cannot edit (`PUT`), test (`?checkConnection=true` with its id) or delete it: a **403**
  with `errorCode: FederatedConnectionLocked`. Only the provider changes it.

**CORS**

- `CorsService` never runs on it. The provider sets CORS for the web app's origins (RustFS:
  `RUSTFS_CORS_ALLOWED_ORIGINS`); without that, every federated connection would report `FAILED`.
- Every CORS answer on it is `PROVIDER_MANAGED` (all-buckets `POST /{id}/cors` answers `[]`), which
  counts as working.

**Keys**

- `S3ClientProvider` and logout reach the keys through `FederatedKeySource`, which `ee/` implements.
  Every federated connection on an endpoint leases one shared client that holds no keys and throws if
  asked; `UserKeySigning` puts the user's own on every request and every link, before the region
  correction wraps it, so the correction's own calls carry them too.
- With no source (no `ee/`, the Enterprise features off, or no bridge mode), every request on it is
  refused with a 503 `FederatedKeysUnavailable`, and so is a path that asks `ConnectionSecrets` for
  its secret. MCP: a tool error saying retrying will not help; log ingest: 503
  `connection_keys_unavailable`; an automation's check records the code as its error.
- Code that records why keys could not be had catches `FederatedKeysException` and reads its
  `errorCode()`, whichever code threw it.
