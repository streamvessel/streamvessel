# Choosing the assistant's model

The AI services form in the assistant panel (`src/app/sv/assistant/panel/settings/`) asked for the
model as free text, so a user had to know the exact id their provider uses. Now they pick it from a
list of the provider's models, each with a few words on what it is good for, and can still type one
the list does not have.

## What it looks like

The form asks in this order: Service, API address (OpenAI-compatible only), API key, Model, Name.
The key comes before the model because it brings the account's own models.

```
Model                               ┌───────────┬──────────────┐
                                    │ Suggested │ My account·12│   ← which list the field offers
                                    └───────────┴──────────────┘
┌───────────────────────────────────────────┬───┐
│ claude-sonnet-5-5                         │ ▾ │   ← an input: type to narrow, or any id at all
└───────────────────────────────────────────┴───┘
Claude Sonnet 5.5 · Recommended · Fast and capable, moderate cost   ← describes the input
┌───────────────────────────────────────────────┐
│ IN USE                                        │   ← a saved service's model, first
│ RECOMMENDED                                   │
│ Claude Sonnet 5.5           claude-sonnet-5-5 │
│ Fast and capable, moderate cost               │
│ OTHER MODELS                                  │
│ Claude Opus 5.5               claude-opus-5-5 │
│ Most capable, slower, higher cost             │
│ …                                             │
│ 3 earlier versions not shown. Type a name to  │
│ find them.                                    │
└───────────────────────────────────────────────┘

A model the list does not know:
Not in the list. The test after saving checks it works with tools.

An OpenAI-compatible service before its list has come: the same field, with no list button.
Type the model's name, or enter the API key below to pick from your account's models.
```

The list of services names the model it knows ("Anthropic · Claude Sonnet 5.5") and shows the id
of one it does not. A tested row carries "Can use tools" or "Can't use tools", and the second offers
Change model. Changing a service opens its form under its own row; a new one opens at the top.

## Decisions

- **A catalog in the web app** (`model-catalog.ts`). The blurbs are words on screen, which the app owns.
  Anthropic: the four current models and three earlier versions. OpenAI: four current models and
  one earlier version. An OpenAI-compatible service has none. Mythos is left out: only verified
  organisations can use it, so only the account's own list should offer it.
- **The recommended model is also what the form starts with**: Claude Sonnet 5.5, and GPT-6.2 Sol.
  A change of kind brings the new kind's recommended model unless the user typed their own, as
  before. (The old OpenAI start, `gpt-5`, is retired.)
- **Blurbs compare a model with the others from the same provider**, in seven words at most, in
  plain terms: capability, speed, cost. Earlier versions have none; their heading says enough.
- **PrimeNG 21 `p-autoComplete`** with a dropdown button. It stays a real text input
  (`#ai-service-model`), so typing narrows the list and any id can be saved.
  - The saved value is always the id. A picked row saves its id, and the input shows the id. The
    row's name and blurb are in the row and in its `aria-label`, which is what a screen reader
    reads as it moves through the list.
  - The line under the field is the input's `aria-describedby`.
  - The button lists every model, whatever is typed (`dropdownMode="blank"`). Typing a model the
    list does not know opens nothing (`showEmptyMessage` off).
  - The list is appended to the body, never wider than the field. Opening it moves nothing: it is
    sized to the room below the field and opens there, its rows scrolling, or, when less than 150px is left below, to the
    roomier side (`fitList`, `listPixels`); at most 22rem, or half the screen on a phone, where the
    keyboard takes the other half.
  - The whole list folds earlier versions away, with a line saying how many; typing finds them. A
    saved service's model comes first, under In use.
  - The input turns off spellcheck, autocorrect and capitalisation, which would change an id.
- **`modelOptions(kind, { live, keep })`** builds the list, from the catalog or the account's own
  (below):
  - A dated snapshot (`-20251001`, `-2025-08-07`) counts as the catalog's model.
  - With the account's list, the catalog's entries the account lacks are left out, except the model the
    service is saved with.
  - Models the catalog does not know follow, newest first.
  - An OpenAI list keeps chat models only: names starting `gpt-`, `o<digit>` or `chatgpt-`, minus
    embeddings, speech, images, realtime and moderation.
  - Any list leaves out embeddings, speech, image and reranker models.
- **The test after a save is unchanged**: it still decides whether the model can use tools. It offers
  its tool with `tool_choice: auto`, which the newest Anthropic models require: they
  answer a forced `tool_choice` with a 400.
- **Claude Sonnet 5.5 is the recommended Anthropic model.**

## Qwen, OpenRouter and open models

Open models (Qwen, DeepSeek, Kimi, GLM, gpt-oss, Llama, Mistral, Gemma) are reached through
OpenAI-compatible hosts, and each host spells their ids its own way (`qwen/qwen3-coder` on
OpenRouter, `qwen3-coder:30b` on Ollama, `Qwen/Qwen3-Coder-…` on a vLLM). Their versions also change
every few weeks. So the app names no open model's id; it recognises families.

- **Two more entries in the Service field**: "Qwen (Alibaba Cloud)", which is Alibaba Cloud Model Studio, and "OpenRouter".
  Each is saved as an OpenAI-compatible service at its address (`SERVICE_ADDRESSES`), so the server sees
  nothing new, and a saved service at that address opens as that entry again (`choiceOf`). The
  address stays editable. Alibaba now documents a per-workspace host and says the shared one still
  works; that is the one filled in.
- **Qwen gets Alibaba's tier names** (`qwen-plus`, recommended, `qwen-max`, `qwen-flash`), which
  follow its newest model of each tier. Its numbered ids come from the account's own list.
- **OpenRouter has no catalog**: its list comes from the account (My account), and the server asks
  OpenRouter for the models that take tools only, which the assistant needs.
- **An open model in any account's list is known by its family** (`openModelMaker`), and those
  models get a group of their own, Open models. A row says only what its id says it is for ("Made
  for code", "Thinks first, slower"; `openModelWords`), never a ranking; the group already says it
  is open. The line under a picked one names the maker ("Open model by Alibaba (Qwen)"). A row with
  no name of its own is titled by its id without the host's maker prefix (`shortName`), with the
  full id beside it. Words from the server still win.
- **A model on the user's own machine** (Ollama, LM Studio) is out of reach of the hosted service:
  the server calls the AI service, and it calls only public addresses. A dedicated install can name its
  own private hosts in the server's `app.assistant.private-hosts`.

## The account's own list

A service's own list knows models the catalog does not, and an OpenAI-compatible service has only
that. The server asks it (`POST /be/api/assistant/ai-services/models`; the rules are in
`backend/docs/design-notes/assistant-model-list.md`):

```
{ "kind": "OPENAI", "baseUrl": null, "apiKey": "sk-…" }      // a key typed in the form, or
{ "kind": "OPENAI", "baseUrl": null, "serviceId": "ai-1" }   // the stored key, while kind and address still match
→ 200 { "source": "AI_SERVICE",
        "models": [ { "id": "…", "displayName": "…", "createdAt": "…",
                      "description": null, "recommended": null } ] }
```

- **Asked without a click once a whole key is there**: when a key is pasted (a paste is the whole
  key), when the key field is left after typing one (its `change`, not every keystroke), and at once
  when a saved service is opened, with its stored key while its kind and address are unchanged.
  Changing the Service asks at once only for a service at a known address: an address of the
  user's own, even one typed earlier and kept while another service was chosen, waits until its
  field is left. The
  "Suggested | My account" switch above the field asks too, and moves between the two lists once
  both have come. Each choice is always in view, disabled with its reason ("No suggestions for this
  service", "Enter the API key first").
- **A key whose prefix names another service** (`sk-ant-`, `sk-or-`, `sk-proj-`; `choiceForKey`) is
  answered with "This looks like an OpenRouter key" and a button that switches the Service. A bare
  `sk-` names nothing.
- **A refused key is said under the key**, where it can be fixed, not under the model.
- **A list holds only models that can chat**: embeddings, speech, image and reranker models are
  left out on every service, since none can run the assistant. On a host that prefixes the maker
  (`openai/gpt-6.2-sol`, `anthropic/claude-sonnet-5.5`) a model the catalog knows keeps its words.
  On OpenRouter and your own URL, Open models come before Other models.
- **Rows take two lines at most**: the name with the id beside it, then the words.
- **A service with no list is said once, plainly**: one neutral line saying to type the name, with
  no red, no hint repeating it and My account disabled.
- **The catalog stays until the list comes, and if it fails**, with one line saying why: the
  service has no list (`ModelListUnavailable`), or the server is older than the route (a 404 with no
  code, which a server older than the route and a service deleted meanwhile both answer: "Reload
  the page, or type the model's name"). Once a list has come, the switch says how many models it
  offers (what came, less what cannot chat), and the line under the field says something only for
  a list with none the assistant can use, or OpenRouter's filter ("Only models that can use tools
  are shown").
- **The model field stays one field.** With no list it is the same autocomplete with no button
  and nothing to open, so a list that arrives while the user types does not take the field away.
- **The model a service is saved with stays pickable** even where neither list knows it (a
  hand-typed id): it is a row of its own under In use, not counted in "My account · N", and the
  line under the field still says the list does not know it.
- **Once it comes, it replaces the catalog** through `modelOptions(kind, { live })`: the catalog's
  models the account lacks are left out, its own words stay on the rest, and models it does not know
  follow by their names. An OpenAI-compatible service gets a list to pick from at all.
- **A list belongs to the kind, address and key it was asked with.** Changing any of them drops it,
  and the request for one the form has moved on from is cancelled; an answer that still comes is
  ignored. The form keeps no copy of the key to tell them apart, only its length and a hash. A list
  is never retried: the form asks again when it needs to, and a retry would send the key again.
  The server gives lists a place of their own, apart from the test after a save, and a newer list
  aborts an older one's call (`backend/docs/design-notes/assistant-model-list.md`).
- **`description` and `recommended` come only from a list a deployment chooses itself** (not built;
  the server's note says how it would fit). When set, they win over the catalog's words.

## Rejected

- A catalog in the server only: a change of words would need a
  backend deploy. A deployment can still send its own words through the account's list.
- An editable `p-select` with a filter: its filter is a second input inside the list, and typing in
  the field does not narrow it.
- Showing the model's name in the input: whatever is in the input is what gets saved.
- Loading the account's list on every keystroke of the key: it sends keys the user has not finished.
  A paste or leaving the field is a whole key.
- A "Show my account's models" link under the field: users took the catalog for their account's
  list and never pressed it. The switch says which list is showing.
- Matching live ids exactly: dated snapshots would hide the catalog's entries.
- A "can use tools" flag per model: nothing could check it, and the test after a save does.

## Open questions

1. **Who keeps the catalog current?** No one yet. It should be checked when Anthropic or OpenAI
   release or retire a model.
2. **A deployment that chooses the AI and the models** (a provider's or a company's install) is
   planned in `backend/docs/design-notes/assistant-model-list.md`, not built. The route and its answer
   stay the same; the web app would read `source` and, from the install config, whether to hide the
   key field or the typed model.
3. **Should a "model not found" test offer to change the model too?** A refusal of tools does
   (Change model); a missing model would need the server to tell that refusal apart.
