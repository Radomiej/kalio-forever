# Built-in personas and skills

Status: as built (2026-12-26). Code: `apps/kalio-api/src/common/seed-ledger.ts`, `PersonaService` and `SkillsService` (`onApplicationBootstrap`).

Kalio ships personas and one skill and stores them in the same tables as the user's own. **An update must never overwrite something the user changed.** For each field of each built-in item Kalio remembers a hash of the value it wrote last (`app_settings`: `seed.personas`, `seed.skills`). At every start:

| The field in the database | Result |
|---|---|
| equals the value in this version | nothing to write; the hash is remembered |
| equals what Kalio wrote last | refreshed to this version's value |
| anything else | changed by the user: kept |
| the whole item is missing | added again |

- Fields are independent: a persona with a changed tool list still gets prompt updates.
- Setting a field back to the built-in value makes it follow updates again.
- A refresh does not change `updatedAt`, which tells when the user last edited the item.
- A stop between writing the items and the hashes repairs itself: at the next start the values equal the version's and count as unchanged.
- An unreadable list of hashes means nothing is known, so every field that differs is kept.

## First start with this mechanism

Older versions overwrote name, tools and skills of built-in personas at every start and stamped all of them with the same time. So a persona with that common time was not edited since, and is refreshed one last time the old way (prompt only when it is a known old one, model and execution profile only when empty). A persona with another time was edited and keeps every field. The built-in skill keeps every field that differs, because its history is unknown; deleting it brings the current version back at the next start.

## Known limits

- A deleted built-in persona comes back at the next start (as before).
- A kept field stays as it is even if a later version needs a different value, for example a renamed tool in a changed tool list.

Versions up to 1.5.1 shipped five persona prompts with a dash or an arrow garbled by a wrong encoding. A start without a ledger replaces such a stored prompt when the garbled characters are its only difference (`persona-seed-prompts.ts`); with a ledger the normal rule for unedited fields does it.
