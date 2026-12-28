package com.streamvessel.be.ee.zoom;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.recording.MissingSourceUsersException;
import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.recording.SourceUser;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.archive.ArchiveService;
import com.streamvessel.be.recording.dto.RecordingUserDto;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.zoom.CompanyZoom;
import com.streamvessel.be.zoom.ZoomArchiveUser;
import com.streamvessel.be.zoom.ZoomClient;
import com.streamvessel.be.zoom.api.ZoomApiException;
import com.streamvessel.be.zoom.api.ZoomMeeting;
import com.streamvessel.be.zoom.api.ZoomUser;
import com.streamvessel.be.zoom.api.ZoomUserPage;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/** Every user of a Zoom account, through the account's admin-managed app. */
@Component
@ConditionalOnEnterprise
@RequiredArgsConstructor
public class EnterpriseCompanyZoom implements CompanyZoom {

    private final ZoomClient zoom;

    @Override
    public UsersResponse users(UUID connectionId, String pageToken) {
        ZoomUserPage page = zoom.call(connectionId, (api, token) -> api.listUsers(token, pageToken));
        return new UsersResponse(
                page.users().stream()
                        .map(u -> new RecordingUserDto(u.id(), u.email(), u.name()))
                        .toList(),
                page.nextPageToken());
    }

    /** Zoom takes an id, an email or {@code me} for a user; each is asked for, and stored as both. */
    @Override
    public List<SourceUser> resolveUsers(UUID connectionId, List<String> users) {
        return users.stream().map(user -> sourceUser(connectionId, user)).toList();
    }

    private SourceUser sourceUser(UUID connectionId, String user) {
        ZoomUser found;
        try {
            found = zoom.call(connectionId, (api, t) -> api.getUser(t, user));
        } catch (ZoomApiException e) {
            if (e.isNotFound()) {
                throw unknownUser(user);
            }
            throw e;
        }
        String id = found.idOr(null);
        if (id == null) {
            throw unknownUser(user);
        }
        return new SourceUser(id, found.email() == null || found.email().isBlank() ? id : found.email());
    }

    private static ResponseStatusException unknownUser(String user) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, "Zoom has no user " + user);
    }

    @Override
    public void walkUsers(ArchiveRule rule, Consumer<ZoomArchiveUser> archive) {
        List<String> missing = new ArrayList<>();
        for (ZoomArchiveUser user : covered(rule, missing)) {
            try {
                archive.accept(user);
            } catch (ZoomApiException e) {
                if (!e.isNotFound()) {
                    throw e;
                }
                // Only a user the rule names is the owner's to remove; one listed for "everyone" just left.
                if (rule.getSourceUserIds() != null) {
                    missing.add(user.email() != null ? user.email() : user.id());
                }
            }
        }
        if (!missing.isEmpty()) {
            throw new MissingSourceUsersException("Zoom", missing);
        }
    }

    /** A named user Zoom no longer has goes to {@code missing}, by email where the rule holds one. */
    private List<ZoomArchiveUser> covered(ArchiveRule rule, List<String> missing) {
        UUID source = rule.getSourceConnectionId();
        List<ZoomArchiveUser> users = new ArrayList<>();
        if (rule.getSourceUserIds() == null) {
            String pageToken = null;
            do {
                String token = pageToken;
                ZoomUserPage page = zoom.call(source, (api, t) -> api.listUsers(t, token));
                for (ZoomUser user : page.users()) {
                    users.add(new ZoomArchiveUser(user.id(), user.email(), RecordingNames.zone(user.timezone())));
                }
                pageToken = page.nextPageToken();
            } while (pageToken != null);
            return users;
        }
        for (SourceUser named : ArchiveService.users(rule)) {
            ZoomUser user;
            try {
                user = zoom.call(source, (api, t) -> api.getUser(t, named.id()));
            } catch (ZoomApiException e) {
                if (!e.isNotFound()) {
                    throw e;
                }
                missing.add(named.email());
                continue;
            }
            users.add(new ZoomArchiveUser(user.idOr(named.id()), user.email(), RecordingNames.zone(user.timezone())));
        }
        return users;
    }

    @Override
    public String hostFolder(ZoomArchiveUser user, ZoomMeeting meeting) {
        String host =
                meeting.hostEmail() != null ? meeting.hostEmail() : user.email() != null ? user.email() : user.id();
        return RecordingNames.segment(host) + "/";
    }
}
