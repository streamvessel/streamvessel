# Terminology

The words the product uses for itself. One term per concept, everywhere: labels, body copy,
dialog titles, buttons, errors and toasts. A screen that says "account" while its neighbour says
"cloud" makes a reader stop and wonder whether they are two things.

## The words

| Concept | Say | Never say |
|---|---|---|
| The hosted service, as a place | **Stream Vessel Cloud** | the cloud, our cloud, SV Cloud |
| The identity someone signs in with | **your Stream Vessel Cloud account**, then **your account** | your profile, your login, your Cloud |
| A connection whose keys are held server-side | **cloud connection**; the row badge is **Cloud** | account connection, remote connection |
| A connection whose keys stay in the browser | **connection on this device**; the chooser says **On this device** | local connection *(in copy — `local` stays the code name)* |
| Starting a session | **Sign in** / **Sign out** | log in, login, logout, sign on |
| Creating an account | **Sign up** | register, create an account |
| The agent-facing tokens | **AI apps** (the page and the sidebar row); a token the user creates is a **key**, an app that connects through the sign-in screen **signs in**. MCP stays in the subtitle, for people who know the acronym | API key, access token, MCP token |

**Full name once, short name after.** The first mention on a screen is *your Stream Vessel Cloud
account*, because that is the sentence doing the explaining — it says where the data goes, which is
the one thing a local-first user wants to know before signing in. Everything after it on the same
screen is *your account*. Menus and titles stay short: **Account**, **My profile**.

**Place and kind are different words.** Stream Vessel Cloud is where an account lives. *Cloud* is
what a connection is. A connection is not "in Stream Vessel Cloud", it is a *cloud connection* on
your account.

## Why the account carries the product name

Every comparable product names the account after the thing that holds it — a Google Account, a
Microsoft account, a 1Password account — because the account is the user's relationship with a
service, not with a client. Stream Vessel is unusual in that the clients outnumber the service:
the extension, the desktop app and Stream Vessel Cloud are three ways into one account.

That is exactly why the name matters here. Someone signing in from the extension is not making an
extension account; they are reaching an account that already exists in Stream Vessel Cloud, and
which the web app and desktop app open too.

## Two things this does not settle

**Self-hosted.** The marketing site offers self-hosting, where "your server holds the keys". An
account on a self-hosted deployment is not a *Stream Vessel Cloud* account, so this wording is
accurate only for builds pointing at the hosted service — which is every shipped build today. If
self-hosting grows its own sign-in, the string needs a home in configuration rather than in the
template.

**The marketing site contradicts the product.** streamvessel.com describes the Chrome extension as
"No account. Keys never leave your device." Sign-in shipped in the extension, and the
second half is still true while the first is not. The site is built outside this tree
and needs its own change.
