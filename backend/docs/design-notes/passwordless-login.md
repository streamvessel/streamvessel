# Passwordless email login — design notes

Sign-in by magic link or OTP, with no password anywhere.

Flow: `AuthController` (`/auth/otp/*`) → `LoginChallengeService` → `LoginChallengeRepository` +
`LoginCodeMailer` → `EmailSender` (Resend, SMTP or logging, chosen by `app.email.provider` in
`EmailConfiguration`). One `LoginChallengeEntity` row per address carries both the OTP code hash and
the magic-link token hash.

The extension's bearer sign-in delegates to the same rate ceilings — see
`docs/design-notes/client-token-auth.md`.

Rules first — what a change must not break.

## Rules that are load-bearing

- `MagicLinkBuilder` builds every link from `app.front-end.base-url`, **never** the request `Host` —
  a forged `X-Forwarded-Host` would otherwise put an attacker's domain in a victim's login email.
- The OTP endpoints are `permitAll()` but deliberately **not** CSRF-exempt (unlike the
  connection-report endpoint). Exempting them opens login CSRF: an attacker's page planting their own
  authenticated session in the victim's browser.
- Every `LoginChallengeRepository` write is `REQUIRES_NEW`. Precautionary rather than currently
  load-bearing — nothing in the call graph wraps these in a transaction today — which is exactly what
  keeps it safe if something ever does.
- `SmtpEmailSender` in `starttls` mode sets `mail.smtp.starttls.required`, not only `enable`.
  `enable` alone carries on in plaintext, password and sign-in link included, whenever the relay —
  or anything between it and the backend — leaves STARTTLS out of its reply. `SmtpEmailSenderIT`
  proves the refusal against a relay that offers no STARTTLS.
- `SmtpEmailSender` puts every address — sender, recipient and reply-to — through `asciiAddress`
  first. The SMTP client keeps only the low byte of each character, so `šarah@` would reach the relay as
  `aarah@` — someone else's mailbox, receiving a working sign-in link. Domains go out as punycode,
  and one whose conversion does not round-trip is refused: the JDK's IDNA2003 turns `straße` into
  `strasse`, a different registered domain. A non-ASCII local part is refused; for the optional
  reply-to, the header is left off instead. Resend is unaffected: it takes the address as UTF-8 JSON.
- Every mail provider has connect and read timeouts. Mail goes out on the request thread, so a
  relay or API that stops answering would otherwise hold a sign-in open indefinitely.

Email login is on unless `app.auth.email-login.enabled` (`APP_EMAIL_LOGIN_ENABLED`) is `false`; off,
`/auth/otp/*` and `/auth/token/otp/*` answer 404 ahead of Spring Security (`EmailLoginConfiguration`),
and a provider's dedicated install refuses to start with it on (`docs/configuration.md`).

On a server closed to new accounts (`app.auth.sign-up.enabled` off), asking for a code still answers 202
and sends it. The refusal comes after the code or link is verified, as a 403 with `SignUpClosed`:
earlier, it would tell a stranger which addresses have an account.

## Mail providers

`app.email.provider` picks exactly one `EmailSender` bean: `logging` (the default, which only logs),
`resend` (Resend's HTTP API) or `smtp` (any SMTP relay, for a server with no account at a mail API).
Everything above the interface — the shell, the plain-text part, the sender identities — is shared,
so a provider only turns one finished message into its own wire format.

The SMTP relay is configured under `app.email.smtp.*` rather than Boot's `spring.mail.*`, so mail
configuration stays under one prefix and Boot's mail auto-configuration stays inert. `smtp` with no
host fails startup: choosing the provider without naming the relay can only be a mistake, and
failing every sign-in later would hide it. The relay is the operator's choice, not a user's, so it
is not built from `GuardedHttp` — a relay on the same host or private network is the normal case.
