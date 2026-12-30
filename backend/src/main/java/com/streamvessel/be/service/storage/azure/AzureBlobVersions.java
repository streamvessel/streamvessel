package com.streamvessel.be.service.storage.azure;

import static com.streamvessel.be.service.storage.NewestEntryGuard.NULL_VERSION_ID;

import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.util.Base64Url;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.PriorityQueue;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import org.w3c.dom.Element;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/**
 * Blob versions told as S3 tells them. Azure keeps no record of a deletion, only versions with no current
 * one, so the delete marker is made up here. See {@code docs/design-notes/azure-connections.md}.
 */
final class AzureBlobVersions {

    private static final Comparator<ObjectVersion> OLDEST_FIRST =
            Comparator.comparing(ObjectVersion::latest).thenComparing(ObjectVersion::versionId);

    /** A version's id is the time it was written. */
    private static final Pattern VERSION_ID = Pattern.compile("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{1,9}Z");

    /** Azure keeps no record of a deletion, so it has no id of its own. */
    private static final String DELETION_ID = "deleted";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final AzureBlobClient client;

    AzureBlobVersions(AzureBlobClient client) {
        this.client = client;
    }

    private record Listed(ObjectVersion version, boolean directory) {}

    private record ListedPage(List<Listed> blobs, List<String> prefixes, String next) {}

    /**
     * Where a folder's listing goes on. A page of Azure's can end between two versions of one file, so the
     * file is carried over with the newest version seen, or as told already. That version leaves its name out: the
     * position travels in a URL.
     */
    private record Position(String marker, String key, boolean told, ObjectVersion newest) {

        private static final Position START = new Position(null, null, true, null);

        String encoded() {
            Position shorter = new Position(marker, key, told, newest == null ? null : named(newest, null));
            return Base64Url.encode(JSON.writeValueAsBytes(shorter));
        }

        static Position decoded(String keyMarker) {
            if (keyMarker == null) {
                return START;
            }
            try {
                Position position = JSON.readValue(Base64Url.decode(keyMarker), Position.class);
                if (position != null && position.told()) {
                    return position;
                }
                if (position != null && position.key() != null && isListed(position.newest())) {
                    ObjectVersion newest = named(position.newest(), position.key());
                    return new Position(position.marker(), position.key(), false, newest);
                }
            } catch (JacksonException | IllegalArgumentException notOurs) {
                // refused below
            }
            throw invalid("Not a position this listing gave");
        }

        private static boolean isListed(ObjectVersion newest) {
            return newest != null && newest.versionId() != null;
        }

        private static ObjectVersion named(ObjectVersion version, String key) {
            return new ObjectVersion(
                    key,
                    version.versionId(),
                    version.latest(),
                    version.deleteMarker(),
                    version.size(),
                    version.lastModified(),
                    version.eTag(),
                    version.storageClass());
        }
    }

    private static StorageException invalid(String message) {
        return AzureErrors.saying("InvalidArgument", 400, message);
    }

    /** One page of a folder: each file's current version, or its deletion and the version it hid. */
    ObjectVersionPage folderPage(String container, String prefix, String delimiter, int limit, String keyMarker) {
        Position at = Position.decoded(keyMarker);
        String key = at.key();
        boolean told = at.told();
        ObjectVersion newest = at.newest();
        String marker = at.marker();
        List<ObjectVersion> entries = new ArrayList<>();
        for (int read = 1; ; read++) {
            ListedPage page = list(container, prefix, delimiter, limit, marker);
            for (Listed blob : page.blobs()) {
                ObjectVersion version = blob.version();
                if (!version.key().equals(key)) {
                    addDeletion(entries, told, newest);
                    key = version.key();
                    told = blob.directory();
                    newest = null;
                }
                if (told) {
                    continue;
                }
                if (version.latest()) {
                    entries.add(version);
                    told = true;
                } else {
                    newest = newer(newest, version);
                }
            }
            marker = page.next();
            if (marker == null) {
                addDeletion(entries, told, newest);
                return new ObjectVersionPage(entries, page.prefixes(), null, null);
            }
            if (!entries.isEmpty() || !page.prefixes().isEmpty() || read == AzureStorageGateway.MAX_EMPTY_PAGES) {
                String next = new Position(marker, key, told, told ? null : newest).encoded();
                return new ObjectVersionPage(entries, page.prefixes(), next, null);
            }
        }
    }

    private static void addDeletion(List<ObjectVersion> entries, boolean told, ObjectVersion newest) {
        if (!told && newest != null) {
            entries.add(deletionAfter(newest));
            entries.add(newest);
        }
    }

    private static ObjectVersion newer(ObjectVersion a, ObjectVersion b) {
        return a == null || b.versionId().compareTo(a.versionId()) > 0 ? b : a;
    }

    /** Without a date, which Azure does not tell. */
    private static ObjectVersion deletionAfter(ObjectVersion newest) {
        return new ObjectVersion(newest.key(), DELETION_ID, true, true, null, null, null, null);
    }

    static boolean isDeletion(String versionId) {
        return versionId.equals(DELETION_ID);
    }

    /** One page of a file's history, after {@code versionIdMarker}, which may have been deleted since. */
    ObjectVersionPage keyPage(String container, String key, int limit, String versionIdMarker) {
        List<ObjectVersion> history;
        if (versionIdMarker == null) {
            history = topOf(container, key, limit + 1);
        } else {
            // Neither a deletion nor a file without a version id is a time: only the top entry is passed then.
            boolean topmost = !VERSION_ID.matcher(versionIdMarker).matches();
            history = newestOf(
                    container,
                    key,
                    limit + 1,
                    entry -> !entry.latest() && (topmost || entry.versionId().compareTo(versionIdMarker) < 0));
        }
        if (history.size() <= limit) {
            return new ObjectVersionPage(history, List.of(), null, null);
        }
        List<ObjectVersion> page = history.subList(0, limit);
        return new ObjectVersionPage(page, List.of(), key, page.getLast().versionId());
    }

    /** The {@code count} newest versions, newest first, with the deletion on top where the file is deleted. */
    List<ObjectVersion> topOf(String container, String key, int count) {
        List<ObjectVersion> history = newestOf(container, key, count, entry -> true);
        if (!history.isEmpty() && !history.getFirst().latest()) {
            history.addFirst(deletionAfter(history.getFirst()));
        }
        return history;
    }

    /** Azure lists the oldest first, so all are read, but only {@code count} are kept: a file can have any number. */
    private List<ObjectVersion> newestOf(String container, String key, int count, Predicate<ObjectVersion> wanted) {
        PriorityQueue<ObjectVersion> kept = new PriorityQueue<>(OLDEST_FIRST);
        String marker = null;
        do {
            ListedPage page = list(container, key, null, AzureBlobClient.MAX_LIST_RESULTS, marker);
            marker = page.next();
            for (Listed blob : page.blobs()) {
                if (!blob.version().key().equals(key)) {
                    marker = null; // a longer name, listed after every version of this one
                    break;
                }
                if (!blob.directory() && wanted.test(blob.version())) {
                    kept.add(blob.version());
                    if (kept.size() > count) {
                        kept.remove();
                    }
                }
            }
        } while (marker != null);
        List<ObjectVersion> newest = new ArrayList<>(kept);
        newest.sort(OLDEST_FIRST.reversed());
        return newest;
    }

    private ListedPage list(String container, String prefix, String delimiter, int maxResults, String marker) {
        Element answer = client.listBlobs(container, prefix, delimiter, "metadata,versions", maxResults, marker);
        Element list = AzureXml.child(answer, "Blobs");
        return new ListedPage(
                AzureXml.children(list, "Blob").stream()
                        .map(AzureBlobVersions::listed)
                        .toList(),
                AzureXml.children(list, "BlobPrefix").stream()
                        .map(AzureXml::name)
                        .toList(),
                AzureXml.text(answer, "NextMarker"));
    }

    private static Listed listed(Element blob) {
        Element properties = AzureXml.child(blob, "Properties");
        String versionId = AzureXml.text(blob, "VersionId");
        boolean current = versionId == null || "true".equalsIgnoreCase(AzureXml.text(blob, "IsCurrentVersion"));
        String length = AzureXml.text(properties, "Content-Length");
        Date modified = AzureStorageGateway.httpDate(AzureXml.text(properties, "Last-Modified"));
        Instant lastModified = modified == null ? null : modified.toInstant();
        ObjectVersion version = new ObjectVersion(
                AzureXml.name(blob),
                versionId == null ? NULL_VERSION_ID : versionId,
                current,
                false,
                length == null ? 0 : Long.parseLong(length),
                lastModified,
                AzureStorageGateway.quoted(AzureXml.text(properties, "Etag")),
                AzureXml.text(properties, "AccessTier"));
        return new Listed(version, AzureStorageGateway.isDirectory(blob));
    }

    /** The answer must still pass {@link #requireVersion}. */
    static AzureRequest request(String method, String container, String blob, String versionId) {
        return AzureRequest.blob(method, container, blob).query("versionid", queryValue(versionId));
    }

    /** @return what names the version in a URL, or null for a blob that has no version id */
    static String queryValue(String versionId) {
        if (NULL_VERSION_ID.equals(versionId)) {
            return null;
        }
        if (!VERSION_ID.matcher(versionId).matches()) {
            throw invalid("That is not the id of a blob version");
        }
        return versionId;
    }

    /** A server that does not know versions ignores the id and answers with the current file. */
    static void requireVersion(AzureResponse response, String key, String versionId) {
        String answered = response.header(AzureStorageGateway.VERSION_ID_HEADER);
        if (!versionId.equals(answered == null ? NULL_VERSION_ID : answered)) {
            response.body().abort();
            throw AzureErrors.noSuchVersion(key);
        }
    }
}
