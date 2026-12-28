# Security policy

## Reporting a vulnerability

Please report security problems privately, never in a public issue, discussion or pull request.

- **Preferred:** open a draft advisory with GitHub's
  [private vulnerability reporting](https://github.com/streamvessel/streamvessel/security/advisories/new).
- **Or** email [security@streamvessel.com](mailto:security@streamvessel.com).

Tell us what an attacker can do, what they need to do it, and how to reproduce it. A proof of
concept helps, but please test only against your own installation and your own storage, never
against app.streamvessel.com or another person's data.

## What happens next

- We acknowledge your report within three working days.
- We confirm or rule out the problem, and tell you, within ten working days.
- We fix confirmed problems as fast as their severity calls for, and agree a disclosure date with
  you. We publish an advisory once a fixed release is out, crediting you unless you would rather
  we did not.

## Scope

In scope: the code in this repository, its release builds, and the official edition built from it
(app.streamvessel.com, the Chrome Web Store extension, the desktop app). Fixes land on the latest
release of each app only, so please update before reporting.

Out of scope: problems in your storage provider or its configuration, findings that need a
compromised device or browser, and reports from automated scanners with no demonstrated impact.
