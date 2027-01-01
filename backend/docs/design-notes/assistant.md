# Assistant

The in-app assistant runs on the user's own AI service: Anthropic Messages or an OpenAI-compatible
Chat Completions service (`assistant/aiservice/`). `AssistantRunner` (`assistant/run/`) asks the
model, runs its tool calls and sends the results back until it answers. This note covers Anthropic's
thinking models, the assistant's tools, and the rules for what it may do without asking. It is not
yet the full note on the assistant.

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
  versioning (`packages/s3-endpoint-kit`). Azure sets versioning on the account and does not say
  whether it is on: its `NOT_REPORTED` reads as "may be gone for good" and offers neither, since
  only Azure's own tools turn it on. An account with a hierarchical namespace answers 501:
  `NOT_SUPPORTED`.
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

## Tools

The assistant calls the MCP file tools in-process through `AssistantTools`, which offers only
`AssistantTools.NAMES`. A new MCP tool reaches the assistant only once it is added there.

- **Left out:** the upload tools, since the user uploads in the file browser; `measure_bucket`,
  since `stat_prefix` answers in one call; the automation tools, until they have a card of their
  own (never the secret tools, which would put a secret in the AI service's history); and the version tools, on S3 and
  Azure alike: a purge needs a card of its own first.
- `read_object` answers without its download link: a link the model holds is the file itself, so
  it asks `create_download_link`, which reads the bucket like any read.
- MCP text that names a tool left out, or tells the model to ask in text, is reworded
  (`AssistantTools.REWORDED`): in descriptions, schemas and refusals, and in `list_multipart_uploads`
  results only, so a file's own text never changes.
- `ChangeClassifier` treats any tool it does not list as a read, so **a tool that can lose data must
  be listed there before it joins `NAMES`**.

| Tool | Class | Reads the bucket (rule 1) | Can lose data (rule 2) |
|---|---|---|---|
| `list_connections`, `list_buckets` | read | no: names only | no |
| every other read, links included | read | yes | no |
| `write_object` | create; overwrite with `overwrite` or `ifMatch` | no | when it overwrites |
| `copy_object`, `copy_prefix` | create; overwrite with `overwrite` | no: see Copies into another bucket | when it overwrites |
| `move_object`, `move_prefix` | move | no: see Copies into another bucket | with `overwrite` (one that replaces nothing is refused by the tool where files are already there) |
| `delete_object`, `delete_objects`, `delete_prefix` | delete | no | yes |
| `abort_multipart_upload` | abort uploads | no | yes, unless the server reads that the upload started at least a day ago (`list_multipart_uploads`, as `abort_unfinished_uploads` judges it): parts are not versioned, and a younger or undated upload may still be running |
| `abort_unfinished_uploads` | abort uploads | no | with `includeRecent`: without it the tool leaves alone any upload started in the last 24 hours |
| `set_object_metadata` | change | no | no |
| `set_storage_class` | change | no | no, but it asks: it can cost money |

## Assistant rules

### The goal

The rules serve two goals only: **the user knows what goes to the AI**, since what it reads cannot
be taken back, and **the user does not lose data by accident**, since a model can misread a request
or follow text hidden in a file. A card asked for anything else is a bug: a user asked too often
stops reading the cards.

### The limit

**The assistant never has more access than the user.** Each call runs as an `AssistantCaller`
holding only the MCP file permissions it needs, in only the buckets it names
(`AssistantRunner#callerFor`), through the same checks as an MCP token. A mistake in the rules
cannot reach past the user's own access, and a share needs no rule of its own.

### Rule 1: ask once before a bucket's data goes to the AI

- A call whose answer carries a bucket's file names or contents asks once per bucket and AI
  service (`assistant_bucket_permissions`): the service, not the model, is where the data goes.
  The reads one model step asks for on one connection share one card, for every bucket they
  name; a read that names no connection is refused.
  Allow is kept until the user stops it in settings (Stop reading), which reaches open chats at
  their next call; Don't allow refuses that call. Deleting an AI service deletes its rows, and so
  does giving it a new address.
- Until a bucket may be read, the AI is not told which files the user selected in it.
- A chat stays on its first AI service and that service's address, since its history holds what
  was read: a run on another, or after the address changed, is refused with `AiServiceChanged`,
  whose `conversationAiServiceId` lets the app offer to stay on it.
- Cards and settings name a service by its name and who runs it (`AiService#runBy`):
  "Work (Claude) · Anthropic".

### Rule 2: ask before anything that cannot be undone

- A call that can lose data (the table) asks unless versioning is on in every bucket where it
  loses data (for a move that replaces files, its destination).
  The card offers to turn versioning on (`TURN_ON_VERSIONING`, or `ASK_OWNER` on a shared
  connection): that, not an "always" setting, is how a user stops being asked.
- A storage class change asks too, once per bucket per request, whatever the class and with
  versioning on: it keeps the bytes but can change how fast a file opens and what the provider
  charges. The card names no restore time or price: the server holds no provider's behaviour. The
  server reads each named file's current class (`get_storage_class`, only for the keys sent), and a
  file already in the class asks nothing, since the tool then writes nothing. A class name or key
  the tool would refuse asks nothing.
- Calls of one kind in the same buckets, copied from the same source, share one card. Allow covers
  that kind there until the user's next message; Don't allow refuses them all. A card that counted
  folders counts them all again after Allow, and asks again if they grew.
- `list_multipart_uploads` runs with Write, since the tool lists uploads only for a caller that
  may write; it still asks as a read.

### Copies into another bucket

A copy or move between two buckets asks when its source is a bucket the assistant may not read
(else it could copy files where it may read them), or its destination may be public
(`PublicBucketCheck`: a bucket the user does not own, or one the probe gives no clear answer for,
counts as possibly public). Allow covers copies between those two buckets until the user's next
message, and does not let the assistant read the source. Copies inside one bucket never ask. One
that replaces nothing but would land on files already there is refused before its card
(`ChangeInspector#occupiedDestination`): the tool would refuse it after Allow.

### The card

The server writes the whole card (`ConfirmChangeArgs`, worded in `ConfirmationCards`), so a new question
needs no change in the web app. A name the user or the model chose appears only as a `value` part,
shown as plain text. The answer names a choice by its id; one the card did not offer refuses. What
Allow does stays on the server (`CardQuestion`).

A line's parts carry a `weight`: `STRONG` for what is lost or shared, `MUTED` for the reason. A
change card's `footnote`, shown under the buttons, says what Allow covers beyond what it lists. A
storage class card sends `storageClass {from, to}` (from absent when unknown or mixed) so the web
app can add what it knows of a provider. All three are only added: an older app ignores them, and
an unknown weight reads as normal.

### Checking what the rules cost

After changing a rule, run `ASSISTANT_SIMULATION=true gradle test --tests
'*AssistantRulesSimulationTest'`: it replays real tasks and writes every card a user would see to
`build/assistant-rules-simulation.md`. CI skips it.

### What the rules do not cover yet

Text hidden in a file can still make the model move data where the user did not mean: a copy into a
private bucket someone else can read, or a new file in a public bucket carrying text it read.

### Not built yet

- `list_connections` still shows every connection's endpoint and owner email.
- Audit rows for a bucket allowed or stopped.
- `V068` drops `assistant_consents`, the old "don't ask again" answers, which nothing reads.
