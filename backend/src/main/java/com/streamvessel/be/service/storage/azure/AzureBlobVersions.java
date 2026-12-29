package com.streamvessel.be.service.storage.azure;

import static com.streamvessel.be.service.storage.NewestEntryGuard.NULL_VERSION_ID;

import com.streamvessel.be.service.storage.ObjectVersion;
import com.streamvessel.be.service.storage.ObjectVersionPage;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.util.Base64Url;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.regex.Pattern;
import org.w3c.dom.Element;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.json.JsonMapper;

/**
 * Blob versions told as S3 tells them. Azure keeps no record of a deletion, only versions with no current
 * one, so the delete marker is made up here. See {@code docs/design-notes/azure-connections.md}.
 */
final class AzureBlobVersions {

    /** Azure lists oldest first, so a history is read whole. Microsoft advises under 1000 versions. */
    private static final int MAX_VERSIONS_READ = 50_000;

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
     * file is carried over with the newest version seen, or as told already.
     */
    private record Position(String marker, String key, boolean told, ObjectVersion newest) {

        private static final Position START = new Position(null, null, true, null);

        String encoded() {
            return Base64Url.encode(JSON.writeValueAsString(this).getBytes(StandardCharsets.UTF_8));
        }

        static Position decoded(String keyMarker) {
            if (keyMarker == null) {
                return START;
            }
            try {
                Position position = JSON.readValue(Base64Url.decode(keyMarker), Position.class);
                if (position != null && (position.told() || isListed(position.newest()))) {
                    return position;
                }
            } catch (JacksonException | IllegalArgumentException notOurs) {
                // refused below
            }
            throw invalid("Not a position this listing gave");
        }

        private static boolean isListed(ObjectVersion newest) {
            return newest != null && newest.key() != null && newest.versionId() != null;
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
        List<String> prefixes = List.of();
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
            prefixes = page.prefixes();
            marker = page.next();
            if (marker == null) {
                addDeletion(entries, told, newest);
                return new ObjectVersionPage(entries, prefixes, null, null);
            }
            if (!entries.isEmpty() || !prefixes.isEmpty() || read == AzureStorageGateway.MAX_EMPTY_PAGES) {
                String next = new Position(marker, key, told, told ? null : newest).encoded();
                return new ObjectVersionPage(entries, prefixes, next, null);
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
        List<ObjectVersion> history = historyOf(container, key);
        if (versionIdMarker != null) {
            // Neither a deletion nor a file without a version id is a time: only the top entry is passed then.
            boolean topmost = !VERSION_ID.matcher(versionIdMarker).matches();
            history = history.stream()
                    .dropWhile(entry ->
                            entry.latest() || (!topmost && entry.versionId().compareTo(versionIdMarker) >= 0))
                    .toList();
        }
        if (history.size() <= limit) {
            return new ObjectVersionPage(history, List.of(), null, null);
        }
        List<ObjectVersion> page = history.subList(0, limit);
        return new ObjectVersionPage(page, List.of(), key, page.getLast().versionId());
    }

    /** Newest first, with the deletion on top where the file is deleted. */
    List<ObjectVersion> historyOf(String container, String key) {
        List<ObjectVersion> history = new ArrayList<>();
        String marker = null;
        do {
            ListedPage page = list(container, key, null, AzureBlobClient.MAX_LIST_RESULTS, marker);
            marker = page.next();
            for (Listed blob : page.blobs()) {
                if (!blob.version().key().equals(key)) {
                    marker = null; // a longer name, listed after every version of this one
                    break;
                }
                if (!blob.directory()) {
                    history.add(blob.version());
                }
            }
            if (history.size() > MAX_VERSIONS_READ) {
                throw AzureErrors.saying(
                        "TooManyVersions",
                        400,
                        "This file has more than " + MAX_VERSIONS_READ
                                + " old versions, too many to list here. Azure advises keeping under 1000.");
            }
        } while (marker != null);
        history.sort(Comparator.comparing(ObjectVersion::latest)
                .thenComparing(ObjectVersion::versionId)
                .reversed());
        if (!history.isEmpty() && !history.getFirst().latest()) {
            history.addFirst(deletionAfter(history.getFirst()));
        }
        return history;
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
