# Assistant — the list of models

The AI services form in the web app offers the models an AI service has, so a user picks one
instead of typing an exact id. This note covers where that list comes from: today the AI service
itself, asked with the user's key; later, possibly, a list a deployment chooses. It belongs with
`assistant.md` (the assistant's main note) once that lands on `main`.

## Rules that are load-bearing

- **The key is never answered and never logged.** `ModelListRequest` and `AiServiceEndpoint` print
  without it; an error carries only the AI service's own message.
- **Every call goes through `AiServiceHttp`.** `getJson` shares `postJson`'s address policy
  (`AiServiceEndpointPolicy`: public addresses, or a dedicated install's named private hosts), its
  5-minute deadline, its 4 MB cap, no proxy, no redirects, no retries.
- **A stored key goes only where it was given.** It is used for a list only while the request's
  kind and URL match the saved service's, the rule `update` already keeps. Otherwise the form must
  send the key again (400 on `apiKey`).
- **The form asks once a whole key is there, never per keystroke or on a timer.** One list per
  user at a time, in a place of its own (`RunGate.admitList`), so a list and the test after a save
  never wait on each other. A newer list aborts the older one's call, since the form has moved on
  from it, and it counts in the gate's eight. A list call is aborted after 30 seconds
  (`ModelListing.DEADLINE`), not a model answer's 5 minutes: a list comes at once or not at all, and
  the form waits on it.
- **The route and its answer do not change with where the list comes from.** The web app reads
  `source`, and `description` and `recommended` when they are set. A new source is a new
  `ModelSource`, not a new route.

## The route

`POST /api/assistant/ai-services/models` (a POST because the body may carry a key typed in the form):

```
{ "kind": "OPENAI_COMPATIBLE", "baseUrl": "https://llm.example.com/v1", "apiKey": "…" }   // typed
{ "kind": "ANTHROPIC", "serviceId": "<uuid>" }                                         // stored
→ 200 { "source": "AI_SERVICE",
        "models": [ { "id": "…", "displayName": "…", "createdAt": "…",
                      "description": null, "recommended": null } ] }
```

- Anthropic: `GET /v1/models?limit=1000`, then `&after_id=<last_id>` while `has_more`, at most 10
  pages. OpenAI and compatible services: `GET <root>/models`, one answer. At most 1000 models.
- OpenRouter routes to hundreds of models, many without tools, which the assistant needs. At its
  host the list asks `?supported_parameters=tools`, OpenRouter's own filter, and reads its `name` as
  the display name. It is the one host named in the code; the test after saving still checks tools.
- 404, 405 or 501, or an answer without a `data` array, is 422 `ModelListUnavailable`: the service
  has no list here, and the form lets the user type the model. Any other refusal is mapped as a
  call's would be (`AiServiceErrors`), so a wrong key is still `AiServiceRejectedKey`.
- The answer is the AI service's own list, unfiltered. Choosing what to show (chat models only,
  folding dated snapshots into their model, words for each) is the web app's, which keeps its own
  catalog for that (`frontend/docs/assistant-model-picker.md`).

## Later: a deployment that chooses the AI and the models

A storage provider's dedicated install, or a company's own, may want to decide which AI the
assistant uses and which models people may pick, rather than each user bringing a key. None of this
is built. The pieces above are shaped so it can be added without changing the route or the web
app's reading of it.

```
                       ┌──────────────────────────────┐
  POST …/models ─────► │ ModelSource (one per install)│
                       └──────────────┬───────────────┘
            ┌─────────────────────────┼──────────────────────────┐
            ▼                         ▼                          ▼
  AiServiceModelSource      InstallModelSource           ManagedModelSource
  (today: the user's key,   (the deployer's list in       (the deployer's own AI
   the AI service's list)    configuration)                service and key)
```

What each would add:

- **A list in configuration** (`app.assistant.models.*`: per kind, `id`, `label`, `description`,
  `recommended`). The answer's `source` is a new `INSTALL` value and carries the deployer's words,
  which win over the web app's. With `restrict`, only those ids may be saved or run: enforced in
  `AiServiceService` and the run, not only in the form.
- **An AI service the deployment provides.** The deployer configures its kind, URL and key (from the
  secret manager, never the database), and users add no key. `AiServiceEndpoint` then comes from
  configuration instead of the user's row, which is why runs already reach it only through
  `AiServiceService#endpoint`. The models are the deployer's list, or that service's own list asked
  with the deployer's key (an internal OpenAI-compatible gateway answers `/models` like any other).
  Its host goes in `app.assistant.private-hosts` if it is internal.
- **Both**: the deployer's service offered first, and users still allowed to add their own, or not.
- **The install config says which** (`GET /api/install/config`), for example
  `assistant: { aiServices: USER | PROVIDED | BOTH, models: AI_SERVICE | INSTALL }`, so the web app
  hides the key field or the "type your own model" option before it asks.

## Rejected

- A model list kept in the server for the hosted service: the descriptions are words on screen, which the
  web app owns and can change without a backend deploy. A deployment's own list is the exception.
- `GET` with the key in a header or query: a typed key must not sit in a URL or an access log.
- Loading the list when the key field loses focus: it would send half-pasted keys unasked.
- Filtering the AI service's list here: the web app filters with its catalog. A compatible
  service's list is filtered only where the service offers a filter of its own (OpenRouter's).

## Open questions

- Should a deployment's `restrict` also apply to services saved before it was turned on?
- Who keeps a deployment's list current: its own configuration, re-read at each deploy, is the
  simplest answer.
