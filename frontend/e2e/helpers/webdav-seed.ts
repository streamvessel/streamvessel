import { WEBDAV_BASE, WEBDAV_PASSWORD, WEBDAV_USER } from './webdav-stub';
import { WEBDAV_SERVER, WEBDAV_SERVER_PASSWORD, WEBDAV_SERVER_USER } from './webdav-server';

const SEEDED_WEBDAV_ID = '5eeded00-0000-4000-8000-0000000000da';
const SEEDED_SERVER_ID = '5eeded00-0000-4000-8000-0000000000db';

export type WebDavSeed = {
    id: string;
    /** Every key the app must find, ready to hand to setExtensionStorage. */
    storage: Record<string, unknown>;
};

/**
 * A ready WebDAV connection: the record and its password, filed the way the app files them.
 *
 * Two keys, not one. The password is deliberately kept off the record, under the same
 * prefix a connection deletion already clears.
 */
export function makeWebDavSeed(connectionName = 'e2e webdav',
                               permission?: 'READ' | 'WRITE' | 'FULL'): WebDavSeed {
    return {
        id: SEEDED_WEBDAV_ID,
        storage: {
            [`S3C_${SEEDED_WEBDAV_ID}`]: {
                connectionId: SEEDED_WEBDAV_ID,
                connectionName,
                connector: 'webdav',
                baseUrl: WEBDAV_BASE,
                username: WEBDAV_USER,
                provider: 'nextcloud',
                // The connection's own ceiling, which BucketSelectorComponent.ceiling()
                // reads straight onto the scope now that the connector can write. Absent
                // is "nobody restricted this", which is every ordinary connection.
                ...(permission ? { permission } : {}),
                // Not ConnectionTypeEnum: importing it pulls a runtime src/ module into
                // the e2e bundle.
                type: 'local',
            },
            [`GHT_${SEEDED_WEBDAV_ID}`]: { password: WEBDAV_PASSWORD },
        },
    };
}

/**
 * The same, pointed at the REAL server from docker-compose rather than the stub.
 *
 * A distinct id so a spec cannot accidentally hold both and browse whichever the baseline
 * happened to write last, and `provider: 'generic'` because that is what detection
 * genuinely answers for an address with no /remote.php in it — seeding 'nextcloud' here
 * would be stating something the app would never conclude.
 */
export function makeWebDavServerSeed(connectionName = 'e2e dav server'): WebDavSeed {
    return {
        id: SEEDED_SERVER_ID,
        storage: {
            [`S3C_${SEEDED_SERVER_ID}`]: {
                connectionId: SEEDED_SERVER_ID,
                connectionName,
                connector: 'webdav',
                baseUrl: WEBDAV_SERVER,
                username: WEBDAV_SERVER_USER,
                provider: 'generic',
                type: 'local',
            },
            [`GHT_${SEEDED_SERVER_ID}`]: { password: WEBDAV_SERVER_PASSWORD },
        },
    };
}
