package com.streamvessel.be.zoom.api;

import com.streamvessel.be.util.JsonNodes;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.JsonNode;

/**
 * Zoom's REST API, one call per method, with the access token passed in. Token handling, retries
 * and refresh live in {@code ZoomClient}; this class only speaks HTTP.
 *
 * The three clients are built in {@code ZoomConfiguration}: {@code api} and {@code content} never
 * follow a redirect, so a recording's 302 is read here and its target fetched by {@code cdn},
 * which carries no Authorization header at all.
 */
public class ZoomApi {

    public static final String API_BASE = "https://api.zoom.us/v2";

    private final RestClient api;
    private final RestClient content;
    private final RestClient cdn;

    public ZoomApi(RestClient api, RestClient content, RestClient cdn) {
        this.api = api;
        this.content = content;
        this.cdn = cdn;
    }

    public ZoomUser getUser(String token, String userId) {
        return user(get(token, URI.create(API_BASE + "/users/" + component(userId))));
    }

    public ZoomUserPage listUsers(String token, String pageToken) {
        StringBuilder url = new StringBuilder(API_BASE + "/users?status=active&page_size=300");
        appendPageToken(url, pageToken);
        JsonNode body = get(token, URI.create(url.toString()));
        List<ZoomUser> users = new ArrayList<>();
        for (JsonNode node : body.path("users")) {
            users.add(user(node));
        }
        return new ZoomUserPage(users, nextPageToken(body));
    }

    /** One page of a user's recordings started between {@code from} and {@code to}; at most a month per call. */
    public ZoomRecordingPage listRecordings(
            String token, String userId, LocalDate from, LocalDate to, int pageSize, String pageToken) {
        return fetchRecordingPage(
                token,
                recordingsUrl(userId)
                        .append("?from=")
                        .append(from)
                        .append("&to=")
                        .append(to)
                        .append("&page_size=")
                        .append(pageSize),
                pageToken);
    }

    /** One page of a user's meetings in the trash, whatever their date: Zoom takes no date range for the trash. */
    public ZoomRecordingPage listTrashedMeetings(String token, String userId, int pageSize, String pageToken) {
        return listTrash(token, userId, "meeting_recordings", pageSize, pageToken);
    }

    /** One page of a user's files trashed one at a time, under their meetings, whatever their date. */
    public ZoomRecordingPage listTrashedFiles(String token, String userId, int pageSize, String pageToken) {
        return listTrash(token, userId, "recording_file", pageSize, pageToken);
    }

    private ZoomRecordingPage listTrash(String token, String userId, String trashType, int pageSize, String pageToken) {
        return fetchRecordingPage(
                token,
                recordingsUrl(userId)
                        .append("?page_size=")
                        .append(pageSize)
                        .append("&trash=true&trash_type=")
                        .append(trashType),
                pageToken);
    }

    private StringBuilder recordingsUrl(String userId) {
        return new StringBuilder(API_BASE)
                .append("/users/")
                .append(component(userId))
                .append("/recordings");
    }

    private ZoomRecordingPage fetchRecordingPage(String token, StringBuilder url, String pageToken) {
        appendPageToken(url, pageToken);
        JsonNode body = get(token, URI.create(url.toString()));
        List<ZoomMeeting> meetings = new ArrayList<>();
        for (JsonNode node : body.path("meetings")) {
            meetings.add(meeting(node));
        }
        return new ZoomRecordingPage(
                meetings, nextPageToken(body), body.path("total_records").asLong(0));
    }

    public ZoomMeeting getMeetingRecordings(String token, String meetingUuid) {
        return meeting(get(token, meetingUri(meetingUuid, "/recordings")));
    }

    public void trashMeeting(String token, String meetingUuid) {
        delete(token, meetingUri(meetingUuid, "/recordings?action=trash"));
    }

    public void trashFile(String token, String meetingUuid, String fileId) {
        delete(token, meetingUri(meetingUuid, "/recordings/" + component(fileId) + "?action=trash"));
    }

    public void deleteFile(String token, String meetingUuid, String fileId) {
        delete(token, meetingUri(meetingUuid, "/recordings/" + component(fileId) + "?action=delete"));
    }

    public void recoverMeeting(String token, String meetingUuid) {
        recover(token, meetingUri(meetingUuid, "/recordings/status"));
    }

    public void recoverFile(String token, String meetingUuid, String fileId) {
        recover(token, meetingUri(meetingUuid, "/recordings/" + component(fileId) + "/status"));
    }

    /**
     * Where a recording's download link points: Zoom answers it with a 302 to a signed CDN URL,
     * which is read off the response without reading the body.
     */
    public URI resolveDownload(String token, String downloadUrl) {
        URI uri = ZoomHosts.requireTokenHost(downloadUrl);
        try {
            return resolve(token, uri);
        } catch (RestClientException e) {
            throw new ZoomApiException("Zoom could not be reached", e);
        }
    }

    private URI resolve(String token, URI uri) {
        return content.get()
                .uri(uri)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .exchange((request, response) -> {
                    int status = response.getStatusCode().value();
                    if (response.getStatusCode().is3xxRedirection()) {
                        String location = response.getHeaders().getFirst(HttpHeaders.LOCATION);
                        if (location == null) {
                            throw new ZoomApiException(502, null, "Zoom redirected a download without a Location");
                        }
                        return ZoomHosts.requireHttps(uri.resolve(location).toString());
                    }
                    throw refusal(status, response, "Zoom did not redirect the download");
                });
    }

    /**
     * Opens a recording for reading. The token goes to the Zoom host only; the CDN it redirects
     * to is fetched with no Authorization header, with {@code range} passed on when given.
     */
    public ZoomDownload openDownload(String token, String downloadUrl, String range) {
        URI uri = ZoomHosts.requireTokenHost(downloadUrl);
        try {
            return open(token, uri, range);
        } catch (RestClientException e) {
            throw new ZoomApiException("Zoom download failed", e);
        }
    }

    private ZoomDownload open(String token, URI uri, String range) {
        ClientHttpResponse first = content.get()
                .uri(uri)
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                .headers(headers -> setRange(headers, range))
                .exchange((request, response) -> response, false);
        try {
            int status = first.getStatusCode().value();
            if (first.getStatusCode().is3xxRedirection()) {
                String location = first.getHeaders().getFirst(HttpHeaders.LOCATION);
                first.close();
                if (location == null) {
                    throw new ZoomApiException(502, null, "Zoom redirected a download without a Location");
                }
                URI target = ZoomHosts.requireHttps(uri.resolve(location).toString());
                ClientHttpResponse second = cdn.get()
                        .uri(target)
                        .headers(headers -> setRange(headers, range))
                        .exchange((request, response) -> response, false);
                return opened(second);
            }
            if (first.getStatusCode().is2xxSuccessful()) {
                return opened(first);
            }
            throw closing(first, refusal(status, first, "Zoom refused the download"));
        } catch (IOException e) {
            first.close();
            throw new ZoomApiException("Zoom download failed", e);
        }
    }

    private static ZoomDownload opened(ClientHttpResponse response) throws IOException {
        int status = response.getStatusCode().value();
        if (!response.getStatusCode().is2xxSuccessful()) {
            throw closing(response, refusal(status, response, "The recording download failed"));
        }
        HttpHeaders headers = response.getHeaders();
        MediaType type = headers.getContentType();
        InputStream body = response.getBody();
        return new ZoomDownload(
                status,
                body,
                type == null ? null : type.toString(),
                headers.getContentLength(),
                headers.getFirst(HttpHeaders.CONTENT_RANGE),
                response::close);
    }

    private static ZoomApiException closing(ClientHttpResponse response, ZoomApiException failure) {
        response.close();
        return failure;
    }

    private static void setRange(HttpHeaders headers, String range) {
        if (range != null && !range.isBlank()) {
            headers.set(HttpHeaders.RANGE, range);
        }
    }

    private JsonNode get(String token, URI uri) {
        try {
            JsonNode body = api.get()
                    .uri(uri)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .accept(MediaType.APPLICATION_JSON)
                    .retrieve()
                    .onStatus(HttpStatusCode::isError, (request, response) -> {
                        throw refusal(response.getStatusCode().value(), response, "Zoom refused the request");
                    })
                    .body(JsonNode.class);
            if (body == null) {
                throw new ZoomApiException(502, null, "Zoom sent an empty answer");
            }
            return body;
        } catch (RestClientException e) {
            throw new ZoomApiException("Zoom could not be reached", e);
        }
    }

    private void delete(String token, URI uri) {
        try {
            api.delete()
                    .uri(uri)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .retrieve()
                    .onStatus(HttpStatusCode::isError, (request, response) -> {
                        throw refusal(response.getStatusCode().value(), response, "Zoom refused the request");
                    })
                    .toBodilessEntity();
        } catch (RestClientException e) {
            throw new ZoomApiException("Zoom could not be reached", e);
        }
    }

    private void recover(String token, URI uri) {
        try {
            api.put()
                    .uri(uri)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("action", "recover"))
                    .retrieve()
                    .onStatus(HttpStatusCode::isError, (request, response) -> {
                        throw refusal(response.getStatusCode().value(), response, "Zoom refused the request");
                    })
                    .toBodilessEntity();
        } catch (RestClientException e) {
            throw new ZoomApiException("Zoom could not be reached", e);
        }
    }

    /** Zoom's error body is {@code {"code":124,"message":"..."}}; only the code is kept. */
    private static ZoomApiException refusal(int status, ClientHttpResponse response, String what) {
        String code = null;
        try (InputStream in = response.getBody()) {
            String text = new String(in.readNBytes(4096), StandardCharsets.UTF_8);
            int at = text.indexOf("\"code\"");
            if (at >= 0) {
                String rest = text.substring(text.indexOf(':', at) + 1).trim();
                StringBuilder digits = new StringBuilder();
                for (char c : rest.toCharArray()) {
                    if (!Character.isDigit(c)) {
                        break;
                    }
                    digits.append(c);
                }
                code = digits.isEmpty() ? null : digits.toString();
            }
        } catch (IOException | UncheckedIOException e) {
            // The status alone is enough to act on.
        }
        return new ZoomApiException(status, code, what + " (HTTP " + status + ")");
    }

    /**
     * A meeting UUID in a path. UUIDs hold {@code /}, {@code +} and {@code =}; Zoom wants one that
     * starts with {@code /} or contains {@code //} encoded twice, and any other encoded once.
     */
    static URI meetingUri(String meetingUuid, String rest) {
        return URI.create(API_BASE + "/meetings/" + meetingPathSegment(meetingUuid) + rest);
    }

    static String meetingPathSegment(String meetingUuid) {
        String once = component(meetingUuid);
        return meetingUuid.startsWith("/") || meetingUuid.contains("//") ? component(once) : once;
    }

    static String component(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }

    private static void appendPageToken(StringBuilder url, String pageToken) {
        if (pageToken != null && !pageToken.isBlank()) {
            url.append("&next_page_token=").append(component(pageToken));
        }
    }

    private static String nextPageToken(JsonNode body) {
        String token = JsonNodes.text(body.get("next_page_token"));
        return token == null || token.isBlank() ? null : token;
    }

    static ZoomUser user(JsonNode node) {
        return new ZoomUser(
                JsonNodes.text(node.get("id")),
                JsonNodes.text(node.get("email")),
                JsonNodes.text(node.get("first_name")),
                JsonNodes.text(node.get("last_name")),
                JsonNodes.text(node.get("display_name")),
                JsonNodes.text(node.get("timezone")),
                instant(node.get("created_at")),
                JsonNodes.text(node.get("account_id")),
                node.path("type").isInt() ? node.get("type").intValue() : null);
    }

    static ZoomMeeting meeting(JsonNode node) {
        List<ZoomFile> files = new ArrayList<>();
        for (JsonNode file : node.path("recording_files")) {
            files.add(new ZoomFile(
                    JsonNodes.text(file.get("id")),
                    JsonNodes.text(file.get("file_type")),
                    JsonNodes.text(file.get("file_extension")),
                    JsonNodes.text(file.get("recording_type")),
                    file.path("file_size").asLong(0),
                    instant(file.get("recording_start")),
                    instant(file.get("recording_end")),
                    JsonNodes.text(file.get("status")),
                    JsonNodes.text(file.get("download_url"))));
        }
        return new ZoomMeeting(
                JsonNodes.text(node.get("uuid")),
                node.path("id").asLong(0),
                JsonNodes.text(node.get("topic")),
                instant(node.get("start_time")),
                node.path("duration").asInt(0),
                JsonNodes.text(node.get("host_id")),
                JsonNodes.text(node.get("host_email")),
                node.path("total_size").asLong(0),
                files);
    }

    private static Instant instant(JsonNode node) {
        String text = JsonNodes.text(node);
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(text);
        } catch (DateTimeParseException e) {
            return null;
        }
    }
}
