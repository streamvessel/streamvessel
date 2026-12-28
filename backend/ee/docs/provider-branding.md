# Branding a dedicated install

A storage provider that runs its own Stream Vessel install can show its name, logo, colours and a
**Back to console** link. Branding is set with five server properties; the web app needs no build.
This guide is for whoever configures that install.

Branding applies only to a dedicated install (`provider.dedicated=true`), an Enterprise feature that
also needs `APP_ENTERPRISE_ENABLED=true` (`configuration.md`, *Dedicated install*). A shared install
never shows it, and does not start with any of it set while that switch is off.

## What changes and what does not

Changes:

- the logo in the top bar and on the sign-in page;
- the colour of buttons, links, toggles, selected rows and focus rings;
- one accent line along the top of the sign-in card;
- the browser tab title;
- a **Back to console** link.

Does not change:

- the product's wording: pages still say "Stream Vessel";
- the layout, the icons and the browser tab icon;
- the "Can't reach Stream Vessel" page;
- the Chrome extension and the desktop app (see *Limits*).

## Settings

All five are optional. A blank value keeps Stream Vessel's own.

| Property | Environment variable | Format | Example |
| --- | --- | --- | --- |
| `provider.branding.name` | `PROVIDER_BRANDING_NAME` | Text; the web app shows at most 60 characters | `Acme Cloud` |
| `provider.branding.logo-url` | `PROVIDER_BRANDING_LOGO_URL` | Absolute `https://` URL of an image | `https://cdn.acme.example/brand/logo.svg` |
| `provider.branding.colors.primary` | `PROVIDER_BRANDING_COLORS_PRIMARY` | Hex colour, `#rgb` or `#rrggbb` | `#0f9d58` |
| `provider.branding.colors.accent` | `PROVIDER_BRANDING_COLORS_ACCENT` | Hex colour, `#rgb` or `#rrggbb` | `#ff6600` |
| `provider.branding.console-url` | `PROVIDER_BRANDING_CONSOLE_URL` | Absolute `https://` URL | `https://console.acme.example/buckets` |

```
APP_ENTERPRISE_ENABLED=true
PROVIDER_DEDICATED=true
PROVIDER_BRANDING_NAME="Acme Cloud"
PROVIDER_BRANDING_LOGO_URL="https://cdn.acme.example/brand/logo.svg"
PROVIDER_BRANDING_COLORS_PRIMARY="#0f9d58"
PROVIDER_BRANDING_COLORS_ACCENT="#ff6600"
PROVIDER_BRANDING_CONSOLE_URL="https://console.acme.example/buckets"
```

- **Quote the colours.** In a shell, in YAML and in many `.env` files an unquoted `#` starts a
  comment, and the colour is read as blank.
- **Restart to change.** Values are read at start-up.
- **The values are public.** Anyone can read them from the install without signing in.

### How values are checked

- **The server, at start-up,** refuses to start when a logo or console URL is not an absolute
  `http(s)` URL, or a colour is not hex. The error lists every bad property, so one restart fixes
  them all. This check runs on a shared install too.
- **The web app** checks each value again and ignores one that fails. The other values still
  apply. It ignores:
  - a name over 60 characters;
  - a URL that is not `http(s)`, or that carries a username or password;
  - a colour that is not hex;
  - a primary colour that cannot be made readable (see *Primary colour*).

`http://` URLs pass both checks, but a browser blocks an `http://` logo on an `https://` install.
Use `https://`.

## Choosing the assets

### Logo

Use a horizontal wordmark that includes the product name. SVG is best; a PNG should be at least
120px high.

- **Size.** The top bar draws it 35px high and at most 168px wide; the sign-in card at most 42px
  high and 168px wide. A wider logo is scaled down to fit.
- **Background.** Use a transparent one, with colours that read on white. Users can switch the app
  to a dark scheme, where the logo is shown on a white plate, so one logo serves both.
- **Name.** With a logo, the sign-in card shows the logo alone, so the logo should carry the name.
- **Hosting.** Host it where a browser can load it with no cookies and no `Referer` header.
- **If it fails to load**, the app shows the name in its place, or Stream Vessel's own logo when
  there is no name.

### Name

The product name users know from the console, without legal suffixes or taglines. It appears in
sentences such as "Ask Acme Cloud for help" and "the Acme Cloud console", so it should read
naturally there. With no logo, it is shown as text in the logo's place. It is also the browser
tab title.

### Primary colour

The app builds a scale of shades around this colour, from very light to very dark. For each scheme
it then uses the first shade that keeps text readable (WCAG AA, 4.5:1):

| Scheme | Text | Shade used |
| --- | --- | --- |
| Light | White text on the colour | A little darker than the colour given; darker still if needed |
| Dark | The colour on the dark background | A little lighter than the colour given; lighter still if needed |

So the colour on screen can differ a little from the one given.

If no shade is readable in one of the schemes, the app keeps Stream Vessel's indigo and says why
in the browser's console. Pale colours (yellow, light cyan, white) are refused this way.

- **Pick** a mid-tone colour.
- **Without a primary colour**, the app keeps its indigo, even when a name and logo are set.

### Accent colour

Colours the line along the top of the sign-in card, and nothing else. It carries no text, so any
hex colour is accepted. Without it, that line uses the primary colour.

### Console URL

Where users go when they leave Stream Vessel: usually the storage or buckets page of the provider's
console, not its home page. It opens in the same tab, with no parameters added and no `Referer`
sent. Without it there is no Back to console link.

## Where each value appears

| Value | Top bar | Sign-in page | Elsewhere |
| --- | --- | --- | --- |
| Name | As text when there is no logo; otherwise the logo's alternative text | As text when there is no logo; in the page's sentences | Browser tab title |
| Logo | In place of the Stream Vessel logo | At the top of the card | |
| Primary colour | Back to console link | Buttons and links | Buttons, links, toggles, selected rows, focus rings |
| Accent colour | | Line along the top of the card | |
| Console URL | **Back to console**, at the right; an arrow alone on a phone | **Back to console** button | |

The top bar's Back to console link is left out on two pages:

- the sign-in page, which has its own;
- a public link's page, whose visitor did not come from the console.

## Sign-in

A dedicated install has no Google, GitHub or email sign-in. The server refuses to start if any of
them is configured, so set `APP_EMAIL_LOGIN_ENABLED=false` and leave out every
`spring.security.oauth2.client.registration.*` setting.

A signed-out user sees one of two pages, and no menu:

| Mode | Set by | Page |
| --- | --- | --- |
| `console-session` | `PROVIDER_BRIDGE_ENABLED=true` | "Sign-in isn't available yet. This Stream Vessel signs you in through the Acme Cloud console, which can't sign you in here yet." and Back to console |
| `none` | Bridge mode off | "Sign-in isn't set up here. Nobody can sign in to this Stream Vessel yet. Ask Acme Cloud for help." and Back to console |

The page never redirects by itself, so a user cannot be sent round in a loop. Without a name, the
sentences say "your storage provider".

## Checking an install

Ask the install what it hands the web app; this needs no sign-in:

```
curl -s https://<install host>/be/api/install/config
```

A correctly configured dedicated install answers:

- `"dedicated":true`;
- a `branding` object with your values;
- `signIn` with `google`, `github` and `email` all `false`.

For example:

```
{"dedicated":true,
 "branding":{"name":"Acme Cloud","logoUrl":"https://cdn.acme.example/brand/logo.svg",
             "colors":{"primary":"#0f9d58","accent":"#ff6600"},
             "consoleUrl":"https://console.acme.example/buckets"},
 "signIn":{"mode":"console-session","google":false,"github":false,"email":false},
 "features":{...}}
```

Then open the install in a private browser window. Check each point in both the light and the dark
scheme (the theme button in the top bar):

- [ ] The sign-in page shows your logo (or name) and the message for your mode.
- [ ] No Google, GitHub or email option is offered.
- [ ] The browser tab shows your name.
- [ ] Both Back to console links open the intended page.
- [ ] Buttons and links show your colour, and their text is easy to read.
- [ ] The logo is sharp and visible.
- [ ] The browser's console has no "Branding:" warning.

The web app remembers the last answer and uses it at the next start while it asks again. After a
change, a returning user may see the previous branding for a moment.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| The server does not start: "Refusing to start: …" | A URL or colour is malformed, or another sign-in is configured. The message names each property. |
| A colour is ignored, or the server reports it blank | An unquoted `#` was read as a comment. Quote the value. |
| The primary colour is ignored; the browser's console says "Branding: the primary colour … is not used" | No shade of it is readable in one of the schemes. Pick a deeper or more saturated colour. |
| The name shows where the logo should be | The logo did not load: it needs a login or a `Referer`, the URL is wrong, or it is `http://` on an `https://` install. |
| One value does not show, the others do | The web app ignored it: a name over 60 characters, or a URL carrying a username or password. |
| No branding at all | `provider.dedicated` is not `true`; the `curl` above shows `"branding":null`. |

## Limits

- **Web app only.** The Chrome extension and the desktop app cannot sign in to a dedicated install,
  so they never show its branding.
- **No sign-in in `console-session` mode yet.** The page tells the user that signing in through
  the console is not available, and nobody can sign in.
- **One logo and one primary colour** serve both the light and the dark scheme.
- **The accent colour** has one use.
- **Not branded:** the product wording, the tab icon and the "Can't reach Stream Vessel" page.
