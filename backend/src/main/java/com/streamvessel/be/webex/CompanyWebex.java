package com.streamvessel.be.webex;

import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.webex.api.WebexRecording;
import java.util.List;
import java.util.UUID;

/**
 * What a company-wide Webex connection adds to a personal one: every host of the organization. An
 * Enterprise feature, implemented in {@code ee/}; without a bean of it a company connection is
 * neither offered nor used, though it can still be deleted.
 */
public interface CompanyWebex {

    /** The scopes its sign-in asks for, space-separated. */
    String scopes();

    /** One page of the organization's people who have an email. */
    UsersResponse users(UUID connectionId, String pageToken);

    /** The host email to pass to Webex, from the host the caller named; 400 when it is not an email. */
    String hostEmail(String wanted);

    /** The emails of the hosts an archive rule covers. */
    List<String> hosts(ArchiveRule rule);

    /** The folder, ending in a slash, that keeps this host's recordings apart in the archive. */
    String hostFolder(String host, WebexRecording recording);
}
