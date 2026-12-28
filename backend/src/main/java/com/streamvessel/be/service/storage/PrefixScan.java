package com.streamvessel.be.service.storage;

import com.streamvessel.be.controller.dto.S3ObjectBrief;
import java.util.List;

/**
 * Walks every object under a prefix, page by page, under a ceiling on both keys examined and
 * requests issued.
 *
 * The delimiter is null except in {@link #scanOneLevel}: rolling nested keys into common prefixes
 * would hide exactly what the caller is scanning for. A one-level walk's rolled-up sub-folders count
 * against the budget but are not visited.
 *
 * {@link Result#truncated()} is the honest answer to "did you look at all of it", and every caller
 * must relay it.
 */
public final class PrefixScan {

    /** S3's own per-request ceiling; asking for more in one call gets this many anyway. */
    private static final int PAGE_SIZE = 1000;

    /**
     * Requests one walk may make on top of what its key ceiling implies. A page may come back
     * short - empty, even - while still carrying a continuation token, so a budget spent only on
     * keys returned bounds the work not at all: a sparse prefix would walk until the backend ran
     * out of tokens, and one that repeats a token would never stop.
     */
    private static final int SPARE_REQUESTS = 10;

    private PrefixScan() {}

    /** Receives one page of keys. */
    @FunctionalInterface
    public interface PageVisitor {

        /**
         * @return false to end the walk here. Keys already returned in this page still count as
         *         scanned, and keys beyond it make the walk truncated.
         */
        boolean visit(List<S3ObjectBrief> objects);
    }

    /**
     * @param scanned   keys the walk examined
     * @param truncated keys remain under the prefix that it never looked at
     */
    public record Result(int scanned, boolean truncated) {}

    /**
     * A walk that can be resumed: {@code nextToken} is the position to continue from, null when the
     * listing ended. Separate from {@link Result}, whose {@code truncated} answers a different
     * question and answers it differently at the budget-exhausted exit.
     */
    public record Chunk(int scanned, String nextToken) {}

    /**
     * Where a walk stopped: the position it reached, and whether it stopped because its budget ran
     * out rather than because the listing or the visitor ended it.
     */
    private record Walk(int scanned, String token, boolean budgetSpent) {}

    public static Result scan(StorageGateway gw, String bucket, String prefix, int maxKeys, PageVisitor visitor) {
        return result(walk(gw, bucket, prefix, null, maxKeys, null, visitor));
    }

    /** As {@link #scan}, over the objects directly in {@code prefix} only (delimiter {@code /}). */
    public static Result scanOneLevel(
            StorageGateway gw, String bucket, String prefix, int maxKeys, PageVisitor visitor) {
        return result(walk(gw, bucket, prefix, "/", maxKeys, null, visitor));
    }

    private static Result result(Walk walk) {
        return new Result(walk.scanned(), walk.budgetSpent() || walk.token() != null);
    }

    /** As {@link #scan}, resumable: starts at {@code startToken} and reports where it stopped. */
    public static Chunk scanFrom(
            StorageGateway gw, String bucket, String prefix, int maxKeys, String startToken, PageVisitor visitor) {
        Walk walk = walk(gw, bucket, prefix, null, maxKeys, startToken, visitor);
        return new Chunk(walk.scanned(), walk.token());
    }

    private static Walk walk(
            StorageGateway gw,
            String bucket,
            String prefix,
            String delimiter,
            int maxKeys,
            String startToken,
            PageVisitor visitor) {
        int maxRequests = maxKeys / PAGE_SIZE + SPARE_REQUESTS;
        int scanned = 0;
        int requests = 0;
        String token = startToken;
        while (scanned < maxKeys && requests < maxRequests) {
            ObjectPage page = gw.listPage(bucket, prefix, delimiter, Math.min(maxKeys - scanned, PAGE_SIZE), token);
            requests++;
            // One level: S3 counts the rolled-up sub-folders against MaxKeys too, so they count here,
            // or a folder of few files and many sub-folders would spend the request budget unseen.
            scanned += page.objects().size()
                    + (delimiter == null ? 0 : page.commonPrefixes().size());
            token = page.nextContinuationToken();
            // The visitor must be asked first, or a stop on the final page would skip its keys.
            if (!visitor.visit(page.objects()) || token == null) {
                return new Walk(scanned, token, false);
            }
        }
        return new Walk(scanned, token, true);
    }
}
