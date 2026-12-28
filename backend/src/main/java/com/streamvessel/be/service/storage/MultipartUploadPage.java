package com.streamvessel.be.service.storage;

import java.util.List;

/**
 * One page of open multipart uploads.
 *
 * @param uploads            the rows on this page, already filtered for the caller's grant where a
 *                           decorator applies one.
 * @param truncated          the provider's own flag, not a count of the rows returned.
 * @param nextKeyMarker      where the next page starts, as the provider handed it back; null when
 *                           {@code truncated} is false or the provider sent none.
 * @param nextUploadIdMarker the second half of that position; null on the same terms.
 */
public record MultipartUploadPage(
        List<MultipartUploadSummary> uploads, boolean truncated, String nextKeyMarker, String nextUploadIdMarker) {

    /** A page with no successor position: the last one, or one from a provider that sent no markers. */
    public MultipartUploadPage(List<MultipartUploadSummary> uploads, boolean truncated) {
        this(uploads, truncated, null, null);
    }
}
