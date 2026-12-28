# A read the browser refused

What the web app shows when a bucket's CORS rules stop a read.

On web, a read the page makes straight from a bucket that fails with fetch's bare `TypeError`
becomes a `BrowserReadBlocked` (`common/cors-remedy/`); the packaged apps keep the plain message.
`<app-cors-remedy>` is the one answer to it: it asks `Connector.diagnoseBrowserRead` for
the cause before blaming CORS, and `allowBrowserRead` adds the app's rule to that one bucket (the server
`GET`/`POST /api/s3/connections/{id}/cors?bucket=`) and checks a read before emitting `fixed`. It
states CORS only when the no-cors probe and the backend's rule check agree, says "most likely" on
one, and rules it out for http from an https page, `NOT_SUPPORTED` or a `Content-Encoding` on a ranged read.
Chromium drops `Range` from a no-cors request (see `BrowserReadCorsService`). Analytics never
carry a bucket or file name. Hosts: grep for `<app-cors-remedy>` and `CorsPausePrompt`.
