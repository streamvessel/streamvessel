# Changelog

## 1.12.0

- Connect Zoom: browse, play and download your recordings, and archive them to your S3 storage on a schedule. Needs a Stream Vessel account
- See a file's old versions: open, compare and restore them, and bring back deleted files. Works in S3 buckets that keep versions
- Let people you share a connection with see and restore old versions, and see who restored or removed what
- Compare two files side by side
- Open Word documents and Excel or OpenDocument spreadsheets, and CSV files as a table
- Dark mode, with a Light, Dark or System setting
- The log viewer opens Datadog log archives, and .zst files open like .gz
- Share a folder with AI apps from the explorer, choose what each app may do, and see what it did, with a CSV download
- Send a share invitation again
- Tell you when the storage provider itself blocks access

## 1.11.0

- Markdown files open as a preview, with a Source toggle; relative images and links work
- Switch bucket from the breadcrumb, copy a location's path, and see when a bucket is public-only
- Delete a folder in one go, with a running count; the folder stays locked until it is done
- Uploads and copies of many small files are much faster: several at a time, between connections too
- WebDAV: upload several files at once; copies into new folders no longer fail
- An empty folder offers Refresh beside Upload
- No blinking or leftover rows while files move
- A pane left on a removed connection is cleared
- Zoom and Webex: fewer rate-limit errors, sign-in finishes reliably, trashed files are never shown as processing

## 1.10.3

- Connect Webex: browse your recordings and the recycle bin, and archive recordings to your storage automatically
- Share a file or folder with a public link, with an expiry and an optional password. Anyone with the link opens it in Stream Vessel's viewer, signed in or not. Invites, public links and pre-signed links now share one Share dialog
- One progress panel for uploads, copies and moves, with total speed and time left; copies between different kinds of storage show their progress, and copying to Google Drive names the folder
- Storage errors use the provider's own words and point out a mistyped key
- Drop, New folder and Paste are refused where nothing can be written, instead of failing later
- Import AWS connections again; imports are checked like the form
- Cut-off names expand in place on hover; column widths stay steady; the file list keeps its scroll position
- A folder made from the folder tree's menu shows up right away
- A device connection with a wrong guessed region corrects itself
- Smoother scrolling, hovering and dragging in big folders

## 1.10.0

- Rename files and folders, on S3 and WebDAV
- Undo a move, rename or delete
- Copy, move and rename files bigger than 5 GiB
- When a copy, move or upload would land on a name that is taken, choose Replace, Skip or Keep both, for all files at once or one by one
- Download a whole folder with its subfolders, or a selection into one folder, and save straight to Downloads keeping the folders
- Browse zip, tar and gz archives as read-only folders, and open a .gz as the file inside
- Open log files and folders in a log viewer: filter, search and query them in Events, Table and SQL views
- One viewer window with next and previous. PDFs get a phone reading mode, zoom, rotate, outline and full screen; images fit the screen and zoom; video and audio stream straight from storage; AVI and WMV play in the browser, camera AVIs included
- The text editor detects the language, wraps lines, saves with Ctrl+S, asks before discarding changes, and saves in the encoding it read, never over a failed read or someone else's save
- Create buckets on S3 connections, with a region field for each provider
- Work from the keyboard in both explorer views, with the keys shown in the menus
- Ctrl/Cmd+click and Shift+click select files; the row menu is always visible and opens on right-click; the toolbar fits on one row with a More menu; the explorer uses the full width of wide monitors; big folders load a page at a time
- Delete says it is permanent and names what goes; Create folder says when the name exists; Properties shows a summary first, with one Save
- The connection dialog offers path style for Other providers, explains failed tests more clearly, and supports assume role on MinIO and Ceph
- The welcome page has a tile and a setup guide for each provider
- Better contrast, screen-reader names, a skip link and one date format everywhere
- A search result lands on the file again, and the item menu no longer runs into its border

## 1.9.0

- Add WebDAV storage beside your S3 connections: Nextcloud, ownCloud, a NAS or any server that speaks WebDAV. Browse, upload, download, edit, copy, move and delete, signed in with an app password you can change later
- One Add connection button for every kind of storage: pick S3 or WebDAV, then where to keep it. Kinds that are not ready yet are shown as Coming soon
- Share a connection on your account with other people, and open connections shared with you. Sharing needs you to be signed in
- A new Maintenance page for each S3 connection lists its buckets by what needs attention: which ones a stranger can read, unfinished uploads you can abort so you stop paying for them, and how much each bucket holds
- Every bucket picker marks a bucket Public, Private or Unknown
- Limit an MCP token to the connections, buckets or folders you choose. Tokens now always expire
- AI apps you connected by signing in, such as Claude, are listed under Connected apps, where you can disconnect them
- A wrong clock on your computer no longer makes uploads and connection tests fail, and share links made on it no longer expire early. If an upload still fails because of the clock, it says so
- While a folder uploads, a pane open inside it no longer flickers after every file
- A Google or GitHub sign-in that does not complete now says so, instead of leaving you on an error page

## 1.8.0

- Sign in to Stream Vessel with a code sent to your email, or with Google or GitHub — the extension still works with no account at all, and signing in stays optional
- Save a connection to your Stream Vessel Cloud account and it is waiting on any computer you sign in from; a connection saved on this device keeps its keys in your browser as before, and you are asked which you want before the form opens
- Move a connection from this device into your account without retyping anything — the folder you had open and the buckets you had picked come with it
- Let an AI agent work your storage: issue an MCP token, point an MCP-compatible client at it, and it can browse your buckets, read what is in them, and upload, move and delete on your behalf — without ever seeing your access keys. Choose how far each token reaches and how long it lasts, and revoke it whenever you like
- Copy files between a connection on this device and one on your account, in either direction
- The connections screen separates what is on this device from what is on your account, and each connection form now says where that connection will be kept
- The two-pane Explorer is what opens by default
- Every toolbar action stays on screen whether or not you can use it, and one you cannot now says what it is waiting for — a selection, a folder you can write to, something on the clipboard — instead of disappearing
- The explorer's icons are drawn in one hand rather than three
- A copy or move shows how many bytes have moved and how fast
- Large transfers no longer freeze the tab while they run
- Each pane remembers the width you dragged it to
- Drop files anywhere in the file list, not only onto a row, and the pane a drop will land in is highlighted as a whole
- The upload panel closes once you have picked your files, and the file list no longer jumps as each one finishes
- Picking a connection clears the bucket list straight away and shows it loading, instead of leaving the previous connection's buckets on screen
- A host permission you declined is asked for once, and Retry is no longer offered for one you turned down
- A finished transfer no longer reads as though it is still running
- A move is no longer counted as a deletion, and a new folder is no longer reported twice

## 1.7.0

- Import files from your Google Drive into any folder, and send files from your storage to a Drive folder — choose the destination folder once, then send again with one click
- Google Docs and Sheets have no file to copy, so importing one now tells you to download it as .docx or .xlsx first
- Open several Explorer panes side by side, each on its own connection, bucket and folder
- Drag files and folders between panes, including between two different connections — a drag across connections always copies, so the original stays put
- Your panes, the folder each one is showing and the pane you were working in all come back after a reload
- A row at the top of every file list takes you up one folder
- Copy files between two different connections, even on different providers; a cut can't be pasted into another connection, and now says so instead of failing
- A transfer panel shows every copy or move as it runs, file by file, with a Stop that keeps whatever already copied and a Retry for anything that failed
- Cut, Copy and Paste now sit on the toolbar, cut rows dim until their transfer succeeds, and a status strip shows what is on the clipboard and how many items you have selected, with one click to clear it
- Pasting several files no longer reloads the whole folder once per file
- A connection test that can't reach the host now says so, and records what your provider actually returned
- Wasabi no longer prefills a us-east-1 host, and each hosted provider shows the shape of the host it expects
- Apply CORS saves your edits first, so it never runs with credentials you have just changed
- Column widths in the two-pane file list no longer stretch far past their content
- The item menu opens against its row instead of past the edge of the pane
- A download whose filename is encoded now shows the readable name
- Resizing the window no longer closes a dialog you have open
- A folder whose tree shows no subfolders now opens when you click it
- An upload, delete or new folder that finishes after you have switched connection no longer changes the folder you switched to

## 1.6.0

- Can't get a connection working? Send us the details in one click. We'll look at the error your storage provider returned and email you back — your secret key never leaves your device
- Copy, cut and paste files and folders from the item menu
- Item menu actions now always act on the bucket you opened them from
- An upload the provider rejects as too large reports what the provider actually said, instead of claiming a 5 TB limit

## 1.5.4

- Files and folders now carry colour-coded icons by type, in both browsing views
- Hovering a name too long for its column shows the full name
- Drag the column dividers in the two-pane file list to resize it, and the widths no longer jump around as you scroll
- Delete moves to the bottom of the item menu under a divider, and Upload and Create folder appear on folders only, where they act
- You can reach the last file in a folder again — both views scrolled short of it
- Dragging a file onto another file in the same folder no longer deletes it
- Folders holding more than one page of objects now list completely
- Deleting a folder reports the keys the provider refused instead of reporting success
- A failed download no longer stops every later download from working
- Switching bucket while a folder move is still running no longer corrupts the file list you switch to
- Edit is hidden on files it cannot edit — on images, video, audio and PDFs it only ever opened the viewer
- Delete with nothing selected warns instead of failing silently
- The app starts faster, with less to load before the first screen

## 1.5.3

- The two-pane Explorer is now available here, with the folder tree beside the file list
- Browser Back and Forward walk the folders you have visited, scoped per connection and bucket, so going back never drops you into another account's folder
- The breadcrumb shows the real s3:// path, and every part of it is clickable — including the bucket root
- The view switch uses icons that say what each view does
- A connection scoped to specific buckets no longer shows an empty file tree
- The row actions column keeps its icon fully visible when neighbouring columns are resized

## 1.5.2

- The browser window no longer scrolls in the explorer — the file list scrolls on its own in both views, so the toolbar and column headers stay put
- The folder tree scrolls inside its own pane on deep buckets instead of stretching the page
- The row actions button no longer sits on top of the list scrollbar
- On phones the connection and bucket selectors share one line, and opening either shows the full names
- The file table now adapts to the window width rather than the device, so a narrow window drops to a single column instead of cramming five
- Far more of a phone screen is given to the file list, and it ends flush with the bottom edge
- Toolbar actions have moved up beside the selectors into a single row, and the view switch is now icons with tooltips

## 1.5.1

- Buckets outside the connection's region now browse, upload and download correctly — an AWS account with buckets in several regions no longer errors on all but one of them
- Select rows with checkboxes in the S3 explorer instead of click-to-select, so opening a file and selecting it are no longer the same gesture
- Sorting behaves consistently across columns and views instead of differing between them
- Fix selections lingering on rows that no longer exist after deleting a folder, and drags started on a checkbox no longer begin a row drag
- Fix memory growth when previewing files — preview blob URLs are released instead of held for the whole session
- The rate prompt counts real impressions, backs off progressively, and stops asking for good once dismissed
- An available update is reported once per version rather than once per open tab

## 1.5.0

- Upload files or folders straight from a row's right-click menu, targeting that row's folder
- Redesigned upload progress panel — a summary block over collapsible Failed / In progress / Queued / Uploaded groups, so a single failure is no longer buried in a long list of identical rows
- Failed uploads now report what went wrong, with a failed row, a summary toast and batch retry, instead of leaving the panel stuck "in progress"
- Stopping an upload asks for confirmation first, and closing the panel no longer breaks later uploads
- The connection dialog detects a bucket name inside a pasted service-endpoint URL (e.g. my-bucket.nyc3.digitaloceanspaces.com) and offers to move it into the Bucket field
- Per-bucket CORS status in the connection dialog, showing why a check failed and warning when browser uploads may be blocked
- Fix size and name column sorting in the S3 explorer — size sorts by real size with folders grouped, and reversing the name column no longer scrambles rows
- Fix the update banner missing an available update in some cases

## 1.4.1

- Host access error recovery — when access to a connection's S3 or STS host is missing or was revoked mid-session, the extension now re-prompts for the grant and retries the operation automatically instead of showing a generic connection error
- S3 object dates display in your local timezone and locale, and sort chronologically instead of alphabetically
- Fix scoped connections for IAM users with prefix-only permissions — region detection and bucket probing no longer require ListAllMyBuckets
- Fix S3 explorer toolbar on narrow viewports — selectors size to their content and labels wrap instead of overflowing

## 1.4.0

- Fast in-bucket file search — search a folder or the whole bucket, with wildcards and full-path matching; cost-aware scanning pauses and asks before making more requests on large buckets
- Scoped connections — restrict a connection to a single bucket or prefix (s3://bucket/prefix/), works with least-privilege keys that can't list all buckets
- Permission-minimal by design: requests access to each S3 host on demand (via Chrome's native prompt, scoped to that endpoint) instead of holding standing access to your sites
- Removed unused permissions (identity, cookies) and the streamvessel.com host permission — the extension now runs fully local

## 1.3.0

- Share files via short-lived presigned URLs and copy multiple links at once from the new toolbar action
- In-product share popover plus a two-step rate prompt to make it easy to recommend the extension
- After applying an update, the extension tab reopens automatically with a success toast

## 1.2.0

- Welcome page on first install introduces the extension and guides you to your first connection
- Provider-first connection dialog — pick AWS, Cloudflare R2, Backblaze B2, MinIO, Wasabi, DigitalOcean Spaces, or Other
- Empty state on the connections page invites you to add your first connection
- Advanced section in the connection dialog hides region, assume-role and other expert options behind a disclosure
- AWS service-endpoint override available in the advanced section (FIPS, dualstack, VPC interface endpoints)

## 1.1.0

- Add S3 Assume Role connection support
- Add update banner that prompts to apply available extension updates

## 1.0.4

- Fix missing analytics event when creating an S3 connection from the extension

## 1.0.3

- Fix infinite sort loop when clicking column headers in S3 explorer
- Fix GA4 sort event firing excessively (tracked only on user click now)
- Fix Angular template build error with @ symbol in email display text
- Update extension name and description for Chrome Web Store discoverability

## 1.0.1

- Add anonymous usage analytics (Google Analytics 4) to understand feature usage and improve the extension
- No personal data, file content, or credentials are collected

## 1.0.0

- Initial release
