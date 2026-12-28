package com.streamvessel.be.mcp;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * The tool limits, the session cap, the per-token rate ceiling and the dedicated MCP host's URL
 * ({@code publicUrl}, blank for none; see McpEndpoints) under {@code app.mcp}. Each default lives here and nowhere
 * else — {@code @DefaultValue} keeps the property optional, so an unset environment degrades to the
 * documented value instead of failing startup. Unrelated to {@code spring.ai.mcp.*}, which is pinned in every
 * properties file because there the defaults are the hazard (see docs/design-notes/mcp-server.md).
 */
@ConfigurationProperties(prefix = "app.mcp")
public record McpProperties(
        @DefaultValue Read read,
        @DefaultValue Write write,
        @DefaultValue Listing list,
        @DefaultValue Scan scan,
        @DefaultValue DeletePrefix deletePrefix,
        @DefaultValue CopyPrefix copyPrefix,
        @DefaultValue Link link,
        @DefaultValue Multipart multipart,
        @DefaultValue Session session,
        @DefaultValue Rate rate,
        @DefaultValue("") String publicUrl) {

    /**
     * @param maxBytes ceiling on what {@code read_object} inlines before handing back a link. 64
     *                 KiB is roughly 16k tokens in a single tool result — the cost is paid by the
     *                 caller's context window, not by this server, and it is paid on every later
     *                 turn of the conversation too.
     */
    public record Read(@DefaultValue("65536") int maxBytes) {

        /** A per-call ceiling may only lower the configured one: a tool argument must not be able
         *  to ask for a larger answer than the deployment allows. */
        public int clamp(Integer requested) {
            return Math.clamp(requested == null ? maxBytes : requested, 1, maxBytes);
        }
    }

    /**
     * @param maxBytes ceiling on a {@code write_object} payload — larger content goes by link. Not
     *                 lowered alongside {@code Read}: this bounds a tool argument, which
     *                 the model wrote and has therefore already spent its context on, so a smaller
     *                 cap would refuse work without saving anything
     */
    public record Write(@DefaultValue("262144") int maxBytes) {}

    /**
     * @param defaultMaxKeys page size when {@code list_objects} is called without one
     * @param maxKeys        upper clamp; 0 or negative is an S3 error, not an empty page. Below
     *                       S3's own 1000, because a page is a tool result: the ceiling that
     *                       matters is what a model can afford to read, not what one request can
     *                       carry
     */
    public record Listing(
            @DefaultValue("100") int defaultMaxKeys,
            @DefaultValue("500") int maxKeys) {

        /** Both ends matter: an absent count takes the default, and 0 or a negative is an S3 error
         *  rather than an empty page. */
        public int clamp(Integer requested) {
            return Math.clamp(requested == null ? defaultMaxKeys : requested, 1, maxKeys);
        }
    }

    /** @param maxKeys keys one {@code find_objects} or {@code stat_prefix} run may examine before it
     *                 stops and reports truncation — a ceiling on what a read costs, where
     *                 {@code DeletePrefix} is one on the blast radius of a destructive call */
    public record Scan(@DefaultValue("10000") int maxKeys) {}

    /** @param maxObjects ceiling on one {@code delete_prefix} run, after which it reports truncation */
    public record DeletePrefix(@DefaultValue("10000") int maxObjects) {}

    /**
     * @param maxObjects ceiling on one {@code copy_prefix} or {@code move_prefix} run. Far below
     *                   {@code DeletePrefix}'s and for a different reason: a copy is one request
     *                   per object where a batch delete is one per thousand, so this bounds the
     *                   wall-clock of a single tool call rather than its blast radius
     */
    public record CopyPrefix(@DefaultValue("500") int maxObjects) {}

    /**
     * @param defaultExpirationMinutes 15, not the REST default of 180: unauthenticated bearer URLs
     *                                 that land in a model's context and a client's chat log
     * @param maxExpirationMinutes     the longest a caller may ask for — 60, mirroring the cap a
     *                                 share recipient already gets on every presign
     */
    public record Link(
            @DefaultValue("15") int defaultExpirationMinutes,
            @DefaultValue("60") int maxExpirationMinutes) {

        /** Clamped rather than refused, because {@code McpLink} reports the lifetime the URL
         *  actually has: an over-long request cannot be misreported to the user. */
        public int clamp(Integer requested) {
            return Math.clamp(requested == null ? defaultExpirationMinutes : requested, 1, maxExpirationMinutes);
        }
    }

    /**
     * @param maxPartsPerCall part URLs one {@code presign_upload_parts} answer carries. Far below
     *                        the REST path's 100: a presigned URL is several hundred characters, and
     *                        a hundred of them is most of what a model can afford to read in one
     *                        result, the same budget {@code Read} bounds
     * @param maxUploadsListed unfinished uploads one {@code list_multipart_uploads} answer carries
     * @param maxAbortsPerCall entries one {@code abort_unfinished_uploads} call takes. One outcome
     *                         row per entry is re-read on every later turn, the same budget; 50
     *                         matches {@code maxUploadsListed} so one listing feeds one abort call
     */
    public record Multipart(
            @DefaultValue("20") int maxPartsPerCall,
            @DefaultValue("50") int maxUploadsListed,
            @DefaultValue("50") int maxAbortsPerCall) {}

    /**
     * @param perMinute   sustained tool calls one token may make
     * @param burst       how many it may make at once before the sustained rate applies
     * @param maxInFlight tool calls one token may have running at the same time — a ceiling on
     *                    concurrency, where {@code perMinute} is one on rate
     * @param idleTtl     how long a token's budget survives with no calls before it is forgotten.
     *                    Zero forgets every budget on every call, which disables the limit.
     */
    public record Rate(
            @DefaultValue("120") int perMinute,
            @DefaultValue("30") int burst,
            @DefaultValue("4") int maxInFlight,
            @DefaultValue("10m") Duration idleTtl) {}

    /**
     * @param maxPerToken concurrent sessions one token may hold, at least 1; a new one beyond it
     *                    ends the token's least recently used idle session (see
     *                    {@code McpSessionCapFilter})
     * @param idleTtl     how long a session may go unused before it leaves the count; it is not
     *                    ended then, so a client that pauses keeps it
     * @param endAfterIdle how long after its last request began a session is ended, open listening
     *                    stream or not, give or take the minute between sweeps. Must exceed the
     *                    keep-alive interval, or startup fails
     */
    public record Session(
            @DefaultValue("8") int maxPerToken,
            @DefaultValue("10m") Duration idleTtl,
            @DefaultValue("10m") Duration endAfterIdle) {}
}
