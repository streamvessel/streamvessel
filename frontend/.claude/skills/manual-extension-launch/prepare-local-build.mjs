// Makes a production extension build safe and useful to run locally. Two edits, both to
// build output only — src/ is never touched, so the artifact bound for the Web Store is
// unaffected.
//
// 1. Stamps the Web Store item's public key into manifest.json. Chrome derives an
//    extension id from `key` when present and from the load path when it is absent, and
//    the server allowlists exactly one OAuth callback per id (`app.chrome-extension.ids` ->
//    https://<id>.chromiumapp.org/, compared by string equality). Without the key,
//    Google and GitHub sign-in refuse the build. Email sign-in needs no callback.
//
// 2. Turns GA4 off. `pnpm run build-extension` writes the live measurement id into the build, so an
//    unpatched local run reports into the production property.
//
// The key is public — it ships inside every published .crx — which is why it can live
// here. Keeping both edits out of src/ is deliberate: the e2e suite builds two extension
// copies that must keep distinct ids, and neither the key nor a disabled GA4 belongs in
// the uploaded artifact.
//
// Usage:  node .claude/skills/manual-extension-launch/prepare-local-build.mjs [dist/extension]
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const PUBLISHED_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA6wSvTP6KaNB6+pG4gtnK3o3PKe5ZMWg7XdNp2mCqYqtSefAfSeVrH+Q5ncydjU8Q3NLAV9Eje1EMafSNufP97WsBAnZfOV37JuQQpOa0XKDBiCZPyXz+3qOIjdiw+GiA2dZnYQbZBU19EFe8tswsAkCWVxcUNR0cWD2NWqtabllThLXf39WCU3RT9VvDn9vnmjPaVpOs3x5C6IglezoWBDBgQKNDti5twQ4AOnZQidTYLZwCTrrQHYcjq4sB+xS8znWhI9X0OPctGPDg1fOgnXdrQo66nnJBjEywy16Uu1TJ30xe3TCLQ/Mqyie4QuHschwpFwBOEgMERL2jri/pxwIDAQAB'; // gitleaks:allow public manifest key
const GA4_OFF = 'ga4:{measurementId:"",apiSecret:"",enabled:!1,siteUrl:""}';

const buildDir = path.resolve(REPO_ROOT, process.argv[2] ?? 'dist/extension');
const shown = p => path.relative(REPO_ROOT, p).split(path.sep).join('/');

/** Chrome's id derivation: first 16 bytes of SHA-256 over the DER key, hex digits mapped to a-p. */
function extensionId(base64Key) {
    const digest = createHash('sha256').update(Buffer.from(base64Key, 'base64')).digest('hex');
    return [...digest.slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/** Read from the app itself, so a changed store item fails here instead of at sign-in. */
function publishedId() {
    const file = path.join(REPO_ROOT, 'src/app/cloud/engagement/published-extension-id.ts');
    if (!existsSync(file)) {
        console.error(`[prepare] No ${shown(file)}: only the hosted service's code has a published extension to match.`);
        process.exit(1);
    }
    const settings = readFileSync(file, 'utf8');
    const found = /PUBLISHED_EXTENSION_ID\s*=\s*'([a-p]{32})'/.exec(settings);
    if (!found) throw new Error('Could not read PUBLISHED_EXTENSION_ID from published-extension-id.ts');
    return found[1];
}

function planKey() {
    const target = path.join(buildDir, 'manifest.json');
    const expected = publishedId();
    const derived = extensionId(PUBLISHED_KEY);
    if (derived !== expected) {
        console.error(`[prepare] This key derives ${derived}, but the published item is ${expected}.`);
        console.error('[prepare] Take the key from the store item .crx header and update PUBLISHED_KEY.');
        process.exit(1);
    }
    let manifest;
    try {
        manifest = JSON.parse(readFileSync(target, 'utf8'));
    } catch {
        console.error(`[prepare] No manifest at ${shown(target)} — build first (pnpm run build-extension).`);
        process.exit(1);
    }
    if (manifest.key === PUBLISHED_KEY) {
        console.log(`[prepare] key: already stamped, loads as ${derived}`);
        return null;
    }
    // Drop any existing key rather than spreading over ours: a manifest carrying a
    // different one would otherwise win, and the line below would name an id Chrome
    // never derives.
    const { key: replaced, ...bare } = manifest;
    const notes = [`[prepare] key: stamped ${shown(target)} — loads as ${derived}`];
    if (replaced) {
        notes.unshift('[prepare] key: replaced a different key already in the manifest');
    }
    return { file: target, contents: JSON.stringify({ key: PUBLISHED_KEY, ...bare }, null, 2) + '\n', notes };
}

/**
 * Anchored on the whole ga4 object and required to match exactly once across the build.
 * A silent no-op here would send local traffic to the live property with nothing to show
 * for it, which is the one outcome worth failing the script over.
 */
function planGa4() {
    const bundles = readdirSync(buildDir).filter(f => f.endsWith('.js')).map(f => path.join(buildDir, f));
    // The minifier may write a string as a template literal.
    const pattern = /ga4:\{measurementId:["`][^"`]*["`],apiSecret:["`][^"`]*["`],enabled:!\d,siteUrl:["`][^"`]*["`]\}/g;
    const hits = bundles.flatMap(file => {
        // Security: reads the bundles of the local build being patched.
        const text = readFileSync(file, 'utf8'); // nosec
        return (text.match(pattern) ?? []).map(match => ({ file, text, match }));
    });
    const live = hits.filter(h => !h.match.includes('enabled:!1'));
    if (hits.length && !live.length) {
        console.log('[prepare] ga4: already disabled');
        return null;
    }
    if (live.length !== 1) {
        console.error(`[prepare] ga4: expected exactly one enabled config, found ${live.length}.`);
        console.error('[prepare] The bundle shape changed — re-check the anchor before trusting this script.');
        process.exit(1);
    }
    const { file, text, match } = live[0];
    return {
        file,
        contents: text.replace(match, GA4_OFF),
        notes: [`[prepare] ga4: disabled in ${shown(file)}`],
    };
}

// Both edits are planned before either is written. Stamping the manifest and then failing
// on GA4 would leave the build dir carrying a local-only id with analytics still live —
// the one state this script must never hand to someone who then loads it.
const planned = [planKey(), planGa4()].filter(Boolean);
for (const { file, contents, notes } of planned) {
    writeFileSync(file, contents);
    notes.forEach(note => console.log(note));
}
