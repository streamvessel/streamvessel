package com.streamvessel.be.recording.archive;

import com.streamvessel.be.recording.CompanyConnectionsOffException;
import com.streamvessel.be.recording.MissingSourceUsersException;
import com.streamvessel.be.recording.ReauthorizeRequiredException;
import com.streamvessel.be.recording.RecordingDownload;
import com.streamvessel.be.recording.RecordingSource;
import com.streamvessel.be.recording.RecordingSources;
import com.streamvessel.be.recording.SourceFile;
import com.streamvessel.be.recording.SourceRecording;
import com.streamvessel.be.recording.token.OAuthConnectionToken;
import com.streamvessel.be.recording.token.OAuthConnectionTokenRepository;
import com.streamvessel.be.repository.entity.Connector;
import com.streamvessel.be.service.storage.MultipartPart;
import com.streamvessel.be.service.storage.StorageException;
import com.streamvessel.be.service.storage.UploadedPart;
import com.streamvessel.be.util.Sha256;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * One run of an archive rule: copy, then trash. A file is copied once, a failed one retried on later
 * runs up to {@link #MAX_ATTEMPTS}, and trashed at the provider only after its copy is verified and
 * {@code trashAfterDays} have passed. What to copy comes from the rule's {@link RecordingSource};
 * everything about the copy itself lives here. The design notes hold the rules.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ArchiveRunner {

    static final int MAX_ATTEMPTS = 5;
    /**
     * A recording listed without all its files is asked for them unless every file this rule holds
     * for it is finished and it started longer ago than this: by then the provider has produced
     * whatever files it will (a Webex transcript comes some minutes after the recording).
     */
    static final Duration DETAILS_SETTLED = Duration.ofDays(2);

    /** How far before the watermark a walk starts again, for recordings the provider finished late. */
    static final int WATERMARK_OVERLAP_DAYS = 3;

    /**
     * Above this a file goes up in parts of this size, so a copy cut short can resume. 16 MiB is the
     * gateway's own part size; 10,000 of them are 160 GiB, past any recording.
     */
    static final int PART_SIZE = 16 * 1024 * 1024;
    /** Pauses before each retry of a copy within one run; the next run resumes after the last. */
    static final List<Duration> RETRY_PAUSES =
            List.of(Duration.ofSeconds(5), Duration.ofSeconds(30), Duration.ofMinutes(2));

    private static final int MAX_ERROR = 1000;
    private static final int MAX_KEY = 2048;

    private final RecordingSources sources;
    private final OAuthConnectionTokenRepository tokens;
    private final ArchiveDestinations destinations;
    private final ArchiveItemRepository items;
    private final ArchiveRuleRepository rules;
    private final Clock clock;

    /** Package-private, like {@link #pause}, for tests. */
    int partSize = PART_SIZE;

    Pause pause = duration -> Thread.sleep(duration);

    interface Pause {
        void sleep(Duration duration) throws InterruptedException;
    }

    /**
     * What a run did. {@code clean} means the copy sweep had no failure, so the watermark may move.
     * {@code usersMissing}: the provider no longer has some of the rule's users ({@code error} names
     * them), and the others were archived, so the run is partial rather than failed; it does not hold
     * the watermark back, since a deleted user has nothing new to catch up on.
     */
    public record Result(int copied, int trashed, int failed, boolean clean, String error, boolean usersMissing) {

        public Result(int copied, int trashed, int failed, boolean clean, String error) {
            this(copied, trashed, failed, clean, error, false);
        }

        public String status() {
            if (error == null && failed == 0) {
                return "OK";
            }
            return copied + trashed > 0 || usersMissing ? "PARTIAL" : "FAILED";
        }
    }

    /**
     * The bytes were wrong, not cut short: the provider sent other than its listed size, or the stored object
     * differs. Retrying cannot help, so the upload is discarded and the next attempt starts at byte 0.
     */
    static class SizeMismatchException extends IOException {
        SizeMismatchException(String message) {
            super(message);
        }
    }

    /** Thrown when another worker took the rule over; the run stops where it is. */
    static class LostClaimException extends RuntimeException {
        LostClaimException() {
            super("The archive rule was claimed by another worker");
        }
    }

    public Result run(ArchiveRule rule, String workerId) {
        RecordingSource source = sourceOf(rule);
        Run run = new Run(rule, workerId, source);
        try {
            String missing = null;
            try {
                run.copySweep();
            } catch (MissingSourceUsersException e) {
                missing = truncate(e.getMessage());
            }
            run.trashStep();
            return new Result(run.copied, run.trashed, run.failed, run.copyFailures == 0, missing, missing != null);
        } catch (ReauthorizeRequiredException e) {
            return new Result(
                    run.copied, run.trashed, run.failed, false, source.displayName() + " needs you to sign in again");
        } catch (CompanyConnectionsOffException | ArchiveDestinations.TokenExpiredException e) {
            return new Result(run.copied, run.trashed, run.failed, false, e.getMessage());
        } catch (LostClaimException e) {
            throw e;
        } catch (RuntimeException e) {
            log.warn("Archive rule {} run failed", rule.getId(), e);
            return new Result(run.copied, run.trashed, run.failed, false, truncate(describe(e)));
        }
    }

    /** The provider whose tokens the rule's source connection holds; claimed rules always have them. */
    private RecordingSource sourceOf(ArchiveRule rule) {
        String provider = tokens.findById(rule.getSourceConnectionId())
                .map(OAuthConnectionToken::getProvider)
                .orElseThrow(() -> new IllegalStateException("Archive rule " + rule.getId() + " has no source grant"));
        return sources.require(Connector.fromWireName(provider));
    }

    private final class Run {
        private final ArchiveRule rule;
        private final String workerId;
        private final RecordingSource provider;
        private final String name;
        private final UUID source;
        private final Set<String> kinds;
        private final Map<String, ArchiveDestination> opened = new HashMap<>();
        private int copied;
        private int trashed;
        private int failed;
        private int copyFailures;

        Run(ArchiveRule rule, String workerId, RecordingSource provider) {
            this.rule = rule;
            this.workerId = workerId;
            this.provider = provider;
            this.name = provider.displayName();
            this.source = rule.getSourceConnectionId();
            this.kinds = Set.copyOf(ArchiveService.split(rule.getKinds()));
        }

        void copySweep() {
            ArchiveDestination destination =
                    destination(rule.getDestinationConnectionId(), rule.getDestinationBucket());
            LocalDate today = LocalDate.now(clock.withZone(ZoneOffset.UTC));
            LocalDate from = rule.getArchiveFrom();
            if (rule.getWatermark() != null) {
                LocalDate resume = rule.getWatermark().minusDays(WATERMARK_OVERLAP_DAYS);
                from = resume.isAfter(from) ? resume : from;
            }
            Instant notBefore =
                    rule.getArchiveFrom().atStartOfDay(ZoneOffset.UTC).toInstant();
            provider.walk(rule, from, today, notBefore, recording -> copyRecording(recording, destination));
        }

        private void copyRecording(SourceRecording listed, ArchiveDestination destination) {
            SourceRecording recording = listed;
            if (!listed.complete()) {
                if (settled(listed)) {
                    return;
                }
                recording = provider.details(source, listed);
            }
            String folder = recording.folderName();
            String parent = rule.getDestinationPrefix() + recording.parent();
            List<SourceFile> wanted = recording.files().stream()
                    .filter(f -> f.id() != null && kinds.contains(f.kind()))
                    .toList();
            if (wanted.isEmpty()) {
                return;
            }
            List<String> ids = wanted.stream().map(f -> f.id()).toList();
            Map<String, ArchiveItem> known = items.findByRuleIdAndFileIdIn(rule.getId(), ids).stream()
                    .collect(Collectors.toMap(ArchiveItem::getFileId, Function.identity()));
            List<SourceFile> pending =
                    wanted.stream().filter(f -> !finished(known.get(f.id()))).toList();
            if (pending.isEmpty()) {
                return;
            }
            // Same topic, same start minute: same folder. The later recording gets a suffix rather
            // than overwriting the earlier one.
            if (keysTaken(recording, wanted, parent + folder + "/")) {
                folder = folder + " [" + Sha256.hex(recording.id()).substring(0, 8) + "]";
            }
            String base = parent + folder + "/";
            for (SourceFile file : pending) {
                copyFile(recording, file, known.get(file.id()), base + file.name(), destination);
            }
        }

        /** Every file this rule holds for the recording is finished, and the recording is old enough to stay so. */
        private boolean settled(SourceRecording listed) {
            if (listed.startTime() == null
                    || listed.startTime().isAfter(clock.instant().minus(DETAILS_SETTLED))) {
                return false;
            }
            List<ArchiveItem> held = items.findByRuleIdAndRecordingId(rule.getId(), listed.id());
            return !held.isEmpty() && held.stream().allMatch(Run::finished);
        }

        /** Copied, trashed, deleted, or past its attempts: nothing more to do for it. */
        private static boolean finished(ArchiveItem item) {
            return item != null
                    && (ArchiveItem.COPIED.equals(item.getStatus())
                            || removed(item)
                            || item.getAttempts() >= MAX_ATTEMPTS);
        }

        private boolean keysTaken(SourceRecording recording, List<SourceFile> files, String base) {
            List<String> keys =
                    files.stream().map(f -> truncate(base + f.name(), MAX_KEY)).toList();
            return items.existsByRuleIdAndDestinationKeyInAndRecordingIdNot(rule.getId(), keys, recording.id());
        }

        private void copyFile(
                SourceRecording recording,
                SourceFile listed,
                ArchiveItem existing,
                String key,
                ArchiveDestination destination) {
            ArchiveItem item = existing;
            if (item == null) {
                item = new ArchiveItem();
                item.setRuleId(rule.getId());
                item.setFileId(listed.id());
                item.setAttempts(0);
            }
            String storedKey = truncate(key, MAX_KEY);
            // An upload opened for another destination cannot resume here; abort it, not leave it billed.
            if (item.getUploadId() != null
                    && !(storedKey.equals(item.getDestinationKey())
                            && rule.getDestinationConnectionId().equals(item.getDestinationConnectionId())
                            && rule.getDestinationBucket().equals(item.getDestinationBucket()))) {
                abandonUpload(item);
            }
            item.setSourceUserId(recording.userId());
            item.setRecordingId(recording.id());
            item.setName(truncate(listed.name(), 512));
            item.setDestinationConnectionId(rule.getDestinationConnectionId());
            item.setDestinationBucket(rule.getDestinationBucket());
            item.setDestinationKey(storedKey);
            item.setRecordingStart(listed.recordingStart() != null ? listed.recordingStart() : recording.startTime());
            try {
                SourceFile file =
                        listed.size() >= 0 ? listed : listed.withSize(provider.size(source, recording, listed));
                item.setSize(file.size());
                copyWithRetries(item, recording, file, key, destination);
                item.setStatus(ArchiveItem.COPIED);
                item.setCopiedAt(clock.instant());
                item.setError(null);
                item.setUploadId(null);
                copied++;
            } catch (ReauthorizeRequiredException | LostClaimException e) {
                // The item stays COPYING with its upload open: whoever runs the rule next resumes it.
                throw e;
            } catch (RuntimeException | IOException e) {
                item.setStatus(ArchiveItem.FAILED);
                item.setAttempts(item.getAttempts() + 1);
                item.setError(truncate(describe(e)));
                failed++;
                copyFailures++;
                // Kept open, the next run resumes it; given up on, nothing may stay billed.
                if (item.getAttempts() >= MAX_ATTEMPTS) {
                    abandonUpload(item);
                }
            }
            item.setUpdatedAt(clock.instant());
            items.save(item);
            heartbeat();
        }

        /**
         * One copy, retried within the run after a transient failure with the pauses of
         * {@link #RETRY_PAUSES}. A multipart copy resumes on each retry; a size mismatch starts over.
         */
        private void copyWithRetries(
                ArchiveItem item,
                SourceRecording recording,
                SourceFile file,
                String key,
                ArchiveDestination destination)
                throws IOException {
            for (int attempt = 0; ; attempt++) {
                try {
                    if (file.size() > partSize) {
                        copyInParts(item, recording, file, key, destination);
                    } else {
                        copyWhole(recording, file, key, destination);
                    }
                    verifyStored(file.size(), key, destination);
                    return;
                } catch (SizeMismatchException e) {
                    abandonUpload(item);
                    throw e;
                } catch (ReauthorizeRequiredException | LostClaimException e) {
                    throw e;
                } catch (IOException | RuntimeException e) {
                    if (attempt >= RETRY_PAUSES.size() || !isTransient(e, provider)) {
                        throw e;
                    }
                    log.info("Archive copy of {} failed ({}); retrying", key, describe(e));
                    sleep(RETRY_PAUSES.get(attempt), e);
                    heartbeat();
                }
            }
        }

        /** A file of one part or less: one PUT, which nothing would gain from resuming. */
        private void copyWhole(SourceRecording recording, SourceFile file, String key, ArchiveDestination destination)
                throws IOException {
            long size = file.size();
            try (RecordingDownload download = openDownload(recording, file, 0)) {
                ExactLengthInputStream body = body(download, 0, size, name);
                destination.put(key, body, size, contentType(file));
                try {
                    requireExhausted(body, size, name);
                } catch (SizeMismatchException e) {
                    destination.delete(key);
                    throw e;
                }
            }
        }

        /**
         * A multipart copy that resumes after the full-size parts the destination already holds,
         * reopening the download with a {@code Range}. The upload id is saved before the first part,
         * so a worker that dies mid-file leaves an upload the next run can find.
         */
        private void copyInParts(
                ArchiveItem item,
                SourceRecording recording,
                SourceFile file,
                String key,
                ArchiveDestination destination)
                throws IOException {
            long size = file.size();
            List<MultipartPart> parts = new ArrayList<>();
            if (item.getUploadId() != null) {
                Optional<List<UploadedPart>> landed = destination.uploadedParts(key, item.getUploadId());
                if (landed.isPresent()) {
                    parts.addAll(resumable(landed.get(), size));
                } else {
                    item.setUploadId(null);
                }
            }
            if (item.getUploadId() == null) {
                item.setUploadId(destination.startUpload(key, contentType(file)));
            }
            item.setStatus(ArchiveItem.COPYING);
            item.setUpdatedAt(clock.instant());
            items.save(item);
            long offset = (long) parts.size() * partSize;
            if (offset < size) {
                streamParts(item.getUploadId(), recording, file, key, destination, parts, offset);
            }
            destination.completeUpload(key, item.getUploadId(), parts);
            item.setUploadId(null);
        }

        /** The full-size parts from 1 on, in order; anything after a gap or a short part is sent again. */
        private List<MultipartPart> resumable(List<UploadedPart> landed, long size) {
            List<MultipartPart> parts = new ArrayList<>();
            for (UploadedPart part : landed) {
                boolean next = part.partNumber() == parts.size() + 1;
                boolean full = part.size() == partSize;
                if (!next || !full || (long) (parts.size() + 1) * partSize > size) {
                    break;
                }
                parts.add(new MultipartPart(part.partNumber(), part.eTag()));
            }
            return parts;
        }

        private void streamParts(
                String uploadId,
                SourceRecording recording,
                SourceFile file,
                String key,
                ArchiveDestination destination,
                List<MultipartPart> parts,
                long from)
                throws IOException {
            long size = file.size();
            try (RecordingDownload download = openDownload(recording, file, from)) {
                ExactLengthInputStream body = body(download, from, size, name);
                byte[] buffer = new byte[partSize];
                long offset = from;
                int partNumber = parts.size() + 1;
                while (offset < size) {
                    int length = (int) Math.min(partSize, size - offset);
                    body.readNBytes(buffer, 0, length);
                    byte[] bytes = length == buffer.length ? buffer : Arrays.copyOf(buffer, length);
                    String eTag = destination.uploadPart(key, uploadId, partNumber, bytes);
                    parts.add(new MultipartPart(partNumber, eTag));
                    partNumber++;
                    offset += length;
                    // Per part, not per file: one file can outlast the claim's stale bound.
                    heartbeat();
                }
                requireExhausted(body, size, name);
            }
        }

        private RecordingDownload openDownload(SourceRecording recording, SourceFile file, long from) {
            String range = from > 0 ? "bytes=" + from + "-" : null;
            return provider.open(source, recording, file, range);
        }

        private void verifyStored(long size, String key, ArchiveDestination destination) throws IOException {
            String mismatch = storedMismatch(destination, key, size, name);
            if (mismatch != null) {
                throw new SizeMismatchException("Size mismatch: " + mismatch);
            }
        }

        /** Discards the item's open upload, best effort, wherever it was opened. */
        private void abandonUpload(ArchiveItem item) {
            if (item.getUploadId() == null) {
                return;
            }
            try {
                destination(item.getDestinationConnectionId(), item.getDestinationBucket())
                        .abortUpload(item.getDestinationKey(), item.getUploadId());
            } catch (RuntimeException e) {
                log.warn("Could not abort archive upload {} at {}", item.getUploadId(), item.getDestinationKey(), e);
            }
            item.setUploadId(null);
        }

        private void sleep(Duration duration, Exception cause) throws IOException {
            try {
                pause.sleep(duration);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                throw new IOException("Interrupted while waiting to retry: " + describe(cause), interrupted);
            }
        }

        private boolean deletes() {
            return ArchiveService.DELETE.equals(rule.getAfterCopy());
        }

        private String notRemoved() {
            return deletes() ? "Not deleted from " + name : "Not moved to " + name + " trash";
        }

        private void remove(ArchiveItem item) {
            if (deletes()) {
                provider.delete(source, item);
            } else {
                provider.trash(source, item);
            }
        }

        void trashStep() {
            if (!deletes() && !ArchiveService.TRASH.equals(rule.getAfterCopy())) {
                return;
            }
            Instant before =
                    deletes() ? clock.instant() : clock.instant().minus(Duration.ofDays(rule.getTrashAfterDays()));
            List<ArchiveItem> trashable = items.findTrashable(rule.getId(), before);
            if (provider.trashesWholeRecordings()) {
                Map<String, List<ArchiveItem>> byRecording = new LinkedHashMap<>();
                for (ArchiveItem item : trashable) {
                    byRecording
                            .computeIfAbsent(item.getRecordingId(), k -> new ArrayList<>())
                            .add(item);
                }
                byRecording.forEach(this::trashRecording);
                return;
            }
            for (ArchiveItem item : trashable) {
                try {
                    if (verifiedCopy(item)) {
                        remove(item);
                        markRemoved(item);
                    }
                } catch (ReauthorizeRequiredException | LostClaimException e) {
                    throw e;
                } catch (RuntimeException e) {
                    item.setError(truncate(notRemoved() + ": " + describe(e)));
                    failed++;
                }
                item.setUpdatedAt(clock.instant());
                items.save(item);
                heartbeat();
            }
        }

        /**
         * A recording goes to the trash as a whole, so only once every file of it this rule handled is
         * copied, old enough and verified, and every file the provider holds for it right now is one
         * of those: a kind the rule does not copy, or a file that appeared after the copy, keeps the
         * whole recording where it is. Until then none of them is marked trashed.
         */
        private void trashRecording(String recordingId, List<ArchiveItem> ready) {
            List<ArchiveItem> held = items.findByRuleIdAndRecordingId(rule.getId(), recordingId);
            boolean waiting = held.stream().anyMatch(i -> !ArchiveItem.COPIED.equals(i.getStatus()) && !removed(i));
            long copiedHeld = held.stream()
                    .filter(i -> ArchiveItem.COPIED.equals(i.getStatus()))
                    .count();
            if (waiting || ready.size() < copiedHeld) {
                return;
            }
            try {
                boolean verified = true;
                for (ArchiveItem item : ready) {
                    verified &= verifiedCopy(item);
                }
                if (!verified) {
                    // verifiedCopy said why on each item.
                } else {
                    Optional<Set<String>> current = provider.currentFileIds(source, ready.getFirst());
                    Set<String> copiedIds =
                            ready.stream().map(ArchiveItem::getFileId).collect(Collectors.toSet());
                    List<String> uncopied = current.map(ids -> ids.stream()
                                    .filter(id -> !copiedIds.contains(id))
                                    .sorted()
                                    .toList())
                            .orElse(List.of());
                    if (!uncopied.isEmpty()) {
                        String reason = notRemoved() + ": it also holds " + String.join(", ", uncopied)
                                + ", which this rule does not copy";
                        ready.forEach(i -> i.setError(truncate(reason)));
                    } else {
                        // Webex no longer details a recording in its recycle bin, which a purge must still reach.
                        if (current.isPresent() || deletes()) {
                            remove(ready.getFirst());
                        }
                        ready.forEach(this::markRemoved);
                    }
                }
            } catch (ReauthorizeRequiredException | LostClaimException e) {
                throw e;
            } catch (RuntimeException e) {
                for (ArchiveItem item : ready) {
                    item.setError(truncate(notRemoved() + ": " + describe(e)));
                }
                failed++;
            }
            for (ArchiveItem item : ready) {
                item.setUpdatedAt(clock.instant());
                items.save(item);
            }
            heartbeat();
        }

        /** Whether the archived copy is there at its size; when not, the item says why and counts as failed. */
        private boolean verifiedCopy(ArchiveItem item) {
            ArchiveDestination destination =
                    destination(item.getDestinationConnectionId(), item.getDestinationBucket());
            if (storedMismatch(destination, item.getDestinationKey(), item.getSize(), name) != null) {
                item.setError(notRemoved() + ": the archived copy is missing or a different size");
                failed++;
                return false;
            }
            return true;
        }

        private static boolean removed(ArchiveItem item) {
            return ArchiveItem.TRASHED.equals(item.getStatus()) || ArchiveItem.DELETED.equals(item.getStatus());
        }

        private void markRemoved(ArchiveItem item) {
            item.setStatus(deletes() ? ArchiveItem.DELETED : ArchiveItem.TRASHED);
            item.setTrashedAt(clock.instant());
            item.setError(null);
            trashed++;
        }

        private ArchiveDestination destination(UUID connectionId, String bucket) {
            return opened.computeIfAbsent(
                    connectionId + "/" + bucket, k -> destinations.open(rule.getUserId(), connectionId, bucket));
        }

        private void heartbeat() {
            if (workerId != null && rules.renewClaim(rule.getId(), workerId, clock.instant()) == 0) {
                throw new LostClaimException();
            }
        }
    }

    /** A failure another attempt may not meet: the network, or a service that did not answer. */
    static boolean isTransient(Throwable e, RecordingSource source) {
        if (e instanceof SizeMismatchException) {
            return false;
        }
        if (e instanceof IOException || e instanceof UncheckedIOException) {
            return true;
        }
        if (source.isTransient(e)) {
            return true;
        }
        if (e instanceof StorageException storage) {
            return storage.getKind() == StorageException.Kind.CLIENT
                    || storage.getStatusCode() == 429
                    || storage.getStatusCode() >= 500;
        }
        return false;
    }

    /** A partial answer must start at the asked byte and run to the end of the file. */
    static void requireRange(String contentRange, long from, long size, String name) throws SizeMismatchException {
        String expected = "bytes " + from + "-" + (size - 1) + "/";
        if (contentRange == null
                || !contentRange.startsWith(expected)
                || !(contentRange.endsWith("/" + size) || contentRange.endsWith("/*"))) {
            throw new SizeMismatchException("Size mismatch: asked " + name + " for the bytes from " + from
                    + " and got the range " + contentRange);
        }
    }

    /**
     * The download's body, checked against the provider's size and positioned at {@code from}. A {@code 206}
     * must cover exactly the rest of the file; a {@code 200} (no range asked, or the provider ignored it) is
     * read from the start and the bytes before {@code from} passed over.
     */
    private static ExactLengthInputStream body(RecordingDownload download, long from, long size, String name)
            throws IOException {
        if (from > 0 && download.status() == 206) {
            requireRange(download.contentRange(), from, size, name);
            if (download.contentLength() >= 0 && download.contentLength() != size - from) {
                throw new SizeMismatchException("Size mismatch: " + name + " sent " + download.contentLength()
                        + " bytes for the range from " + from + " of " + size);
            }
            return new ExactLengthInputStream(download.body(), size - from, name);
        }
        if (download.contentLength() >= 0 && download.contentLength() != size) {
            throw new SizeMismatchException(
                    "Size mismatch: " + name + " said " + size + " bytes but sent " + download.contentLength());
        }
        ExactLengthInputStream body = new ExactLengthInputStream(download.body(), size, name);
        body.skipNBytes(from);
        return body;
    }

    private static void requireExhausted(ExactLengthInputStream body, long size, String name) throws IOException {
        if (body.hasMore()) {
            throw new SizeMismatchException("Size mismatch: " + name + " sent more than its " + size + " bytes");
        }
    }

    /** Why the stored object does not match the provider's size, or null when it does. */
    private static String storedMismatch(ArchiveDestination destination, String key, long size, String name) {
        OptionalLong stored = destination.sizeOf(key);
        if (stored.isPresent() && stored.getAsLong() == size) {
            return null;
        }
        return "the archived copy is " + (stored.isEmpty() ? "missing" : stored.getAsLong() + " bytes") + ", " + name
                + "'s is " + size;
    }

    private static String contentType(SourceFile file) {
        return file.contentType() != null ? file.contentType() : "application/octet-stream";
    }

    private static String describe(Throwable e) {
        String message = e.getMessage();
        return message == null || message.isBlank() ? e.getClass().getSimpleName() : message;
    }

    private static String truncate(String value) {
        return truncate(value, MAX_ERROR);
    }

    private static String truncate(String value, int max) {
        return value == null || value.length() <= max ? value : value.substring(0, max);
    }

    /**
     * Yields exactly {@code expected} bytes, failing if the source ends sooner, and tells afterwards
     * whether the source had more: the SDK reads only the length it was given, so a longer source
     * would otherwise be cut short in silence.
     */
    static final class ExactLengthInputStream extends FilterInputStream {

        private final long expected;
        private final String name;
        private long remaining;

        ExactLengthInputStream(InputStream in, long expected, String name) {
            super(in);
            this.expected = expected;
            this.name = name;
            this.remaining = expected;
        }

        @Override
        public int read() throws IOException {
            if (remaining == 0) {
                return -1;
            }
            int b = in.read();
            if (b == -1) {
                throw ended();
            }
            remaining--;
            return b;
        }

        @Override
        public int read(byte[] buffer, int offset, int length) throws IOException {
            if (length == 0) {
                return 0;
            }
            if (remaining == 0) {
                return -1;
            }
            int n = in.read(buffer, offset, (int) Math.min(length, remaining));
            if (n == -1) {
                throw ended();
            }
            remaining -= n;
            return n;
        }

        /** Skipped bytes still count, so the length check holds whatever the reader does. */
        @Override
        public long skip(long n) throws IOException {
            byte[] discard = new byte[8192];
            long skipped = 0;
            while (skipped < n) {
                int read = read(discard, 0, (int) Math.min(discard.length, n - skipped));
                if (read == -1) {
                    break;
                }
                skipped += read;
            }
            return skipped;
        }

        @Override
        public boolean markSupported() {
            return false;
        }

        boolean hasMore() throws IOException {
            return in.read() != -1;
        }

        private IOException ended() {
            return new IOException(
                    name + "'s download ended after " + (expected - remaining) + " of " + expected + " bytes");
        }
    }
}
