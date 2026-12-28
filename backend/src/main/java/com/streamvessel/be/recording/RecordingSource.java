package com.streamvessel.be.recording;

import com.streamvessel.be.recording.archive.ArchiveItem;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.repository.entity.Connector;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * A meeting-recordings provider the archive can copy from: Zoom, Webex. The archive runner owns the
 * copy, the resume, the verification and the trash timing; a source only lists, opens and trashes,
 * and names what it lists through its own naming class, which is the one the Explorer shows.
 */
public interface RecordingSource {

    Connector connector();

    /** The provider's name as a person reads it, for the messages a run records. */
    String displayName();

    /**
     * Whether this process holds the provider's client credentials. A worker without them cannot
     * refresh a token, so it leaves the provider's rules to a process that has them.
     */
    boolean configured();

    /** The recording kinds a rule on this source may choose. */
    Set<String> kinds();

    /** Whether the connection was granted for one person (no user scope), revoked or not. */
    boolean personal(UUID connectionId);

    /** Whether this server lets the connection be used: not a company one while those are off. */
    boolean offered(UUID connectionId);

    /** Whether it lets company connections be used at all; a worker leaves their rules alone otherwise. */
    boolean offersCompanies();

    /**
     * The users a company rule names, each as typed (an id or an email), checked with the provider and
     * answered in the same order; a 400 for one it does not know. Webex names hosts by email, so an
     * entry is its own id.
     */
    default List<SourceUser> resolveUsers(UUID connectionId, List<String> users) {
        return users.stream().map(user -> new SourceUser(user, user)).toList();
    }

    /**
     * Every recording in the rule's scope that started on or after {@code notBefore}, between the
     * UTC days {@code from} and {@code to} inclusive, handed to {@code each} one at a time. Only
     * files ready to download are listed. A recording may come with only the files its listing names
     * ({@link SourceRecording#complete()} false); the runner then asks {@link #details} for the rest,
     * and only when it still has something to copy. A user the rule names that the provider no longer
     * has is skipped; once every other user is walked, a {@link MissingSourceUsersException} names them.
     */
    void walk(ArchiveRule rule, LocalDate from, LocalDate to, Instant notBefore, Consumer<SourceRecording> each);

    /** The recording with every file it holds, for one listed without them; a complete one as it is. */
    default SourceRecording details(UUID connectionId, SourceRecording listed) {
        return listed;
    }

    /**
     * The ids of every file the provider holds for the item's recording right now, for a source that
     * trashes whole recordings: the runner moves the recording only when this rule copied each of
     * them. Empty when the recording is already gone. A source that trashes file by file never needs it.
     */
    default Optional<Set<String>> currentFileIds(UUID connectionId, ArchiveItem item) {
        throw new UnsupportedOperationException(displayName() + " trashes file by file");
    }

    /** The file's size when the listing did not know it ({@link SourceFile#size()} below 0). */
    long size(UUID connectionId, SourceRecording recording, SourceFile file);

    /** Opens the file for reading, from the start or with {@code range} ({@code bytes=N-}). */
    RecordingDownload open(UUID connectionId, SourceRecording recording, SourceFile file, String range);

    /**
     * Whether the provider trashes a recording as a whole (Webex) rather than file by file (Zoom).
     * Then the trash step waits until every archived file of a recording can go.
     */
    boolean trashesWholeRecordings();

    /** Moves the item's file, or its whole recording, to the provider's trash; one already gone counts. */
    void trash(UUID connectionId, ArchiveItem item);

    /** Deletes the item's file, or its whole recording, permanently, past the trash; one already gone counts. */
    void delete(UUID connectionId, ArchiveItem item);

    /** A provider failure another attempt may not meet: no answer, 429, or a 5xx. */
    boolean isTransient(Throwable failure);
}
