# Privacy

`@plq/use-persisted-state` stores only the values the application sets, in the storage backend the
application chose, and sends nothing itself. This document is that promise in detail: what the
library stores, where it stores it, what it logs, what it sends and how the data is removed. A
change to the library that stores more, stores elsewhere, logs more or sends anything breaks the
promise.

## What it stores

The library stores the values the application passes to the hook's setters, serialized with
`JSON.stringify`, under the definition name and the hook keys the application chose. It stores nothing
else and collects nothing of its own: no identifiers, no device information, no usage data, no
telemetry. Which values are persisted is the application's choice.

## Where it stores it

Only in the storage backend the application chose, through the adapter it passed to
`definePersistedState`:

- **`storages/local-storage`, `storages/session-storage`** — the browser's Web Storage for the
  application's own origin, on the user's device. A `sessionStorage` entry ends with the tab
  session. A `localStorage` entry outlives it, for as long as the browser's own policy keeps it:
  the site or the user can clear it, and a browser can delete it on its own, as when a private
  browsing session ends.
- **`storages/browser-storage`, `storages/chrome-storage`** — the extension's `local`, `sync` or
  `managed` storage area. The `local` area stays on the device. The browser vendor's sync service
  replicates a `sync` area. An application opts into that by choosing the area; the library never
  selects it. Administrator policy fills the `managed` area, which is read-only for the extension.
- **A custom adapter** — wherever that adapter writes. The contract it implements is in
  [docs/storage-api.md](docs/storage-api.md).

Each definition keeps all of its keys in one entry, `persisted_state_hook:<name>`;
[How values are stored](README.md#how-values-are-stored) gives its shape. The entry is a plain,
unencrypted string — see [SECURITY.md](SECURITY.md).

## What it logs

The library writes to the console only to report a read that failed: an entry it cannot parse, or a
`get` that an asynchronous backend rejected. The report is one `console.error` call that carries the
error as the parser or the backend raised it. A JSON parser's message can quote part of the text it
rejected, or all of a short one, so a fragment of a stored entry can appear in the console. The
library logs nothing for a failed write.

A failed write reaches the application instead. A setter called on an entry that will not parse
throws or rejects with the parser's error, which can quote the entry in the same way. When the read
that rolls back an asynchronous write fails too, the setter rejects with an `AggregateError` that
also carries the backend's read error. The application decides where that error goes.

## What it sends

Nothing. The library contains no network code: it opens no connections, calls no endpoints and
reports to no third party.

Stored data can still leave the user's device through the backend the application chose, as the
list above says: a `sync` area that the browser vendor replicates, or a custom adapter that sends
what it is given.

## How it is removed

`clearPersistedState(definition)` asks the adapter to remove the definition's whole storage entry, and
the entry is gone once that call succeeds. The library persists the data nowhere else. Two things are
outside the library: a copy that a sync service or a custom adapter keeps, and the `managed` area, which
only administrator policy changes.
