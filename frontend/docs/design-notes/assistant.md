# The assistant's chat

The assistant's panel: loaded lazily, on web and in the desktop app.

The assistant (`backend/docs/design-notes/assistant.md`; flag `ASSISTANT`, `ServerFeatures.shown('assistant')`,
hidden in the extension, and in the desktop app until the server's answer names it, so always while signed out) is a chat beside the explorer's panes: `AssistantDockComponent`
(`sv/assistant/`, in `SvModule`, small) loads `panel/` through `loadAssistantPanel()` when it first
opens. `panel/` is our own chat (`chat/`: `AssistantChat`, the conversation, and `AssistantChatComponent`,
the transcript and input) over `@ag-ui/client`'s `HttpAgent` on the server's `POST /be/api/assistant/agent`
(`AssistantAgent`), with no chat library. Rules that are load-bearing:

- **The panel is a chunk of its own and stays out of every other build.** Nothing outside `panel/`
  imports it statically; the extension's configurations replace `load-assistant-panel.ts`
  with `load-assistant-panel.none.ts`, so `@ag-ui/client` is not in them at all.
- **The agent's `fetch` passes no interceptor.** `AssistantAgent` takes the headers that prove the user
  from its `AssistantSession` for each run, and hands it a 401. In the desktop app that is
  `ClientTokenAssistantSession`: the account token as a bearer, no cookie, and a 401 forgets the token,
  which opens the sign-in page. On web it is `WebAssistantSession`: `X-XSRF-TOKEN` from
  `HttpXsrfTokenExtractor` (the token is Angular's own cookie reader's, never `CookieAccessor`,
  which answers null there), and a 401 goes to sign in. Either way it is sent inside the zone.
- **Every run carries what the explorer shows** (`forwardedProps.explorer`, which the server requires, and
  `aiServiceId`), sampled from the focused pane by `AssistantContextService` as the run starts and, for its
  context line, on each `ngDoCheck` of the dock (`sampleExplorer`): the panel is OnPush and made
  dynamically, so its own check never runs when the explorer changes. That check reads no rows: the
  selected keys are read once, as the run starts (`runView`). Its ids are the explorer's
  own, which already hold a scoped connection's root. Only an account S3 or Azure connection with a bucket open is
  `ready` (`onAccount`, so never a device connection); elsewhere the chat is replaced by why not, and the agent refuses a run (`NoBucketOnScreen`).
- **A run applies events to its own copy of the messages**, so nothing is added beside a running
  one with `addMessage`. A message sent while a run goes is queued at the server
  (`POST /threads/{id}/messages`) and shown as pending; when the run takes it (CUSTOM
  `sv.queued_message_taken`) the agent puts it into the stream as a user text message
  (`AssistantAgent.queued`). One the run ended without goes back to the input; a 409 `RunNotActive`
  sends it as the next run.
- **Stop asks the server** (`POST /threads/{id}/stop`), which finishes the step it is on and ends with
  CUSTOM `sv.stopped` and RUN_FINISHED, never RUN_ERROR; if that has not come within
  `STOP_GRACE_MS` the panel drops the stream. Stop sits where Send was.
- **`confirm_change` is the one tool the panel answers.** The server declares it (a run's `tools`,
  `context` and `state` are ignored, so the panel sends none), its card answers through the chat (`AssistantChat.answer`: the tool
  message, then the run that carries it), and the server answers a card the user moved on from itself,
  with `choice: 'NO_ANSWER'`. **The card is general: the server writes every word and choice**
  (title, lines, facts, list, choices, `confirm-change/confirm-change.ts`), and the card draws them
  as they come, so a new kind of question needs no change here. The answer is
  `{confirmationId, choice}`, the id of the button pressed; a past answer may still name `decision`.
  A `value` part (a name the user or the model chose) is text in a `<bdi>`, never markup, with its
  control and text-direction characters shown as U+FFFD, and links when it has a `place`. An
  unknown tone reads as WARN, an unknown style as PLAIN, an unknown part `weight` as normal, a
  `footnote` or `storageClass` the card does not get is left out, an unknown offer is dropped
  (`ConfirmChangeOffersComponent` knows TURN_ON_VERSIONING and ASK_OWNER), and a card that does
  not parse offers Don't allow (`DENY`) rather than waiting. The card takes the focus itself, never
  a button: the first choice may be the one that cannot be undone. It reads in a fixed order: title,
  lines, facts, list, buttons, footnote. The buttons are one row: the choices but `DENY`, then an
  offer (outlined), then `DENY` as text, so on a phone, where they stack, the safe choice is last;
  danger colour only on a `DANGER` choice. The versioning step takes the row's place until Back. The
  list shows 5 rows, then "and N more · show all" (the server still sends up to 20), a long name cut
  in the middle so its extension shows. The tone shows without colour too: danger a filled
  triangle, a warning an outlined one, a note a circle. An answered card is one row, its answer,
  which opens to the question.
- **A storage class card may say what the class means on the connection's provider**
  (`confirm-change/storage-class-notes.ts`), in place of its general muted line. The server holds
  no provider's behaviour; the web app knows the provider from the endpoint's host, only where it is
  the provider's own (no endpoint is AWS), and reads the class from `storageClass.to`. A note is
  added only for a provider and class checked against the provider's documentation, with that source
  in its test. Notes give no prices or day counts, and claim nothing the source does not say
  (Scaleway's GLACIER note names the restore only). The card parses its arguments
  against `CONFIRM_CHANGE_ARGS` before drawing them, since a call is shown while they stream. A
  card names the write it asks about
  (`toolCallId`), which the server sends only once the card is settled; a write whose result starts
  `Refused: ` or `Nothing to do: ` did not run, lists nothing again, and its row says why
  (`chat-rows.ts`). Read those markers, never the wording after them; only the line after a
  marker is the user's (`notRunResult`), the rest is for the model. A card whose write was refused after
  Allow says so ("Allowed, but not done: …"). Every other tool call is a row, which
  `AssistantChanges` (`storage-manager/file-actions/`) turns into explorer changes once a write
  tool's TOOL_CALL_RESULT lands.
- **A reloaded tab takes its conversation back** from the server (`GET /threads/{id}`), whose thread id
  the tab keeps in `sessionStorage` (`assistant_thread_id`) once the thread has run, so a fresh tab
  asks for nothing; a card still waiting comes back answerable, a run the server reports `interrupted`
  (the page left mid-answer, or an error) gets Send again, and a thread the server keeps nothing of
  (idle for an hour, or a deploy) answers with no messages, which starts afresh. A 429 says when to
  try again from its `Retry-After`, which `AssistantAgent` reads off the response.
- **An AI service is named by its name and who runs it** ("Work (Claude) · Anthropic", `aiServiceLabel`,
  from the server's `runBy`), the same in settings as on the server's cards. `AiServiceChanged` is no
  fault: the chat shows it as a notice naming both services, with Stay on the conversation's own
  (`RUN_ERROR.metadata.conversationAiServiceId`) beside Start a new conversation.
- **`@ag-ui/client` strips fields AG-UI does not define** before any subscriber sees an event, so
  the server sends what the AI service said in `RUN_ERROR.metadata.aiService`, AG-UI's open field, and
  its own signals as CUSTOM events.
- **A stream enters the zone at most every 250 ms** (`pacedIntoZone`, folding text and tool-argument
  deltas), and an answer still streaming is parsed again only after its last finished block
  (`stablePrefixLength`); the whole answer is parsed once when it ends.
- **The transcript follows the answer only while the reader is at its end**; scrolled up, it stays
  put and offers Jump to latest. It is `role="log"` with `aria-live="off"`: screen readers hear
  `LiveAnnouncer` say once that an answer ended, stopped or needs a confirmation, never each delta.
  A card that comes up asking takes the focus.
- **The chat loads nothing by itself.** `SafeMarkdownComponent` draws every answer: an image is a
  link, HTML is text, and a last pass drops anything that loads; `e2e/specs/web/assistant.spec.ts`
  asserts every request stays on the page's origin.
- **A place the assistant names only shows.** Tool rows and cards link the places in their
  arguments, and an answer links one written as `[label](sv:place?c=<connectionId>&b=<bucket>&p=<path>)`
  (the server's prompt asks for it; `places/place.ts`). The sanitizer keeps that scheme alone beside http(s)
  and mailto, redrawn from what it parsed (only `c`, `b`, `p`, percent-decoded, no `+` for space), and
  the chat catches the click: it never navigates. `AssistantPlaces` opens it through `FolderOpener`
  (`pane: 'focused'`, Shift for `'new'`) with a reveal: the focused pane on that storage keeps its
  element and moves in place (`ExplorerPanesService.reveal$`, `FileExplorerComponent`, `reveal-target.ts`),
  another storage draws the pane afresh, and a tree-table shell turns to the Explorer view; a
  connection the user lacks gets a toast. The pane asks `Connector.item` what the path names: a folder
  opens, a file is selected and scrolled to (its row spliced in when its page is not loaded, with no
  further page shown until the user acts), and something the connector says is gone opens the
  nearest folder still there, with a toast; a lookup refused or missing is no proof, and says nothing.
  A file link has an eye after it (drawn by us from the parsed place, `PLACE_VIEW`, held to the link by
  a word joiner) that also opens the file where it can be viewed, never a download. A tool's prefix
  argument is a place with `prefix` set (`prefixLink`), which shows the folder it is in and has no eye.
  Never add a parameter that acts: a link a prompt injection plants can at worst show the wrong folder
  or file.
- **No eval.** `zod-jitless.ts`, imported first by the module, turns off Zod 4's compiling (which
  `@ag-ui/core` brings), before any schema is made; the e2e spec runs the chat under the extension's CSP.
- **Styles** are the panel's and the chat's own SCSS on the preset's `--p-*` tokens, so the dark scheme
  follows; PrimeNG only for what the panel already used (`p-button`, `pTooltip`, `p-select`), and the
  input grows with `cdkTextareaAutosize`.
- **The AI services form picks the model from `settings/model-catalog.ts`**, a list per provider with a
  blurb each, through a `p-autoComplete` whose value is always the id (typed text is kept as typed). Re-check
  the catalog when a provider releases or retires a model. The "Suggested | My account" switch swaps it for the
  AI service's own list (the server's `POST /ai-services/models`), asked for without a click once a whole key is there
  (pasted, or its field left), never per keystroke. Qwen and OpenRouter are Service choices saved as
  OpenAI-compatible at a known address; open models are recognised by family (`openModelMaker`), never by a
  listed id. `docs/assistant-model-picker.md` has the rules.
- **A saved key is shown, never put in an input.** Changing a saved AI service shows `•••• a1b2`
  (the server's `keyHint`, the last four of a long key) and when it was saved, or "Saved key" for one the server
  kept nothing of; Replace key brings an empty input and Keep the saved key takes it away (`KeyState`).
  No placeholder value ever fills the field, so none can be sent as the key or kept by a password
  manager; the key input carries the password managers' ignore attributes (`markKeyInput`). A new
  service or address asks for a key with the way back to the saved one.
- **One rxjs.** `@ag-ui/client` pins rxjs 7.8.1 exactly; an override keeps one copy. The specs'
  bundler takes `uuid`'s Node build, so `vitest-base.config.ts` aliases it to the browser one, as the
  app's build resolves it.

## On a phone

Below 768 px (`NARROW_SCREEN_QUERY`) the assistant is a full-screen sheet over the explorer, not a
dock beside it. `AssistantSheet` (`sv/assistant/assistant-sheet.service.ts`, provided by the shell)
holds whether it is closed, open or peeking, and its history.

- **It opens from the bottom strip.** At this width the shell's status strip is always there when
  the assistant is offered, with a 44 px Assistant button at its end; the selection and the
  clipboard stay on its left. The strip is the shell's and is under both views, so the button
  survives a place link turning the tree-table into the Explorer view. A dot on it says an answer is
  running or a card is waiting (`AssistantSheet.activity`, set by the panel), so a hidden chat is
  never silent. It is a plain `pButton`: a `p-button` sets the `autofocus` attribute even with its
  input false, and took the focus as the explorer loaded.
- **The sheet covers the whole page, the app's top bar too** (`position: fixed`), since with the
  keyboard up about 400 px are left. It is sized to `visualViewport` (its height and `offsetTop`, on
  `resize` and `scroll`), which shrinks under the keyboard on iOS Safari and on Android Chrome's
  default alike, so the viewport tag stays as it is: `interactive-widget` would change every dialog.
  The input and the settings fields are 16 px, in pixels since the app's root size is 14 px, or iOS
  zooms on focus; touch sizes are pixels for the same reason. The sheet takes
  `overscroll-behavior: contain`, so a pull cannot reload the page under a running answer. No
  `viewport-fit=cover`: the browser keeps the page inside the safe area, and the input bar pads
  `env(safe-area-inset-bottom)` anyway.
- **One header.** A back arrow ("Back to files", the same as Back), the title with the context line
  under it, then New conversation and Settings, each 44 px. In settings it is a back arrow to the
  chat and "Settings" alone. Opening does not focus the input, whose keyboard would hide the
  transcript; it focuses the heading. Closing focuses the Assistant button.
- **The explorer stays mounted under it**, its scroll and selection kept, and is `inert` while the
  sheet is open; the sheet traps the focus. It is no `aria-modal` dialog: the selects append their
  lists to the body, which a modal would hide from VoiceOver.
- **Cards keep their layout.** On a touch screen (`pointer: coarse`) their buttons are 44 px tall
  and a file link's eye has a wider hit area, padded away from the link. Below 768 px the input asks
  "Answer above, or type", which fits.
- **A place link peeks.** Tapping one hides the sheet and opens the place; the strip becomes a
  "Back to assistant" bar that says whether an answer is running or a card waits, beside the
  selection the link made. Peeking is not moving on: the run goes on and a waiting card stays
  answerable. While peeking the sheet is hidden and its focus trap is off. The eye opens the viewer
  above the sheet, which stays. A link turns the tree-table into the Explorer view (above), whose
  folder moves push entries of their own: Back steps those first, then returns to the chat.
- **Back closes what the user opened, and nothing the URL says changes.** Opening the sheet narrow
  pushes an entry with the same URL (its `?path=` too) and a marker in `history.state`
  (`svAssistant: 'chat'`); a place link pushes one marked `'peek'` before the pane pushes its own.
  Landing on a `'chat'` entry shows the chat, on a `'peek'` entry peeks; leaving a `'chat'` entry
  for an unmarked one closes the sheet; an unmarked step while peeking is the explorer's own folder
  Back. The close arrow goes back when it stands on a `'chat'` entry, and otherwise only closes; the
  return bar goes back onto a `'peek'` entry's chat, and otherwise pushes a fresh `'chat'`. Each
  marker carries the sheet's generation (`svAssistantGen`: a name for the page load and a count of
  closes), raised by every close and return: entries left from an earlier opening, or an earlier
  load, are stale and read as unmarked, or Back would open a chat the user closed. A replace by the
  explorer (a rename or delete of the shown folder) drops the marker of the entry it lands on, so the
  return bar marks the chat entry again when it arrives on it unmarked. Back in settings closes the
  sheet, which opens on settings again. A reload or Forward onto a current marker opens the sheet.
  Wide, nothing is pushed and Back never closes the dock: beside the panes the explorer's folder
  entries sit over the chat's, and Back is theirs.
- **Crossing 768 px keeps everything**: the conversation, the draft and a running answer live in
  the panel; only the layout changes. Going narrow with the dock open pushes a `'chat'` entry unless
  the current one is one; going wide ends a peek, as the dock beside the panes shows both.
