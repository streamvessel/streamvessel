# Finding the signed-in user — design notes

How a request finds its account, and how a sign-in from an identity provider (a login service, or
a storage provider's console) finds one.

## Rules that are load-bearing

- **Requests find the account by the user id the session carries**, never by email
  (`SignedInUser.idOf`, `UserService#findSignedIn`). Every sign-in binds a
  `UserSessionAuthentication` with `bindTo`: Google/GitHub, the email code, and identity providers
  (`ofProviderIdentity`). The client token already carries its id.
- **An id never falls back to an email.** If the account is gone, the sign-in fails. An
  authentication without an id falls back to its verified email: a session from before ids were
  stored, or a Google/GitHub sign-in whose account lookup failed after Spring saved the session.
  Those sessions last while they keep being used (14 days idle, and they survive redeploys).
- **An identity-provider sign-in finds its account by `(issuer, subject)` in `user_identities`,
  never by email** (`UserIdentityService#findOrRegister`). A provider's email is whatever its admin
  typed, so matching on it could reach someone else's account. The first sign-in creates an
  account with **no email**.
- **A nameless account is named after the subject** (in bridge mode, the RustFS username) at
  sign-in. A name the user typed is kept.
- **Identity-provider sign-ins skip `VerifiedEmailUserService` and `PrincipalEmail`.**
  `PrincipalEmail` is empty for them. Google and GitHub accounts are still keyed by verified email.
- **`UserSessionAuthentication` looks like the sign-in it wraps.** Name, principal, authorities and
  details come from the original sign-in, so MCP OAuth grants, `PrincipalFingerprint` and OAuth2
  client lookups see no change. An identity-provider session is named `user:<id>`, which no
  Google or GitHub id (digits) or email (has `@`) can equal.
- **Check "is anyone signed in" with `SignedInUser.isSignedIn`**, not `PrincipalEmail`, which
  reads a user with no email as signed out.
- **An MCP token never resolves through `findSignedIn`.** Its routes load the user through
  `WebhookCallers`, which checks the automations permission first.
- **A user with no email is never a share recipient.** `Emails.normalize(null)` is `""`, which
  would match every account with no email. Match users against shares with `Emails.normalized`,
  which is empty when there is no email. Code that reads an owner's email must accept null.
- **Deleting a `user_identities` row retires the identity.** Its next sign-in gets a new account;
  the old account keeps its data but nobody can reach it.

## Schema (V049)

`users.email` is nullable. `uq_users_email` stays; PostgreSQL treats NULLs as distinct.

`user_identities(id, issuer, subject, user_id, created_at)`: unique on `(issuer, subject)`, indexed
on `user_id`, no foreign key. `issuer` is the identity provider, e.g. an OIDC issuer URL. `subject`
is the provider's id for the user, compared exactly, e.g. a token's `sub`.

`findOrRegister` creates the account and the identity in one transaction. When two first sign-ins
race, the unique constraint picks one; the other rolls back and uses the winner's account. It must
not run inside a caller's transaction (`Propagation.NEVER`). An identity whose account is gone is
deleted and gets a new account. An issuer over 512 characters or a subject over 255 is refused.

Rolling back to a build without `UserSessionAuthentication` signs out everyone who signed in after
the deploy, because the session store drops attributes it cannot read. During a rolling deploy, old
instances answer 401 to those sessions.

## Open question: a deleted and recreated username

If a provider names users only by a reusable username, deleting `carol` and creating a new `carol`
signs the new person in to the old account and its jobs.

1. Prefer a permanent user id as `subject`, and keep the username for display.
2. Otherwise, a scheduled check deletes the identity row and stops the account's jobs when the user
   is gone. The sign-in runs the same check, to catch a username recreated between two checks.

RustFS has no permanent user id (`ee/docs/design-notes/provider-lookup.md`), so bridge mode takes option 2: the
subject is the RustFS username, and `GoneUserReport` reports identities whose user is gone.

## A user with no email, feature by feature

| Feature | With no email |
|---|---|
| Sign-in | Identity provider only. Email codes go to an address, so they never reach this account. |
| Sharing, as recipient | Nobody can share with them. Received and pending lists are empty; accept and decline answer 404. |
| Sharing, as owner | 409 `Sharing needs an email address on your account`: recipients know the owner only by email. |
| Share notifications | None sent to them or by them. |
| Public links, as owner | Unchanged. A visitor who adds their folder link sees no owner email. |
| Public links, as visitor | Viewing is unchanged. Adding a folder link (`POST /api/public-links/added`) answers 409 `email_required`. |
| Connection reports | Unchanged: the contact email comes from the form. |
| MCP trusted redirect URIs | Recorded in the activity log, not emailed. |
| Extension sign-in (`/auth/token/*`) | Email codes can't reach the account. A token issued another way answers `user: {}`. |
| Account settings (`GET /api/settings/account`) | `email` is null. |
