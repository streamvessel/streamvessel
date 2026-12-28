// Writes Stream Vessel's own Google Drive, GitHub and analytics values, and the page the extension
// opens when it is removed, into a finished build.
//
// The environment files hold none of them. They live in private/build-values.mjs, which the public
// repository does not have: a build there is left as it is, without Google Drive, analytics or that page.
//
// The file names' hashes are made before this runs, so a value changed on its own keeps the old
// file name. Browsers can keep the old file until the app's code changes too.
//
// Usage:  node scripts/fill-build-values.mjs web|extension <build directory>
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VALUES_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../private/build-values.mjs');

const TEXT = '(?:"[^"]*"|\'[^\']*\'|`[^`]*`)';
const FIELDS = new RegExp(
    `google:\\{driveClientId:${TEXT}\\},github:\\{clientId:${TEXT},appSlug:${TEXT}\\},`
    + `(ga4:\\{measurementId:${TEXT},apiSecret:${TEXT},enabled:!\\d,siteUrl:(${TEXT})\\})`, 'g');

/**
 * Whether a service has its values. All empty leaves the service out of the build; only some set
 * fails, because the service would show and then not work.
 */
function isSet(service, fields, values) {
    const missing = fields.filter(field => typeof values?.[field] !== 'string');
    if (missing.length) {
        throw new Error(`private/build-values.mjs has no ${service} ${missing.join(' or ')}. Use '' to leave ${service} out.`);
    }
    const empty = fields.filter(field => !values[field]);
    if (empty.length && empty.length < fields.length) {
        throw new Error(`private/build-values.mjs sets only part of ${service}: ${empty.join(' and ')} is empty. Set all of it or none.`);
    }
    return !empty.length;
}

/** The changed file. Without ga4 values, the build's analytics stay as they are. */
export function fillBuildValues(files, { google, github, ga4 }) {
    const found = [...files].flatMap(([name, source]) =>
        [...source.matchAll(FIELDS)].map(match => ({ name, source, match })));
    if (found.length !== 1) {
        throw new Error(`Expected the google, github and ga4 fields once in the build, found ${found.length}. Update the pattern in scripts/fill-build-values.mjs.`);
    }
    const [{ name, source, match }] = found;
    const [whole, builtGa4, siteUrl] = match;
    isSet('google', ['driveClientId'], google);
    isSet('github', ['clientId', 'appSlug'], github);
    const analytics = !!ga4 && isSet('ga4', ['measurementId', 'apiSecret'], ga4);
    const text = value => JSON.stringify(value);
    const filled = `google:{driveClientId:${text(google.driveClientId)}},`
        + `github:{clientId:${text(github.clientId)},appSlug:${text(github.appSlug)}},`
        + (analytics
            ? `ga4:{measurementId:${text(ga4.measurementId)},apiSecret:${text(ga4.apiSecret)},enabled:!0,siteUrl:${siteUrl}}`
            : builtGa4);
    return { name, source: source.slice(0, match.index) + filled + source.slice(match.index + whole.length) };
}

/** build-config.js for an extension that opens `url` when it is removed, or null when `url` is '': no page. */
export function extensionBuildConfig(url) {
    if (url === '') {
        return null;
    }
    if (!/^https:\/\//.test(url ?? '')) {
        throw new Error("private/build-values.mjs has no extension uninstallFeedbackUrl that starts with https://. Use '' to open no page.");
    }
    return `export const UNINSTALL_FEEDBACK = ${JSON.stringify({ enabled: true, url })};\n`;
}

async function main([target, buildDir]) {
    if (!existsSync(VALUES_FILE)) {
        console.log('[build values] No private/build-values.mjs: this build has none of our own values');
        return;
    }
    const { BUILD_VALUES } = await import(pathToFileURL(VALUES_FILE).href);
    if (!BUILD_VALUES[target] || !buildDir) {
        throw new Error('Usage: node scripts/fill-build-values.mjs web|extension <build directory>');
    }
    const dir = path.resolve(buildDir);
    // Security: reads and writes only the bundles of the build it was given.
    const files = new Map(readdirSync(dir).filter(name => name.endsWith('.js'))
        .map(name => [name, readFileSync(path.join(dir, name), 'utf8')])); // nosec
    const { name, source } = fillBuildValues(files, BUILD_VALUES[target]);
    // Checked before anything is written, so a wrong value never leaves a build half filled.
    const buildConfig = target === 'extension' ? extensionBuildConfig(BUILD_VALUES.extension.uninstallFeedbackUrl) : null;
    writeFileSync(path.join(dir, name), source); // nosec
    if (buildConfig) {
        writeFileSync(path.join(dir, 'build-config.js'), buildConfig); // nosec
    }
    console.log(`[build values] Filled in ${name}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    try {
        await main(process.argv.slice(2));
    } catch (error) {
        console.error(`[build values] ${error.message}`);
        process.exit(1);
    }
}
