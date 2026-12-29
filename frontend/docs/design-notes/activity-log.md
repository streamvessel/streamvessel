# The activity log

The page that reads the server's audit log.

The Activity log (`/activity-log`, `sv/common/components/mcp/audit-log/`, behind the `MCP` flag)
reads the server's `/api/mcp/audit-log` (rules in `backend/docs/design-notes/audit-log.md`) 50 rows at a
time, newest first, never the whole log. The next page loads when the list's end comes within
1600px of view (`NearViewportDirective`) or on Load more, the only retry of a failed page.
`AuditLogService` is the one reader; `audit-log-filter.ts` builds the query, `audit-log-time.ts`
formats times. Rules that are load-bearing:

- **The filter lives in the tab's `sessionStorage` (`activity_log_filter`), never the URL**: a
  search or bucket name is customer data, and the URL goes to GA4.
- **The CSV download goes through `HttpClient`, never a link**, so a packaged app's bearer is
  added. The server caps a file (`X-Audit-Log-Truncated`) and answers 429 while another runs,
  which the download does not retry.
- **Load more and the download reuse the first page's query** (`shownQuery`): a preset's start
  moves with the clock, so a fresh query would skip rows.
- A custom range counts its days on the clock shown (Local or UTC), so it matches the day headings.
- "audit log" in code and the server, "Activity log" on screen.

## A connection's Activity

An owned account S3 connection's row on the connections page opens its Activity
(`storage-manager/component/connection-activity/`), a dialog that reads the server's `/api/s3/activity`
(`ConnectionActivityService`): restores, undeletes, versions deleted for good, versioning switched on
or suspended, and a share's access to old versions changed. It is not behind the `MCP` flag. It shares
the Activity log's row styles (`_activity-rows.scss`), day headings (`dayStarts`) and times, and
pages the same way, by `before`/`nextBefore`. A 404 (not the owner, or an older server) says the
activity is not available, with no retry. Its wording lives in `connection-activity-wording.ts`.
