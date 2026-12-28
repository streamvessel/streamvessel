package com.streamvessel.be.webex.api;

import com.streamvessel.be.util.JsonNodes;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.client.ClientHttpResponse;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Webex's REST API, one call per method, with the access token passed in. Token handling, retries
 * and refresh live in {@code WebexClient}; this class only speaks HTTP.
 *
 * {@code api} never follows a redirect and is the only client that carries the token, to
 * {@code webexapis.com} only ({@link WebexHosts}); {@code download} fetches a temporary link, which
 * is signed by itself, and is never given one.
 *
 * Every recording call names the host with {@code hostEmail} on a company connection (an admin's
 * token reaches every host of the organization through it) and leaves it out on a personal one.
 */
public class WebexApi {

    public static final String API_BASE = "https://webexapis.com/v1";
    public static final int MAX_RECORDINGS = 100;

    /**
     * The longest listing window, in days. Webex refuses a {@code from}/{@code to} more than 30 days
     * apart; 29 leaves room for the hour a daylight-saving change adds to a window in a host's zone.
     */
    public static final int MAX_WINDOW_DAYS = 29;

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final Pattern NEXT = Pattern.compile("<([^>]+)>\\s*;\\s*rel=\"?next\"?");

    private final RestClient api;
    private final RestClient download;

    public WebexApi(RestClient api, RestClient download) {
        this.api = api;
        this.download = download;
    }

    public WebexPerson me(String token) {
        return person(get(token, URI.create(API_BASE + "/people/me")).body());
    }

    /** One page of the organization's people; {@code next} continues a listing. Admin scopes only. */
    public WebexPeoplePage listPeople(String token, String next) {
        URI uri = next != null
                ? WebexHosts.requireNextLink(next, "/v1/people")
                : URI.create(API_BASE + "/people?max=1000");
        Answer answer = get(token, uri);
        List<WebexPerson> people = new ArrayList<>();
        for (JsonNode node : answer.body().path("items")) {
            people.add(person(node));
        }
        return new WebexPeoplePage(people, answer.next());
    }

    /**
     * One page of recordings between {@code from} and {@code to}, which Webex holds to at most 30
     * days apart. {@code deleted} lists the recycle bin; {@code next} continues a listing.
     */
    public WebexRecordingPage listRecordings(
            String token, String hostEmail, Instant from, Instant to, int max, boolean deleted, String next) {
        URI uri;
        if (next != null) {
            uri = WebexHosts.requireNextLink(next, "/v1/recordings");
        } else {
            StringBuilder url = new StringBuilder(API_BASE)
                    .append("/recordings?from=")
                    .append(from)
                    .append("&to=")
                    .append(to)
                    .append("&max=")
                    .append(max)
                    .append("&status=")
                    .append(deleted ? "deleted" : "available");
            appendHost(url, hostEmail, '&');
            uri = URI.create(url.toString());
        }
        Answer answer = get(token, uri);
        List<WebexRecording> recordings = new ArrayList<>();
        for (JsonNode node : answer.body().path("items")) {
            recordings.add(recording(node));
        }
        return new WebexRecordingPage(recordings, answer.next());
    }

    /** The recording's details, with its temporary download links. */
    public WebexRecording getRecording(String token, String hostEmail, String recordingId) {
        StringBuilder url = new StringBuilder(API_BASE).append("/recordings/").append(component(recordingId));
        appendHost(url, hostEmail, '?');
        return recording(get(token, URI.create(url.toString())).body());
    }

    /** Moves the recording to the recycle bin, from which {@link #restore} brings it back. */
    public void moveToRecycleBin(String token, String hostEmail, String recordingId) {
        post(token, hostUri("/recordings/softDelete", hostEmail), Map.of("recordingIds", List.of(recordingId)));
    }

    /** Deletes a recording in the recycle bin permanently; one outside it is refused. */
    public void purge(String token, String hostEmail, String recordingId) {
        post(
                token,
                hostUri("/recordings/purge", hostEmail),
                Map.of("purgeAll", false, "recordingIds", List.of(recordingId)));
    }

    public void restore(String token, String hostEmail, String recordingId) {
        post(
                token,
                hostUri("/recordings/restore", hostEmail),
                Map.of("restoreAll", false, "recordingIds", List.of(recordingId)));
    }

    /** Registers a webhook for new recordings: the user's own, or the organization's ({@code org}). */
    public String createRecordingWebhook(String token, String name, String targetUrl, String secret, boolean org) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("name", name);
        body.put("targetUrl", targetUrl);
        body.put("resource", "recordings");
        body.put("event", "created");
        body.put("secret", secret);
        if (org) {
            body.put("ownedBy", "org");
        }
        return JsonNodes.text(
                post(token, URI.create(API_BASE + "/webhooks"), body).get("id"));
    }

    /** The ids of the token's webhooks whose target starts with {@code targetPrefix}. */
    public List<String> webhooksTargeting(String token, String targetPrefix) {
        List<String> ids = new ArrayList<>();
        URI uri = URI.create(API_BASE + "/webhooks?max=100");
        for (int pages = 0; uri != null && pages < 10; pages++) {
            Answer answer = get(token, uri);
            for (JsonNode node : answer.body().path("items")) {
                String target = JsonNodes.text(node.get("targetUrl"));
                if (target != null && target.startsWith(targetPrefix)) {
                    ids.add(JsonNodes.text(node.get("id")));
                }
            }
            uri = answer.next() == null ? null : WebexHosts.requireNextLink(answer.next(), "/v1/webhooks");
        }
        return ids;
    }

    public void deleteWebhook(String token, String webhookId) {
        try {
            api.delete()
                    .uri(URI.create(API_BASE + "/webhooks/" + component(webhookId)))
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .retrieve()
                    .onStatus(HttpStatusCode::isError, (request, response) -> {
                        throw refusal(response, "Webex refused the request");
                    })
                    .toBodilessEntity();
        } catch (RestClientException e) {
            throw new WebexApiException("Webex could not be reached", e);
        }
    }

    /**
     * Opens a temporary download link, with {@code range} passed on when given. No token: the link
     * is its own credential, and its host is not Webex's API.
     */
    public WebexDownload openDownload(String link, String range) {
        URI uri = WebexHosts.requireHttps(link);
        try {
            ClientHttpResponse response = download.get()
                    .uri(uri)
                    .headers(headers -> {
                        if (range != null && !range.isBlank()) {
                            headers.set(HttpHeaders.RANGE, range);
                        }
                    })
                    .exchange((request, r) -> r, false);
            int status = response.getStatusCode().value();
            if (!response.getStatusCode().is2xxSuccessful()) {
                WebexApiException failure = refusal(response, "The recording download failed");
                response.close();
                throw failure;
            }
            HttpHeaders headers = response.getHeaders();
            MediaType type = headers.getContentType();
            return new WebexDownload(
                    status,
                    response.getBody(),
                    type == null ? null : type.toString(),
                    headers.getContentLength(),
                    headers.getFirst(HttpHeaders.CONTENT_RANGE),
                    response::close);
        } catch (IOException | RestClientException e) {
            throw new WebexApiException("Webex download failed", e);
        }
    }

    private record Answer(JsonNode body, String next) {}

    private Answer get(String token, URI uri) {
        if (!WebexHosts.mayCarryToken(uri)) {
            throw new WebexApiException(502, null, "Refused to send the Webex token outside " + WebexHosts.API_HOST);
        }
        try {
            return api.get()
                    .uri(uri)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .accept(MediaType.APPLICATION_JSON)
                    .exchange((request, response) -> {
                        if (response.getStatusCode().isError()) {
                            throw refusal(response, "Webex refused the request");
                        }
                        JsonNode body = response.bodyTo(JsonNode.class);
                        if (body == null) {
                            throw new WebexApiException(502, null, "Webex sent an empty answer");
                        }
                        return new Answer(body, next(response.getHeaders().get(HttpHeaders.LINK)));
                    });
        } catch (RestClientException e) {
            throw new WebexApiException("Webex could not be reached", e);
        }
    }

    private JsonNode post(String token, URI uri, Object body) {
        try {
            return api.post()
                    .uri(uri)
                    .header(HttpHeaders.AUTHORIZATION, "Bearer " + token)
                    .contentType(MediaType.APPLICATION_JSON)
                    .accept(MediaType.APPLICATION_JSON)
                    .body(body)
                    .exchange((request, response) -> {
                        if (response.getStatusCode().isError()) {
                            throw refusal(response, "Webex refused the request");
                        }
                        byte[] bytes = response.getBody().readNBytes(64 * 1024);
                        return bytes.length == 0 ? JSON.createObjectNode() : JSON.readTree(bytes);
                    });
        } catch (RestClientException e) {
            throw new WebexApiException("Webex could not be reached", e);
        }
    }

    private static WebexApiException refusal(ClientHttpResponse response, String what) throws IOException {
        int status = response.getStatusCode().value();
        return new WebexApiException(
                status, response.getHeaders().getFirst("trackingid"), what + " (HTTP " + status + ")");
    }

    /** The {@code rel="next"} target of a {@code Link} header, or null. */
    static String next(List<String> links) {
        if (links == null) {
            return null;
        }
        for (String link : links) {
            Matcher matcher = NEXT.matcher(link);
            if (matcher.find()) {
                return matcher.group(1);
            }
        }
        return null;
    }

    private static URI hostUri(String path, String hostEmail) {
        StringBuilder url = new StringBuilder(API_BASE).append(path);
        appendHost(url, hostEmail, '?');
        return URI.create(url.toString());
    }

    private static void appendHost(StringBuilder url, String hostEmail, char separator) {
        if (hostEmail != null && !hostEmail.isBlank()) {
            url.append(separator).append("hostEmail=").append(component(hostEmail));
        }
    }

    static String component(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20");
    }

    static WebexPerson person(JsonNode node) {
        String email = null;
        for (JsonNode e : node.path("emails")) {
            email = JsonNodes.text(e);
            if (email != null) {
                break;
            }
        }
        String zone = JsonNodes.text(node.get("timezone"));
        return new WebexPerson(
                JsonNodes.text(node.get("id")),
                email,
                JsonNodes.text(node.get("displayName")),
                JsonNodes.text(node.get("orgId")),
                zone != null ? zone : JsonNodes.text(node.get("timeZone")),
                instant(node.get("created")));
    }

    static WebexRecording recording(JsonNode node) {
        JsonNode links = node.path("temporaryDirectDownloadLinks");
        return new WebexRecording(
                JsonNodes.text(node.get("id")),
                JsonNodes.text(node.get("meetingId")),
                JsonNodes.text(node.get("topic")),
                instant(node.get("createTime")),
                instant(node.get("timeRecorded")),
                JsonNodes.text(node.get("hostEmail")),
                JsonNodes.text(node.get("format")),
                node.path("durationSeconds").asInt(0),
                node.path("sizeBytes").asLong(0),
                JsonNodes.text(node.get("status")),
                JsonNodes.text(links.get("recordingDownloadLink")),
                JsonNodes.text(links.get("audioDownloadLink")),
                JsonNodes.text(links.get("transcriptDownloadLink")),
                instant(links.get("expiration")));
    }

    private static Instant instant(JsonNode node) {
        String text = JsonNodes.text(node);
        if (text == null || text.isBlank()) {
            return null;
        }
        try {
            return Instant.parse(text);
        } catch (DateTimeParseException e) {
            try {
                return OffsetDateTime.parse(text).toInstant();
            } catch (DateTimeParseException again) {
                return null;
            }
        }
    }
}
