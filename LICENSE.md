# License

Copyright (c) 2026 Stream Vessel

## AGPL-3.0

Everything in this repository is licensed under the GNU Affero General Public License, version 3
only (`AGPL-3.0-only`), whose full text is in [`LICENSE_AGPL`](LICENSE_AGPL), except for the
content described in the two sections below.

## Enterprise

Content is licensed under the Stream Vessel Enterprise License, whose full text is in
[`LICENSE_ENTERPRISE`](LICENSE_ENTERPRISE), and not under the AGPL, when it is:

- in a directory named `ee/` that has a `REUSE.toml` naming this license, or anywhere below it, or
- in a file whose name contains `.ee.` (for example `export.ee.ts`), or
- in a file that carries the header `SPDX-License-Identifier: LicenseRef-StreamVessel-Enterprise`.

Only we can mark content as Enterprise: these marks count in the versions we publish and in copies of
them, and putting them on other content does not place it under this license. Work based on our
Enterprise content stays under it, whoever made the changes.

The source of Enterprise content is public, but it is not open source. It is free for development
and testing, and in production for up to 10 users; more users need a paid license. That summary does
not replace the license's text. Enterprise features stay off until a server turns them on, and
Stream Vessel builds and runs without them.

### Using the two together

As an additional permission under section 7 of the AGPL, we, the copyright holder named above, allow
you to combine or link the AGPL-licensed parts of Stream Vessel, changed or not, with the Enterprise
Software, and to propagate and convey the result. "Enterprise Software" means what
[`LICENSE_ENTERPRISE`](LICENSE_ENTERPRISE) says: the Enterprise content that we published, and work
based on it. The permission covers no other material, whatever license or mark its author puts on
it. The Enterprise content stays under the Enterprise License: the AGPL, including its sections 5, 6
and 13, does not require it to be licensed under the AGPL or included in the Corresponding Source.
The AGPL applies in full to everything else, your changes included.

If you share your own changes to the AGPL-licensed parts, please grant this same permission for them:
without it, others may not be able to pass on your version together with the Enterprise content.

## Third-party components

Third-party code and assets keep their own licenses. [`REUSE.toml`](REUSE.toml) says which files
those are and under which license, the license texts are in [`LICENSES/`](LICENSES), and
[`NOTICE`](NOTICE) carries the notices their licenses ask us to reproduce. Dependencies installed
by a package manager are licensed as their own package says.

## Trademarks

None of these licenses grants any right to the Stream Vessel name, logos or icons, which are
trademarks of Stream Vessel. You may say truthfully that your work is based on Stream Vessel, but
a modified version you distribute must not use the name or the logos as its own, or suggest that
we made or endorse it. The license of a logo file covers the file, not the mark it shows.

Other names and marks in this repository, among them Google Drive and its logo, Amazon S3 and the
names of the storage providers Stream Vessel connects to, belong to their owners and are used only
to say what Stream Vessel works with.
