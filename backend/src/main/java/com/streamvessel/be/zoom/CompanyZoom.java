package com.streamvessel.be.zoom;

import com.streamvessel.be.recording.SourceUser;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * What a company-wide Zoom connection adds to a personal one: every user of the account. An
 * Enterprise feature, implemented in {@code ee/}; without a bean of it a company connection is
 * neither offered nor used, though it can still be deleted.
 */
public interface CompanyZoom {

    /** One page of the account's users. */
    UsersResponse users(UUID connectionId, String pageToken);

    /** The users an archive rule names, as {@link com.streamvessel.be.recording.RecordingSource#resolveUsers}. */
    List<SourceUser> resolveUsers(UUID connectionId, List<String> users);

    /**
     * Hands {@code archive} each user the rule covers. A 404 it throws means Zoom no longer has that
     * user: the walk goes on, and a named one is reported at the end with a
     * {@link com.streamvessel.be.recording.MissingSourceUsersException}.
     */
    void walkUsers(ArchiveRule rule, Consumer<ZoomArchiveUser> archive);

    /** The folder, ending in a slash, that keeps this host's recordings apart in the archive. */
    String hostFolder(ZoomArchiveUser user, ZoomMeeting meeting);
}
