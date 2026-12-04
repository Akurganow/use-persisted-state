# Privacy

This document is the privacy promise of `@plq/use-persisted-state`: what the hook stores, where it
stores it, and what it sends. Changes to the library are judged against it — a change that stores
more, stores elsewhere, or sends anything breaks this promise.

## What the hook stores

Exactly the values the consuming application hands to the hook's setters, serialized with
`JSON.stringify` — and nothing else. The library itself collects nothing: no identifiers, no
device information, no usage data, no telemetry of any kind. Which values get persisted is the
application's choice, not the library's.

## Where it stores it

Only in the storage backend the application chose, through the adapter it passed to the factory:

- **`local-storage` / `session-storage`** — the browser's Web Storage for the application's own
  origin, on the user's device. A `localStorage` entry persists until the site or the user clears
  site data; a `sessionStorage` entry ends with the tab session.
- **`browser-storage` / `chrome-storage`** — the extension's `local`, `sync` or `managed` storage
  area. The `local` area stays on the device. A `sync` area is replicated by the browser vendor's
  sync service — an application opts into that replication by choosing the area; the library never
  selects it. The `managed` area is read-only and populated by administrator policy; the library
  only reads it.
- **A custom adapter** — wherever that adapter writes. The contract it implements is in
  [docs/storage-api.md](docs/storage-api.md).

Each factory keeps all of its keys in a single entry named `persisted_state_hook:<name>`, a JSON
object with one property per hook key. Values are stored as plain, unencrypted strings, readable by
any code running on the same origin (or extension context) — see [SECURITY.md](SECURITY.md).

## What it sends

Nothing. The library contains no network code: it opens no connections, calls no endpoints and
reports to no third party. The only ways persisted data can leave the user's device are a browser
vendor's sync of an extension `sync` area the application chose, or the behaviour of a storage
backend the application itself supplies.

## How it is removed

The factory's `clear()` removes its whole storage entry, and the library keeps no copy of the data
anywhere else, so removing the entry removes all of it. The browser's own mechanisms — clearing
site data, ending a session, uninstalling an extension — remove it the same way.
