// The app as builder.config.js builds it, updating from a loopback feed instead of the public
// releases. An AppImage carries its app-update.yml inside its read-only image, so the Linux smoke
// cannot point a built copy at the test's feed afterwards; it builds both versions with this.
const base = require('../../electron/builder.config.js');

const port = process.env['SV_SMOKE_FEED_PORT'];
if (!port) throw new Error('Set SV_SMOKE_FEED_PORT, the port the installer suite serves the feed on.');

module.exports = {
    ...base,
    // The channel is GitHub's: unset, electron-builder would have a pre-release build look for
    // rc-linux.yml, while the next version writes latest-linux.yml.
    publish: { provider: 'generic', url: `http://127.0.0.1:${port}/`, channel: 'latest' },
};
