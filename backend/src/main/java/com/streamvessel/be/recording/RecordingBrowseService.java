package com.streamvessel.be.recording;

import com.streamvessel.be.recording.dto.MeetingDto;
import com.streamvessel.be.recording.dto.MeetingsResponse;
import com.streamvessel.be.recording.dto.MonthsResponse;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.recording.dto.YearsResponse;
import java.util.UUID;

/**
 * What the Explorer browses on a recordings connection, the same for every provider. Each call checks
 * that the connection is the caller's own. {@code user} is null for the connecting user.
 */
public interface RecordingBrowseService {

    UsersResponse users(Long userId, UUID connectionId, String pageToken);

    YearsResponse years(Long userId, UUID connectionId, String user);

    MonthsResponse months(Long userId, UUID connectionId, String user, int year, boolean trash);

    MeetingsResponse meetings(
            Long userId, UUID connectionId, String user, int year, int month, boolean trash, String pageToken);

    MeetingDto meeting(Long userId, UUID connectionId, String user, String meeting);

    /** A link the browser can open without the provider's token. */
    String fileLink(Long userId, UUID connectionId, String user, String meeting, String file);

    /** The file's bytes and the name to serve them under; the caller closes the download. */
    NamedRecordingDownload fileContent(
            Long userId, UUID connectionId, String user, String meeting, String file, String range);

    /** Moves a meeting's whole recording to the provider's trash. */
    void trashMeeting(Long userId, UUID connectionId, String user, String meeting);
}
