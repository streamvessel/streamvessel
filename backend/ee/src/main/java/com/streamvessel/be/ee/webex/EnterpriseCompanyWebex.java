package com.streamvessel.be.ee.webex;

import com.streamvessel.be.ee.ConditionalOnEnterprise;
import com.streamvessel.be.recording.RecordingNames;
import com.streamvessel.be.recording.archive.ArchiveRule;
import com.streamvessel.be.recording.archive.ArchiveService;
import com.streamvessel.be.recording.dto.RecordingUserDto;
import com.streamvessel.be.recording.dto.UsersResponse;
import com.streamvessel.be.webex.CompanyWebex;
import com.streamvessel.be.webex.WebexClient;
import com.streamvessel.be.webex.WebexPageTokens;
import com.streamvessel.be.webex.api.WebexPeoplePage;
import com.streamvessel.be.webex.api.WebexPerson;
import com.streamvessel.be.webex.api.WebexRecording;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/** Every host of a Webex organization, through the admin scopes its administrator grants. */
@Component
@ConditionalOnEnterprise
@RequiredArgsConstructor
public class EnterpriseCompanyWebex implements CompanyWebex {

    private static final String SCOPES = "spark:people_read meeting:recordings_read meeting:recordings_write"
            + " spark-admin:people_read meeting:admin_recordings_read meeting:admin_recordings_write";

    private final WebexClient webex;
    private final WebexPageTokens pageTokens;

    @Override
    public String scopes() {
        return SCOPES;
    }

    @Override
    public UsersResponse users(UUID connectionId, String pageToken) {
        String next = pageToken == null ? null : pageTokens.open(connectionId, pageToken);
        WebexPeoplePage page = webex.call(connectionId, (api, token) -> api.listPeople(token, next));
        return new UsersResponse(
                page.people().stream()
                        .filter(p -> p.email() != null)
                        .map(p -> new RecordingUserDto(p.email(), p.email(), p.displayName()))
                        .toList(),
                page.next() == null ? null : pageTokens.seal(connectionId, page.next()));
    }

    /** Any host of the organization, named by email and checked by Webex itself. */
    @Override
    public String hostEmail(String wanted) {
        if (!wanted.contains("@")) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "A Webex host is named by email");
        }
        return wanted;
    }

    @Override
    public List<String> hosts(ArchiveRule rule) {
        if (rule.getSourceUserIds() != null) {
            return ArchiveService.split(rule.getSourceUserIds());
        }
        List<String> hosts = new ArrayList<>();
        String next = null;
        do {
            String page = next;
            WebexPeoplePage people =
                    webex.call(rule.getSourceConnectionId(), (api, token) -> api.listPeople(token, page));
            for (WebexPerson person : people.people()) {
                if (person.email() != null) {
                    hosts.add(person.email());
                }
            }
            next = people.next();
        } while (next != null);
        return hosts;
    }

    @Override
    public String hostFolder(String host, WebexRecording recording) {
        String email = recording.hostEmail() != null ? recording.hostEmail() : host;
        return RecordingNames.segment(email) + "/";
    }
}
