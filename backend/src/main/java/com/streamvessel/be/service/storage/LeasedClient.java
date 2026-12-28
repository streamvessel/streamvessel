package com.streamvessel.be.service.storage;

import java.util.function.Function;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.presigner.S3Presigner;

/**
 * A client leased for one call. Never hold this past the call it was obtained for — for a
 * streamed read, that means until the returned {@link StoredObjectContent} is closed or aborted,
 * not until the initiating call returns. {@link #close()} must be called exactly once.
 */
public interface LeasedClient extends AutoCloseable {

    S3Client client();

    Function<String, S3Presigner> presigners();

    /** Ceiling on a presigned URL's lifetime, read per signature; a role session lowers it as it ages. */
    int maxPresignMinutes();

    @Override
    void close();
}
