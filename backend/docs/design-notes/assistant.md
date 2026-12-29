# Assistant

The in-app assistant runs on the user's own AI service: Anthropic Messages or an OpenAI-compatible
Chat Completions service (`assistant/aiservice/`). `AssistantRunner` (`assistant/run/`) asks the
model, runs its tool calls and sends the results back until it answers. This note covers how the
assistant handles Anthropic's thinking models, and the designed access levels (last section). It is
not yet the full note on the assistant.

## Rules that are load-bearing

- **The model is never forced to call a tool.** Claude Opus 5.5 and Sonnet 5.5 answer a forced
  `tool_choice` (`any` or `tool`) with a 400, so `ChatRequest` has no way to ask for one.
- **Only a model-level complaint is `ToolsUnsupported`.** `AiServiceErrors` maps a 4xx to it only
  when the service says the model cannot use tools at all ("does not support tools", "function
  calling is not supported", ...). A complaint about one of our tool schemas or parameters is our
  request's fault: it stays `AiServiceRefused` with the service's own words, so the user is not
  told to pick another model.
- **One step gets 16,000 output tokens on every AI service** (`app.assistant.ai-service.max-tokens`,
  default in `AiServiceProperties`). Thinking counts against `max_tokens`, and Opus 5.5 and
  Sonnet 5.5 always think, so 4096 cut long steps short and their tool calls were refused as cut
  short; OpenAI's reasoning models count reasoning the same way. 16,000 is Anthropic's suggested
  ceiling for a request that is not streamed. It is only a ceiling: a step that needs less writes
  less. A self-hosted server with a small context window, or an older OpenAI model, may refuse
  it; lower the setting, or split it per kind of service, if that happens. The connection test
  asks for the same room, so such a service fails the test rather than the user's first message.
- **A confirm card offers to turn on versioning only when the storage said it is off.** The card
  reads the bucket's versioning (`ConfirmationCards`, cached one minute). `NEVER_ON` or `SUSPENDED`
  may offer turn-on (the owner) or ask-the-owner (a recipient). A 501 is `NOT_SUPPORTED`, and any
  other failure is `UNKNOWN` (`ConfirmCardVersioning`, the card's own type): both offer neither,
  and `UNKNOWN` says to treat the change as permanent. Reading a refusal as off told an R2 user to
  turn on versioning that R2 does not have. A turn-on the storage answers with 501 is
  `422 VersioningNotSupported`. The backend names no provider; the web app may know one has no
  versioning (`packages/s3-endpoint-kit`). An Azure connection is `NOT_SUPPORTED` without a read.
- **On an Azure connection the prompt says so**, with the same limits `list_connections` reports.
- **The AI service call is not streamed, so a long step can time out.** No data comes back until
  the whole answer is ready, and `AiServiceHttp` gives up after 3 minutes with none
  (`app.assistant.ai-service.answer-timeout`). A step that
  uses most of its 16,000 tokens on a slow model can hit that; the user then reads that the model
  took too long on one step (`AiServiceHttp#noAnswerReason`), not a raw socket error. Streaming
  the Anthropic call removes this.
- **Every AI service call is logged with its time and tokens** (`AiServiceClients`, one INFO line
  per call: kind, the model set and the model that answered, milliseconds, input and output tokens
  as the service reported them, `maxTokens`, whether it was cut short; a failure logs its code and
  status). Output tokens include thinking. These lines are how to check the limits above against
  real use. They hold no conversation text and no key.
- **A saved key is answered as at most its last four characters** (`AiServiceDto.keyHint`, V060),
  so the form can show `•••• a1b2` and the user can match it in their provider's console. The hint
  is taken on save (`ApiKeyHint`) only from a key of at least 24 characters whose last four are
  letters, digits, `-` or `_`: four characters of a local server's `sk-1234` are most of it. Never
  the prefix. `keySavedAt` is when the key was last saved. Both change only when a key is sent, and
  a service saved before V060 has neither until its key is replaced: the key cannot be read in SQL,
  and `createdAt` would date a replaced key wrongly. The hint is not a secret, but it is no more
  logged than the key.
- **No `output_config.effort` is sent.** Users pick any Anthropic model, and some (Haiku 4.5,
  Sonnet 4.5) refuse the parameter. Each model runs at its own default: `medium` on Opus 5.5,
  `high` on Sonnet 5.5.
- **Thinking blocks are dropped, never replayed.** `AnthropicMessagesClient` reads only `text` and
  `tool_use` blocks from an answer, so no request carries a thinking block. Keep it that way until
  the history is append-only (below).

## Why thinking blocks are dropped

Opus 5.5 and Sonnet 5.5 have *preserved thinking*: each thinking block's signature records
everything before it (`system`, `tools`, every earlier message). When a block is sent back, the
API checks that this prefix is unchanged. If it changed, the request may get a 400 ("bound to a
different conversation") or the model may read reasoning about content that is gone.

Anthropic's docs allow leaving out the oldest thinking blocks, the newest, or **all of them**. A
history with no thinking block has nothing to check, so it cannot fail the check. That is what the
assistant sends today.

Replaying is not a small change, because the runner edits history:

- `AssistantThread#trimTo(MAX_THREAD_CHARS)` drops older turns when a thread grows too long. Every
  kept block's prefix changes.
- A reply past `MAX_REPLY_CHARS` is cut before it joins the history, so the assistant turn sent
  back is not the one the API returned. Anthropic asks for turns to go back exactly as returned;
  whether a cut after the thinking block passes the check is unverified.
- Tool results are cut at `MAX_TOOL_RESULT_CHARS` before they are first sent. That is safe: a
  result is never changed after it was sent.

A replay would have to store each answer's blocks exactly as returned (empty thinking text
included), strip every thinking block whenever the thread is trimmed or a reply is cut, and keep
`system` and `tools` byte-identical for the life of a thread.

What dropping costs:

- The model re-plans each step without its earlier reasoning. Anthropic's docs ask for the
  thinking of a turn whose tool call is still open to be sent back, so that Claude finishes the
  round with its reasoning. This is a quality recommendation, not a 400.
- Notes the model writes between tool calls come back as progress-update `thinking` blocks with
  empty text by default, so the chat shows nothing between calls. `thinking.display: "updates"`
  (beta `thinking-display-updates-2026-08-18`) would return them as short text.

## Still to check against the real API

Nobody has run these with a real key yet:

1. A conversation with two or more tool-call rounds on `claude-opus-5-5` and `claude-sonnet-5-5`,
   thinking dropped: confirm no 400, and how well the second round goes.
2. The same with thinking replayed and history untouched, with the
   `thinking-binding-controls-2026-08-01` beta and `prefix_mismatch_behavior: "error"`: confirm
   the replay shape passes. Then decide whether replay is worth the work above.
3. A long step at 16,000 tokens: how often it runs past the 3-minute answer timeout before
   streaming lands.

## Access levels

**Status: designed, not built.** Until then the assistant has the user's own access everywhere
(`AssistantCaller`), held back only by the `confirm_change` card (`ChangeClassifier`). An **exchange** below is the user's message
through every answer to its cards, the span that already counts the 50 tool calls.

### Rules that are load-bearing

- **Four levels:** No access, Read only, Add files (new files and copies, never over an existing
  one), Change and delete (also overwrite, move, delete, metadata). The assistant may do what both
  its level and the user's own access allow; share levels are compared with
  `SharePermission#covers` (`connection-sharing.md`).
- **Where is a grant; what is a set of file permissions, as for MCP keys.** A `Grant` takes the most
  permissive scope that covers a key, and no `SharePermission` means "add, never overwrite" or
  "name only". So the levels are resolved first, nearest place winning, into non-overlapping places
  (each folder's setting carved out of its parent's), and each place carries its level's file
  permissions. The places join `ConnectionAccess#effectiveGrant` with the share and the
  connection's scope; the permissions are applied beside the grant, as `requireOperations` does for
  MCP tokens, and again in `ScopedStorageGateway`, so every tool and both ends of a copy or move are
  checked. The runner only turns a refusal into a card.
- **A level is set per place**: a connection, a bucket, or a folder, the shape of an MCP key's
  places (`mcp-server.md`, § Changing a key's places). **The nearest place wins, up or down**: a
  file follows its folder, else its bucket, else its connection, else No access. Shares and MCP
  keys take the most permissive scope; this one cannot, or no folder could sit below its bucket.
- **A folder action needs the lowest level under it.** Delete, move or copy of a prefix passes only
  if every place set inside it allows the action. Otherwise the card names the stricter folder
  ("Inside it, 2023 › raw is read only."), with no "always" choice.
- **A place with no access is not shown, by any tool.** Listings, searches (`find_objects`), totals
  (`stat_prefix`, `measure_bucket`) and upload lists leave it out and say how many places were left
  out ("1 folder not shown"). A No access connection is listed by name and id only, without
  endpoint or owner email. The explorer block sends only the connection, bucket and folder names
  until the bucket can be read: no selected keys, and nothing below a No access place.
- **Asking first is part of the same setting** (`asks_first`). It can be off only on a bucket or
  folder whose effective grant is full Change and delete; any other answer turns it back on. A
  level never removes a card otherwise: cross-connection writes and consent's 1000-object budget
  always ask.
- **Reading is asked for once per bucket.** What reaches the AI service cannot be called back, and
  reading is how injected text gets in. The first read asks, and the answer lasts. Seeing a bucket
  in the explorer is not permission to send it.
- **A card raises a folder or bucket, never a connection**, and offers the lasting choice only
  inside the bucket on screen. A connection is set in settings only.
- **Levels change only by REST calls on the web session**: the chip's menu, settings, or a card's
  answer naming its `confirmationId`. A tool result never changes one.
- **The model gets every tool**, so a call above the level brings up the card instead of "I can't".
  It is told the levels (`assistantLevels` in `list_connections`), to call anyway, and never to ask
  the user in text or name a button.
- **"This time" and "Don't allow" last one exchange.** Above the user's own access there is no card,
  only a line saying who can change it.

### Telling the user where their files go

The UI names the AI service ("Anthropic", or a custom address's host), promises nothing about
retention or training, and never says "consent". It says so once per AI service at setup, once per
bucket in the first read, quietly in the chip's menu and settings, and once after switching
service (which does not reset access). A share names the owner; a public link says so.

### Data and checks

- `assistant_levels` (user, connection, bucket, key prefix, level, `asks_first`, updated), places
  checked and normalised as MCP places are (`TokenScopeRows`), with `''` for an empty bucket or
  prefix (`mcp-server.md` gives why). The unique key leads with the user.
- **One read per exchange.** The user's rows are loaded once into a snapshot, and every call, folder
  check and listing filter resolves against it in memory; a level change replaces it. A folder
  check scans the snapshot's prefixes, never the bucket.
- **Migration:** a Read only row for each connection the user owns; none for shared or public-link
  connections (No access). Each `assistant_consents` row becomes its bucket's row at Change and
  delete, with `asks_first` false only where the effective grant is full; on a reduced share it
  keeps asking.
- When an owner lowers a share, the recipient's levels are lowered to match.
- Audit rows in the existing audit log (`audit-log.md`), when it is on: `ASSISTANT_LEVEL_CHANGED`
  (place, from and to, and where: chip, settings, card or share lowered) and
  `ASSISTANT_LEVEL_ALLOWED_FOR_REQUEST`.

### Not in this version

An owner's cap on recipients' assistants; levels set by a dedicated install; adding a folder's
setting from settings (it is made from the chip or a card).
