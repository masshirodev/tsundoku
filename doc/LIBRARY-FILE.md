# The library file

SAVE THIS LIBRARY writes a library to one file, `tsundoku-<install>-<day>.tsundoku`,
and any tsundoku opens it: the self-hosted one, the web edition, the phone app's
own library. It is the same code in all three. It is not a backup of the
database ([`BACKUPS.md`](BACKUPS.md) is that), and not Mihon's backup.

- `src/lib/library-file/`: the file itself. Sealing and locking
  (`container.ts`), packing (`pieces.ts`), the records (`records.ts`,
  `tables.ts`, `settings.ts`), the checks (`check.ts`) and the reader
  (`read.ts`). No database and no `fs`.
- `src/lib/server/library-file/`: the half that reads a database and fills one.

Both use only what Node and every browser have built in
(`CompressionStream`, `crypto.subtle`, `ReadableStream`), so nothing of it is
replaced in the web build.

## The container

All numbers are big-endian.

| Part     | Bytes                                                                                |
| -------- | ------------------------------------------------------------------------------------ |
| Header   | magic (8), container version (1), locked or not (1), digest of the header (8)        |
| ↳ locked | between those last two: rounds (4), salt (16), nonce prefix (8), password check (16) |
| Blocks   | 1 MiB of the inside each, the last shorter, and 16 bytes after each that check it    |
| Trailer  | `TSUN-END` (8)                                                                       |

- **Blocks are cut by size, never by what is in them.** A locked file therefore
  shows that it is locked and its size, and nothing else: not where a picture
  starts, nor how many there are.
- **Each check covers the block, its number, whether it is the last, and the
  header.** A block missing, repeated, swapped or added, and a file cut exactly
  between two blocks, all fail. Without a password the check is a chained
  SHA-256: it finds damage, and proves nothing about who made the file. With
  one it is AES-256-GCM.
- **The password** goes through PBKDF2-SHA-256 with 600,000 rounds, the slowest
  derivation both Node and a browser have built in. It is normalised (NFC)
  first, since one keyboard sends é as one character and another as two. The
  password check is sealed on its own, after the header's digest has held, so a
  wrong password and a damaged file are told apart.
- **The rounds come from the file**, so they are bounded before anything is
  derived.

## The inside

Pieces, one after another: a kind (1), a length (4) and the bytes. A piece of
text is up to 1 MiB of records deflated on its own; a piece of a picture is its
bytes as they are, since WebP and MKV don't shrink. One piece and one block are
all a reader or a writer holds.

## Limits

`src/lib/library-file/limits.ts`. The file is foreign input, so everything it
can make a reader keep has an end, far above a real library: 1 MiB a piece, 32
million characters a record, 12 brackets deep, 1 GiB of text, 2 GiB a picture,
200,000 series, 5 million entries, 20 million readings, 500,000 highlights.

## Refusals

`LibraryFileRefused` carries its reason as data (`refusal.ts`); the screens
word it.

| Reason               | With                                   | When                                               |
| -------------------- | -------------------------------------- | -------------------------------------------------- |
| `not-a-library-file` |                                        | it doesn't start as one                            |
| `cut-short`          | `got`, the bytes that arrived          | its trailer isn't there                            |
| `damaged`            | `what`, for a log                      | a check fails, or it says something no library can |
| `newer`              | `format`, `app` (its version, or null) | its format's number is past this one's             |
| `locked`             | `bytes`, its size                      | it is locked and no password was given             |
| `wrong-password`     |                                        |                                                    |
| `too-large`          | `what` and `limit`                     | a limit above                                      |

A file cut short can't say how much there was: it is written as it is made, so
its size isn't in it.
