package com.streamvessel.be.recording.archive;

import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.UploadedPart;
import java.io.InputStream;
import java.util.List;
import java.util.Optional;
import java.util.OptionalLong;

/**
 * Where an archive rule writes. Object storage (S3 and Azure) is the one implementation; Google Drive
 * would be the next, once it has backend tokens. WebDAV and GitHub never can: device-only and read-only.
 */
public interface ArchiveDestination {

    /** Writes exactly {@code length} bytes of {@code content} at {@code key}. */
    void put(String key, InputStream content, long length, String contentType);

    /** The stored object's size, or empty when there is none. */
    OptionalLong sizeOf(String key);

    /** Removes a write that turned out wrong; a missing object is not an error. */
    void delete(String key);

    /** Opens a multipart upload at {@code key}; its id is what the copy keeps to resume it. */
    String startUpload(String key, String contentType);

    /**
     * The parts the destination already holds for an open upload, in part-number order, or empty
     * when the upload is not open any more (completed, aborted or reaped).
     */
    Optional<List<UploadedPart>> uploadedParts(String key, String uploadId);

    /** Writes one part; {@code bytes} is the whole part. Returns its ETag. */
    String uploadPart(String key, String uploadId, int partNumber, byte[] bytes);

    void completeUpload(String key, String uploadId, List<MultipartPart> parts);

    /** Discards an open upload and its parts; Azure drops them itself, within a week. Already gone counts as done. */
    void abortUpload(String key, String uploadId);
}
