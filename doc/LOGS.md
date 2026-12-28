# Logs, and a report to send

What a friend's install writes down, and how it reaches whoever helps when
something breaks: a file the friend saves and sends. Nothing is sent by
itself.

## The logs

`logs/` in the data folder ([`DISTRIBUTION.md`](DISTRIBUTION.md), "One data
directory"): `tsundoku.log` (the app), `engine.log`, `flaresolverr.log`.
The launcher writes them (`ops/release/launcher/log.ts`):

- **Every line stamped**: `2026-10-30T18:03:23.487Z INFO  ...`. A child's
  output is INFO, its errors ERROR, the launcher's own `--- starting` and
  `--- stopped (code)` lines say when each run began and ended.
- **Rotated**: before a file passes 5 MB it becomes `.log.1`, the old `.1`
  becomes `.2`, and so on; four old ones are kept. At most 25 MB a log. The
  size is counted in bytes, as on disk, so lines of multi-byte characters
  rotate in time too.
- **Written as it comes**, synchronously: a line is on disk before a crash
  can lose it. A few lines a second at most.
- **The last half line is kept**: what a child printed without a line's end
  before it stopped is written as a line when it ends (`follow`), since a
  crash's last words are often cut short. The launcher reads its pipes to
  their end first, so those words come before `--- stopped (code)`; when
  something the child started still holds a pipe open, it stops waiting after
  0.3 s. A character cut short there is U+FFFD.
- **Read as UTF-8 across chunks**: a child's output is decoded with one
  decoder per stream that keeps a character's first bytes when a pipe read
  ends inside it, so a character split between two reads arrives whole
  rather than as U+FFFD. The launcher's own lines are strings already and go
  straight through. The engine writes UTF-8 whatever the system's code page
  (`-Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8`,
  [`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md), "Running it"), so its
  Japanese or other non-ASCII lines arrive readable too.

The app writes to its log, not to the launcher's window: a Windows console in
QuickEdit selection freezes whatever writes to it ([`RELEASE.md`](RELEASE.md),
"The launcher"). If the app stops by itself, the window shows the end of its
log (`Log.last`, the same lines whole, however the pipe cut them), or, started from the tray, the tray's menu offers to open it.

Started from the tray ([`TRAY.md`](TRAY.md), "Logs"), two more:
`launcher.log`, the launcher's own lines, which a hidden window can't show,
and `tray.log`, the tray's, in the default data folder.

A workstation that runs the bundle under systemd has the journal too
(`journalctl --user -u tsundoku`, [`SERVING.md`](SERVING.md)).

## What the app writes

The app's own lines go through `console`, so the launcher's rule stamps them
by stream: `console.log` is INFO, `console.error` is ERROR.

- **Skip marks**: `tsundoku: skip-marks: …`, INFO for a season job and
  each episode outcome (its file or stream, opening and ending found or not,
  a negative kept), and `WARN` (on stderr, so the log calls it ERROR) for a
  step that failed, naming the episode and the server. One line answers "why
  no skip on this episode".
- **Extensions**: `tsundoku: extensions: WARN <package> refused: …` for
  every refused install, update (one line each in UPDATE ALL) and repository
  add, with the URL and what it answered, or for an APK not signed by its
  repository's key, the keys it was signed with beside the expected one. Once
  the band on EXTENSIONS is dismissed, this is what a friend's REPORT
  shows instead ([`BROWSE.md`](BROWSE.md), "Extensions and repositories").
- **AniList quiet**:
  `tsundoku: AniList: rate limited, asked to wait <n> s; no call asks it again until <time>`,
  INFO, once each time a 429 asks for longer than a minute. Every AniList
  call (tracking, the links pass, the relations fill, public scores) answers
  unreachable until that time, an hour at most ([`LINKS.md`](LINKS.md)); the calls refused meanwhile write nothing.
  It names no title, query or token.
- **Fingerprinting without chromaprint**: on a build whose ffmpeg has
  no chromaprint muxer and no `fpcalc` to fall back to, said once per run,
  naming the chromaprint package and `FPCALC`, so a friend's install can tell
  why no fingerprint arrives. A release bundle's own ffmpeg has the muxer, so
  it never writes this.

## SAVE A REPORT

SETTINGS › 05 — LIBRARY › REPORT › SAVE downloads `tsundoku-report-<date>.txt`
(`/api/report`, `src/lib/server/report.ts`; in the web edition the click is
fetched through the tab's server, doc/WEB-EDITION.md "Saving a file"): the version, the system, how it
serves and signs in, Wi-Fi, updates, whether the engine answers and whether
FlareSolverr is installed, then the last 300 lines of each log. The friend
sends it however they like.

**Hidden means hidden, most of all in a file that leaves the house.** The logs
aren't trusted to be clean: the whole report goes through `scrub`
(`src/lib/server/report-scrub.ts`) on the way out.

- Every secret this install knows, asked of `knownSecrets()`
  (`src/lib/server/secrets.ts`): the environment's (`SECRET_ENV`, the secret
  rows of [`SECRETS.md`](SECRETS.md)), the TMDB key saved in SETTINGS, the
  trackers' OAuth tokens, a friend's login secret and the session cookie made
  from it, and the loopback proxy's header. Then session and pairing cookies,
  pairing links and bearer tokens whatever their values: `[secret]`,
  `/pair/[code]`.
- Every name a hidden series goes by (the app's own `HIDDEN_SQL`;
  `hiddenNames` in `report.ts`) and every hidden root's folder: `[hidden]`,
  case-blind, longest first. A name is more than the title: its other names
  and old names, what its source called it, its folder, its keys (its own, its
  seasons', its books', the ones a MOVE left) and its seasons' folders, its
  chapters' titles and volumes, and the names of every Work whose parts are
  all hidden. An engine error can quote any of them.
- `scrub` takes a string out wherever it appears, so a short one would take
  every match in the log with it. A name under three characters is left
  (scrub's own floor), and so is a chapter title or volume name under six
  ("Ch. 1", "Vol. 2", "Extra" name no series alone).
- The data folder and the user's home: `<data>`, `<user>`, with either slash.

Signed in only; never cached. A phone over Wi-Fi saves its own copy, of the
computer's logs; inside the phone app the copy goes through the app to Android's
"save to" sheet ([`ANDROID.md`](ANDROID.md), "Saving a file").

## Tests

`tests/launcher-log.spec.ts` (stamping, half lines, the last one of a
child that crashed, a character split
between chunks, rotation counted in bytes),
`tests/report.spec.ts` (the scrubbing), `tests/secrets.spec.ts` (a report
built over a log that prints every secret the install knows carries none of
them, and `SECRET_ENV` names every `*_TOKEN`, `*_SECRET`, `*_KEY` and
`*_PASSWORD` variable the source reads), and `tests/friend-report.e2e.ts`: a
log carrying a hidden title, a pairing code, a cookie and the data folder's
path, saved from SETTINGS as a report that carries none of them.
