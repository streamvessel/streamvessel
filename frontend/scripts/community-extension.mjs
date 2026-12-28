// Turns an extension build into the community extension: a copy at dist/extension-community
// whose manifest carries the community public key, so it loads under one id wherever it is
// installed. The app knows itself by that id: no server allowlists it for Google or GitHub
// sign-in, so the community extension offers email sign-in only, on any server.
//
// The key stays out of src/extension/manifest.json on purpose: that manifest is the one the
// Web Store build ships, whose id the store assigns, and the e2e suite loads two copies of
// the build that must keep distinct path-derived ids.
//
// The key is public, as every key in a manifest is. Its private half is needed only to
// sign a .crx; an unpacked or zipped community release never uses it.
//
// Usage:  node scripts/community-extension.mjs [dist/extension]
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COMMUNITY_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAye+ORRi5a3fsbj1gVwCqxWN01J5l1237HQ7RvXJNtm0N7pwfK0T80xGeejNfZdmjk8mj8uz+FjTOrXapVUhMGbB6Fts+jdqwsmjH1VzYFU98WrHNc5t+SK8M4fbncc1KtUBqytbY8kyvGsZz1GOe9O4m1d5nWMnozmzIlv3YpNzj5KGs+4ECN1NB+aCuTBeF7QAAMO4N9jg837IXHp4SOK3+ChyZbgtQMBOuO8GZ+pnVDvsZJR3yhDAPKHTY+8KgrW1O3HT54v0jVdrCPHeEk4fhugGW1aSNuS6mF7RJtn0HifUD5kInF8rSZPp+1UFFo9bqV7lgqhr7Lijw35ZDgwIDAQAB'; // gitleaks:allow public manifest key
const COMMUNITY_NAME = 'Stream Vessel Community';

/** Chrome's id derivation: first 16 bytes of SHA-256 over the DER key, hex digits mapped to a-p. */
function extensionId(base64Key) {
    const digest = createHash('sha256').update(Buffer.from(base64Key, 'base64')).digest('hex');
    return [...digest.slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

const source = path.resolve(REPO_ROOT, process.argv[2] ?? 'dist/extension');
const target = path.resolve(REPO_ROOT, 'dist/extension-community');
const shown = p => path.relative(REPO_ROOT, p).split(path.sep).join('/');

/** Read from the app, which hides provider sign-in under this id, so the two cannot drift. */
function pinnedId() {
    const source = readFileSync(path.join(REPO_ROOT, 'src/app/service/provider-sign-in.ts'), 'utf8');
    const found = /COMMUNITY_EXTENSION_ID\s*=\s*'([a-p]{32})'/.exec(source);
    if (!found) throw new Error('Could not read COMMUNITY_EXTENSION_ID from provider-sign-in.ts');
    return found[1];
}

const COMMUNITY_EXTENSION_ID = pinnedId();
const derived = extensionId(COMMUNITY_KEY);
if (derived !== COMMUNITY_EXTENSION_ID) {
    console.error(`[community] The key derives ${derived}, not the pinned ${COMMUNITY_EXTENSION_ID}.`);
    process.exit(1);
}

let manifest;
try {
    manifest = JSON.parse(readFileSync(path.join(source, 'manifest.json'), 'utf8'));
} catch {
    console.error(`[community] No manifest at ${shown(source)} — build first (pnpm run build-extension-community).`);
    process.exit(1);
}

rmSync(target, { recursive: true, force: true });
cpSync(source, target, { recursive: true });
writeFileSync(path.join(target, 'manifest.json'),
    JSON.stringify({ ...manifest, key: COMMUNITY_KEY, name: COMMUNITY_NAME }, null, 4) + '\n');
// The source's own, in case the build was filled with our uninstall page (fill-build-values.mjs).
cpSync(path.join(REPO_ROOT, 'src/extension/build-config.js'), path.join(target, 'build-config.js'));
console.log(`[community] ${shown(target)} loads as ${derived}`);
