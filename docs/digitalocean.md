# Stream Vessel on a DigitalOcean Droplet

The Stream Vessel image for DigitalOcean is a Droplet with the server, its PostgreSQL database and
[Caddy](https://caddyserver.com), which serves your domain over HTTPS. One command sets it up and
connects your DigitalOcean Spaces.

## What you need

- A Droplet made from the image, with at least 2 GB of memory.
- A domain name, such as `files.example.com`, with a DNS A record that points to the Droplet.
- To connect Spaces: a [DigitalOcean API token](https://cloud.digitalocean.com/account/api/tokens)
  that may create Spaces keys (the `spaces_key` scopes, or full access).

## Set it up

Log in to the Droplet as root, with SSH or the console. The setup starts on its own; if you leave it,
start it again with `streamvessel setup`. It asks for:

1. **The domain.** Caddy gets a certificate for it once the DNS record points to the Droplet.
2. **Your email address.** You are the owner: the only one who can sign up without an invitation.
3. **How to send email.** [Resend](https://resend.com), an SMTP relay on port 2525, or none for now.
   DigitalOcean blocks SMTP on ports 25, 465 and 587.
4. **The API token.** Leave it empty to skip Spaces.

At the end it prints `APP_PASSWORD`, the key that encrypts your saved connections. **Copy it somewhere
safe, away from the Droplet.** Without it a database backup cannot be used.

Run `streamvessel setup` again to change an answer. It keeps `APP_PASSWORD` and your data.

## Signing in without email

With no email service, the server cannot send sign-in links. Print one on the Droplet instead:

```bash
streamvessel sign-in-link
```

It works once, for 10 minutes. Invitations need an email service, because nobody else can read their
links.

## What happens to the token

- The setup uses the token once, to create a Spaces access key named `streamvessel-<your domain>`, and
  does not save it. You can delete the token afterwards.
- The key has full access to every bucket in your account. A limited key can neither list the buckets
  nor set the CORS rule that lets your browser reach them. For less access, skip this step and add a
  connection with a limited key in the app.
- The server stores the key encrypted. The setup removes its readable copy and restarts the server.
- Each region with buckets becomes one connection. Buckets in other regions need a connection of their
  own, added in the app.
- To take the access away, delete the key in the DigitalOcean control panel.

## Where things are

Everything is in `/opt/streamvessel`: `compose.yaml`, `compose.override.yaml` (Caddy), `Caddyfile` and
the settings in `.env`. [Self-hosting](self-hosting.md) describes the settings, backups and upgrades.
Its commands work here when run in that directory.
