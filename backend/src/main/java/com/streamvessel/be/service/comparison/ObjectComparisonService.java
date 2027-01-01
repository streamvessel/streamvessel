package com.streamvessel.be.service.comparison;

import com.streamvessel.be.mcp.TextTypes;
import com.streamvessel.be.service.comparison.ObjectComparison.NotComparable;
import com.streamvessel.be.service.storage.MultipartETag;
import com.streamvessel.be.service.storage.ObjectMeta;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.StorageGateway;
import com.streamvessel.be.service.storage.StoredObjectContent;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.Arrays;
import java.util.Locale;
import java.util.Set;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

/**
 * Compares two files, or versions of files, without handing either back whole: each side is read
 * up to a byte ceiling, and two texts are diffed on {@link TextDiffRunner}'s own threads.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ObjectComparisonService {

    /** Names whose files are text whatever type they were uploaded with. */
    private static final Set<String> TEXT_EXTENSIONS = Set.of(
            "txt",
            "md",
            "markdown",
            "rst",
            "adoc",
            "csv",
            "tsv",
            "log",
            "json",
            "jsonl",
            "ndjson",
            "yaml",
            "yml",
            "toml",
            "ini",
            "cfg",
            "conf",
            "properties",
            "env",
            "xml",
            "html",
            "htm",
            "css",
            "scss",
            "svg",
            "js",
            "mjs",
            "cjs",
            "ts",
            "tsx",
            "jsx",
            "java",
            "kt",
            "kts",
            "gradle",
            "py",
            "rb",
            "go",
            "rs",
            "c",
            "h",
            "cc",
            "cpp",
            "hpp",
            "cs",
            "php",
            "swift",
            "scala",
            "sh",
            "bash",
            "zsh",
            "ps1",
            "bat",
            "sql",
            "tf",
            "tfvars",
            "hcl",
            "graphql",
            "proto",
            "lock",
            "diff",
            "patch",
            "srt",
            "vtt");

    private static final Set<String> TEXT_NAMES = Set.of(
            "dockerfile", "makefile", "readme", "license", "notice", "changelog", "procfile", "gemfile", "jenkinsfile");

    /** Types that say nothing about the content, so the name and the bytes decide. */
    private static final Set<String> UNDECLARED_TYPES =
            Set.of("application/octet-stream", "binary/octet-stream", "application/unknown", "application/x-binary");

    private final TextDiffRunner textDiffRunner;

    /**
     * Reads one side: its HEAD, then up to {@code limit} + 1 bytes, so an over-ceiling file with no
     * Content-Length is caught as well. The GET of the current file is pinned to the ETag the HEAD
     * returned, so what the answer says about the file describes the bytes that were read. A file
     * replaced in between is read again once, then refused.
     *
     * @param versionId the version to read, or null for the current file
     * @throws ObjectChangingException when the file changed under both reads
     */
    public ComparedObject read(StorageGateway gateway, String bucket, String key, String versionId, int limit) {
        for (int attempt = 1; ; attempt++) {
            ObjectMeta meta = versionId == null
                    ? gateway.getObjectMetadata(bucket, key)
                    : gateway.getObjectVersionMetadata(bucket, key, versionId);
            Long size = meta.contentLength();
            if (size != null && size > limit) {
                return side(key, meta, size, null);
            }
            byte[] bytes = null;
            boolean replaced;
            try {
                StoredObjectContent content = versionId == null
                        ? gateway.getObject(bucket, key, meta.eTag())
                        : gateway.getObjectVersion(bucket, key, versionId);
                bytes = readCapped(content, limit + 1);
                // A provider that ignores If-Match on a GET still shows a replaced file by its length,
                // so that is checked before the ceiling: a file that grew is read again.
                replaced = versionId == null && size != null && size != bytes.length;
                if (!replaced && bytes.length > limit) {
                    return side(key, meta, size, null);
                }
            } catch (StorageException storageError) {
                if (versionId != null || !storageError.isPreconditionFailed()) {
                    throw storageError;
                }
                replaced = true;
            }
            if (!replaced) {
                return side(key, meta, (long) bytes.length, bytes);
            }
            if (attempt > 1) {
                throw new ObjectChangingException();
            }
        }
    }

    private static ComparedObject side(String key, ObjectMeta meta, Long size, byte[] bytes) {
        return new ComparedObject(key, size, meta.eTag(), meta.lastModified(), meta.contentType(), bytes);
    }

    /**
     * Compares two sides read by {@link #read}. Bytes decide {@code identical}; two texts are then
     * diffed line by line.
     *
     * @throws DiffPoolFullException when every diff thread is busy and the queue is full
     */
    public ObjectComparison compare(ComparedObject from, ComparedObject to, ComparisonSettings settings) {
        Boolean sameEtag = from.eTag() == null || to.eTag() == null
                ? null
                : MultipartETag.normalise(from.eTag()).equalsIgnoreCase(MultipartETag.normalise(to.eTag()));
        if (from.tooLarge() || to.tooLarge()) {
            return new ObjectComparison(NotComparable.TOO_LARGE, null, sameEtag, null);
        }
        boolean identical = Arrays.equals(from.bytes(), to.bytes());
        DecodedText fromText = textOf(from);
        DecodedText toText = textOf(to);
        if (fromText == null || toText == null) {
            return new ObjectComparison(NotComparable.NOT_TEXT, identical, sameEtag, null);
        }
        if (identical) {
            return new ObjectComparison(
                    null,
                    true,
                    sameEtag,
                    TextDiffResult.identical(TextDiff.Lines.count(fromText.text()), settings.summaryOnly()));
        }
        TextDiffResult diff = textDiffRunner.run(new TextDiffRequest(fromText, toText, settings));
        return new ObjectComparison(diff.tooDifferent() ? NotComparable.TOO_DIFFERENT : null, false, sameEtag, diff);
    }

    /**
     * The side as text, or null. A declared text type, a text name or a type that declares nothing
     * lets the bytes decide; any other declared type (an image, a PDF) is not text.
     */
    private static DecodedText textOf(ComparedObject side) {
        if (!TextTypes.isTextual(side.contentType()) && !isTextName(side.key()) && !isUndeclared(side.contentType())) {
            return null;
        }
        return DecodedText.of(side.bytes());
    }

    private static boolean isTextName(String key) {
        String name = key.substring(key.lastIndexOf('/') + 1).toLowerCase(Locale.ROOT);
        int dot = name.lastIndexOf('.');
        if (dot < 0) {
            return TEXT_NAMES.contains(name);
        }
        // ".env", ".gitignore": a name that is all extension is a dotfile, and dotfiles are text.
        return dot == 0 || TEXT_EXTENSIONS.contains(name.substring(dot + 1));
    }

    private static boolean isUndeclared(String contentType) {
        if (contentType == null || contentType.isBlank()) {
            return true;
        }
        return UNDECLARED_TYPES.contains(contentType.split(";")[0].trim().toLowerCase(Locale.ROOT));
    }

    private static byte[] readCapped(StoredObjectContent content, int limit) {
        byte[] bytes;
        try {
            bytes = content.content().readNBytes(limit);
        } catch (IOException readError) {
            release(content, true);
            throw new UncheckedIOException("A compared file could not be read", readError);
        }
        // A short read reached the end, so closing drains nothing; a full one may leave a body
        // behind that closing would read to its end.
        release(content, bytes.length >= limit);
        return bytes;
    }

    private static void release(StoredObjectContent content, boolean abort) {
        try {
            if (abort) {
                content.abort();
            } else {
                content.close();
            }
        } catch (IOException releaseError) {
            log.warn("A compared file's stream could not be released", releaseError);
        }
    }
}
