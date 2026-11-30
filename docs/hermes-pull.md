# hermes pull: Cadence → hermes knowledge base (ASC-63)

Cadence is the system of record for health, fitness and food data: workouts, vitals, goals and the
food log. The Cadence app and Eva write to it. hermes keeps a **derived copy** for reasoning and
refreshes it on a schedule. Notion is not used for this data.

## Credential

`HERMES_READ_KEY`, sent as `Authorization: Bearer <key>`. It opens the three GET-only feeds below and
nothing else: no app route and no Eva route. A leaked copy can read health data but cannot change it.
The Eva key also works on these feeds. If neither key is set on the server, the feeds return 503.

Keep the key in hermes's secrets (`~/.hermes/.env`), never in a prompt.

## Feeds

| Feed | Rows | Natural key | Deletes |
|---|---|---|---|
| `GET /api/hermes/workouts` | session logs | `log_id` | none (logs are re-saved, not deleted) |
| `GET /api/hermes/vitals` | daily vitals (weight, BP, pulse, sleep) | `entry_date` | none |
| `GET /api/hermes/food` | food log entries | `id` | soft: `deleted_at` is set |

Query parameters, the same on all three:

- `user_id`: the Cadence user. Defaults to the owner, and must be an Eva-coached user (403 otherwise).
- `updated_since`: ISO-8601, **inclusive**. Leave it out for the first full pull.
- `limit`: up to 500 (default 500).

Response: `{ "items": [...], "next": "<timestamp>|null", "more": <bool> }`, oldest change first.

## Pull loop

```
cursor = load(feed)              # null on the first run
loop:
    page = GET feed?updated_since=cursor
    for row in page.items: upsert by natural key   # food: drop rows with deleted_at
    cursor = page.next ?? cursor; save(feed, cursor)
    if not page.more: break
```

- The row at the cursor comes back once more on the next pull, so upsert rather than append.
- Changes from the last 60 seconds are held back until the next pull. This stops a row committed
  late with an earlier timestamp from being skipped. It is the same rule as `GET /api/eva/changes`.
- Suggested schedule: every 15 minutes, alongside the Eva changes poll. Pulling more often only
  costs a few small requests.

Apple Health activity days and daily metrics are **not** served: they are never sent to Eva or hermes.

## Privacy

The derived copy holds private health data. It stays inside hermes: it is not shared outside, and
nothing sensitive is spoken aloud in the room by default (the Eva device rules from ASC-56).

## Jester

Cadence no longer sends anything to Jester: ASC-78 removed the sender and drain worker. Eva senses
events through `GET /api/eva/changes` and hermes reads data through these feeds. The leftover
`JESTER_*` variables in the VM's `.env` can be deleted, and the `cadence_event` item type in Jester
can be retired once nothing reads its old items.
