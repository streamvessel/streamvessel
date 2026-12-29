package com.streamvessel.be.mcp.tool;

import com.streamvessel.be.mcp.McpProperties;
import com.streamvessel.be.mcp.McpToolException;
import com.streamvessel.be.mcp.TextTypes;
import com.streamvessel.be.mcp.dto.McpObjectContent;
import com.streamvessel.be.mcp.dto.McpObjectVersionContent;
import com.streamvessel.be.service.S3Service;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.nio.charset.StandardCharsets;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/** Decides whether an object comes back as text, as a sample, as a byte window, or as a link. */
@Slf4j
@Component
public class ObjectReader {

    /** Suffix window per requested tail line; the read is capped at the call's limit regardless. */
    private static final int TAIL_BYTES_PER_LINE = 4096;

    private final S3Service s3Service;
    private final McpProperties.Read readLimits;
    private final int linkExpirationMinutes;

    public ObjectReader(S3Service s3Service, McpProperties properties) {
        this.s3Service = s3Service;
        this.readLimits = properties.read();
        this.linkExpirationMinutes = properties.link().defaultExpirationMinutes();
    }

    /**
     * One call: the object it names, what the backend said about it, and the byte ceiling this
     * call runs under. Carried rather than threaded, so a per-call cap does not become another
     * parameter on every sampler.
     */
    private record Call(StorageGateway gw, String bucket, String key, Long size, String contentType, int limit) {}

    public McpObjectContent read(StorageGateway gw, String bucket, String key, ReadOptions options) {
        options.validate();

        ObjectMeta meta = s3Service.getObjectMetadata(gw, bucket, key);
        Call call = new Call(
                gw, bucket, key, meta.contentLength(), meta.contentType(), readLimits.clamp(options.maxBytes()));

        if (!TextTypes.isTextual(call.contentType())) {
            return link(call, "binary content — use the download URL");
        }
        if (options.byRange()) {
            return sampleRange(call, options.from(), options.length());
        }
        // Without a size this shortcut cannot fire, deliberately: the read below is capped anyway.
        if (!options.byLine() && call.size() != null && call.size() > call.limit()) {
            return link(
                    call,
                    ("too large to inline (%d bytes, limit %d) — pass head or tail to "
                                    + "sample it, or offset to read from the middle")
                            .formatted(call.size(), call.limit()));
        }
        return options.tail() != null ? sampleTail(call, options.tail()) : sampleHead(call, options.head());
    }

    /**
     * A raw byte window — the only way to reach the middle of an object, which neither head nor
     * tail can open. Deliberately not line-aligned: the caller asked for bytes.
     */
    private McpObjectContent sampleRange(Call call, long offset, Integer length) {
        // An empty object has no window to open, and every other read path answers "" for one -
        // a caller bounding its answers with length must not get an error on every empty file.
        if (call.size() != null && call.size() == 0) {
            return content(call, "", false, null);
        }
        if (call.size() != null && offset >= call.size()) {
            throw new McpToolException(("offset %d is at or past the end of the object, which is " + "%d bytes.")
                    .formatted(offset, call.size()));
        }
        int window = length == null ? call.limit() : Math.min(length, call.limit());
        byte[] bytes = readCapped(
                call.gw().getObjectRange(call.bucket(), call.key(), offset, lastByte(call, offset, window)),
                call,
                window);
        return content(
                call,
                new String(bytes, StandardCharsets.UTF_8),
                incomplete(call, offset, bytes.length, window),
                rangeNote(offset, bytes.length, call.size()));
    }

    /**
     * The inclusive end of the range to ask for. Computed by subtraction rather than
     * {@code offset + window}: with no Content-Length nothing bounds the offset, and the sum wraps
     * negative, which makes a Range header the server is entitled to ignore — answering with the
     * start of the object under a label naming the far end of it.
     */
    private static long lastByte(Call call, long offset, int window) {
        long ceiling = sizeOrMax(call) - 1;
        return offset + Math.max(0L, Math.min(window - 1L, ceiling - offset));
    }

    /** The object's length, or the widest one a range may name when the backend reported none. */
    private static long sizeOrMax(Call call) {
        return call.size() == null ? Long.MAX_VALUE : call.size();
    }

    /**
     * A byte window is not character-aligned, so either edge can cut a multi-byte character in half
     * and decode as U+FFFD. Stated rather than detected — an object may legitimately contain a
     * replacement character, and a guess about which one this is would be worse than a caveat.
     */
    private static String rangeNote(long from, int read, Long size) {
        if (read == 0) {
            return "No bytes were read at that offset.";
        }
        String where = size == null
                ? "Bytes %d to %d.".formatted(from, from + read - 1)
                : "Bytes %d to %d of %d.".formatted(from, from + read - 1, size);
        if (from == 0 && size != null && read >= size) {
            return where;
        }
        return where + " This is a raw byte window, so a multi-byte character at either edge may "
                + "come back as U+FFFD.";
    }

    private McpObjectContent sampleHead(Call call, Integer head) {
        byte[] bytes = readCapped(call.gw().getObject(call.bucket(), call.key()), call, call.limit());
        String body = new String(bytes, StandardCharsets.UTF_8);
        boolean partial = incomplete(call, 0, bytes.length, call.limit());
        int end = head == null ? body.length() : firstLinesEnd(body, head);
        String reason = null;
        if (partial && end == body.length()) {
            // The cap ended this sample, not the line count, so its last line is a fragment.
            int lastBreak = body.lastIndexOf('\n');
            if (lastBreak < 0) {
                // Kept, unlike tail's fragment: this window starts where the object does, so a
                // prefix of the first line is at least a true prefix.
                reason = ("The first line is longer than the %d bytes read here, so this is the "
                                + "start of it rather than a complete line.")
                        .formatted(call.limit());
            } else {
                end = lastBreak + 1;
            }
        }
        return content(call, body.substring(0, end), partial || end < body.length(), reason);
    }

    private McpObjectContent sampleTail(Call call, int tail) {
        Long size = call.size();
        // No size, no computable suffix range — and "" would claim the tail is empty.
        if (size == null) {
            throw new McpToolException(
                    "tail needs the object's size and this storage backend " + "reported none — use head instead.");
        }
        if (size == 0) {
            return content(call, "", false, null);
        }
        // A bounded suffix, not the whole object: reading a forward-only stream to EOF is how tail
        // on a 4GB log becomes a 4GB transfer. Long, because tail above ~524k overflows int.
        long window = Math.min(size, Math.min(call.limit(), (long) tail * TAIL_BYTES_PER_LINE));
        boolean partialWindow = window < size;
        // One byte earlier than the window: that probe byte is the only thing separating a window
        // that opens mid-line from one that opens on a line boundary, and the two need opposite
        // treatment below.
        long from = partialWindow ? size - window - 1 : size - window;
        int limit = (int) (partialWindow ? window + 1 : window);
        byte[] bytes = readCapped(call.gw().getObjectRange(call.bucket(), call.key(), from, size - 1), call, limit);
        // The probe byte may be a UTF-8 continuation byte, so it is never decoded. Comparing raw
        // bytes to '\n' is safe: UTF-8 keeps every non-ASCII byte above 0x7F.
        int offset = partialWindow && bytes.length > 0 ? 1 : 0;
        boolean opensOnALineBoundary = !partialWindow || (bytes.length > 0 && bytes[0] == '\n');
        String text = new String(bytes, offset, bytes.length - offset, StandardCharsets.UTF_8);
        int start = lastLinesStart(text, tail);
        if (!opensOnALineBoundary) {
            // The window opened mid-line, so its first line is a fragment. A boundary-aligned
            // window has none to drop, and dropping one anyway discards a complete line.
            int firstBreak = text.indexOf('\n');
            start = firstBreak < 0 ? text.length() : Math.max(start, firstBreak + 1);
            if (start == text.length()) {
                throw new McpToolException(noCompleteLine(call, window));
            }
        }
        return content(call, text.substring(start), partialWindow || start > 0, null);
    }

    /** The three fields every answer repeats, spelt once so a fourth is a one-line change. */
    private static McpObjectContent content(Call call, String body, boolean truncated, String reason) {
        return new McpObjectContent(call.key(), call.size(), call.contentType(), body, truncated, null, reason);
    }

    /**
     * The window holds one fragment of an over-long trailing line and nothing else — {@code
     * content: ""} would claim the tail is empty, and the fragment cannot stand in for it.
     * Reachable with {@code tail=1} on a file whose last line runs past 4KB.
     */
    private static String noCompleteLine(Call call, long window) {
        String widen = window < call.limit()
                ? " Asking for more lines widens that window, up to %d bytes.".formatted(call.limit())
                : "";
        return ("This object's last line is longer than the %d bytes tail reads, so there is no "
                        + "complete line to return. Use head, or create_download_link for the whole "
                        + "object.%s")
                .formatted(window, widen);
    }

    /**
     * Offset just past the first {@code n} lines, as {@code head -n} counts them — a trailing
     * newline terminates the last line rather than starting an empty one.
     */
    private static int firstLinesEnd(String text, int n) {
        int cursor = 0;
        for (int i = 0; i < n; i++) {
            int newline = text.indexOf('\n', cursor);
            if (newline < 0) {
                return text.length();
            }
            cursor = newline + 1;
        }
        return cursor;
    }

    /**
     * Offset of the first of the last {@code n} lines, as {@code tail -n} counts them — the
     * trailing newline belongs to the final line, so it neither adds a line nor consumes a slot.
     */
    private static int lastLinesStart(String text, int n) {
        int cursor = text.endsWith("\n") ? text.length() - 1 : text.length();
        for (int i = 0; i < n; i++) {
            int newline = text.lastIndexOf('\n', cursor - 1);
            if (newline < 0) {
                return 0;
            }
            cursor = newline;
        }
        return cursor + 1;
    }

    private McpObjectContent link(Call call, String reason) {
        int minutes = call.gw().effectivePresignMinutes(linkExpirationMinutes);
        String url = s3Service.getPresignedLinkByKey(call.gw(), call.bucket(), call.key(), minutes);
        // The expiry travels with the URL, or the model hands the link on as a durable one.
        return new McpObjectContent(
                call.key(),
                call.size(),
                call.contentType(),
                null,
                false,
                url,
                "%s. The URL expires in %d minutes.".formatted(reason, minutes));
    }

    /**
     * One old version's text whole, or as much of it as {@code maxBytes} allows and marked
     * truncated; a binary version comes back as a download link for that version. No head, tail or
     * byte window: an old version is read to be compared or restored, and either wants its start.
     */
    public McpObjectVersionContent readVersion(
            StorageGateway gw, String bucket, String key, String versionId, Integer maxBytes) {
        ObjectMeta meta = gw.getObjectVersionMetadata(bucket, key, versionId);
        Call call = new Call(gw, bucket, key, meta.contentLength(), meta.contentType(), readLimits.clamp(maxBytes));
        if (!TextTypes.isTextual(call.contentType())) {
            int minutes = gw.effectivePresignMinutes(linkExpirationMinutes);
            String url = s3Service.getVersionLink(gw, bucket, key, versionId, minutes, false);
            return new McpObjectVersionContent(
                    key,
                    versionId,
                    call.size(),
                    call.contentType(),
                    null,
                    false,
                    url,
                    "binary content — use the download URL. The URL expires in %d minutes.".formatted(minutes));
        }
        byte[] bytes = readCapped(gw.getObjectVersion(bucket, key, versionId), call, call.limit());
        boolean partial = incomplete(call, 0, bytes.length, call.limit());
        String note = partial
                ? "Only the first %d bytes; create_version_download_link gives the whole version."
                        .formatted(bytes.length)
                : null;
        return new McpObjectVersionContent(
                key,
                versionId,
                call.size(),
                call.contentType(),
                new String(bytes, StandardCharsets.UTF_8),
                partial,
                null,
                note);
    }

    /**
     * The whole object, or a refusal when it is bigger than the configured ceiling. Unlike
     * {@link #read} it never answers with a link: a resource read has nowhere to put one, and half a
     * file returned as if it were the file is the worse answer.
     *
     * Reads one byte past the ceiling rather than trusting a Content-Length, so a backend that
     * reports none is bounded too.
     */
    public byte[] readWhole(StorageGateway gw, String bucket, String key) {
        int limit = readLimits.clamp(null);
        Call call = new Call(gw, bucket, key, null, null, limit);
        byte[] bytes = readCapped(gw.getObject(bucket, key), call, limit + 1);
        if (bytes.length > limit) {
            throw new McpToolException(("That object is larger than the %d bytes this can return. "
                            + "Use read_object with offset and length to take part of it, or "
                            + "create_download_link for the whole thing.")
                    .formatted(limit));
        }
        return bytes;
    }

    /**
     * {@code limit} is the caller's own window: a tail's is one byte wider than the call's cap
     * (the boundary probe) and must not be truncated back to it.
     *
     * <p>The gateway translates only request <em>initiation</em>, so a drain failure arrives raw —
     * and must be rethrown without a cause, or Spring AI relays the SDK's message instead.
     */
    private static byte[] readCapped(StoredObjectContent content, Call call, int limit) {
        byte[] bytes;
        try {
            bytes = content.content().readNBytes(limit);
        } catch (Exception e) {
            release(content, true, call);
            log.warn("MCP object read failed (bucket={}, key={})", call.bucket(), call.key(), e);
            throw new McpToolException("The object could not be read.");
        }
        // A short read means EOF, so close() drains nothing and the connection is reusable; a
        // full read may have left a body behind that close() would drain in full.
        release(content, bytes.length >= limit, call);
        return bytes;
    }

    /** Letting go of the body is never worth failing a read that already produced its answer. */
    private static void release(StoredObjectContent content, boolean abort, Call call) {
        try {
            if (abort) {
                content.abort();
            } else {
                content.close();
            }
        } catch (Exception e) {
            log.warn("MCP object stream release failed (bucket={}, key={})", call.bucket(), call.key(), e);
        }
    }

    /**
     * Did this read stop before the object did? Bytes against the object's byte length — never
     * {@code String.length()}, which counts UTF-16 units and would report every fully-read
     * non-ASCII object as truncated. Without a Content-Length, "we filled the window" is the only
     * signal available.
     *
     * @param from   where the window opened; 0 for a whole-object read
     * @param window the most this read could have returned
     */
    private static boolean incomplete(Call call, long from, int read, int window) {
        return call.size() == null ? read >= window : from + read < call.size();
    }
}
