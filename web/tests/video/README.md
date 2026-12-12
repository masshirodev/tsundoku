# A made-up episode

A minute of ffmpeg's own test pattern and a plain tone, for
`web/tests/anime.e2e.ts` and `csp.e2e.ts`. Nothing here is anyone's work.
VP9 and Opus, since Playwright's Chromium plays neither H.264 nor AAC.

| File                     | What it is                                                              |
| ------------------------ | ----------------------------------------------------------------------- |
| `episode.mp4`            | 320x180, its index at the start, as a hoster's plain file               |
| `hls-360.*`, `hls-180.*` | Ten fragmented MP4 segments of 6 s in one file, and the playlist of it  |
| `make.sh`                | The commands that made them (ffmpeg 9.0.1), since CI may have no ffmpeg |
| `world.ts`               | The host, the source and the engine that serve them, stood in for       |

They are small because the pattern compresses well. `world.ts` makes them the
size of a real episode as it serves them: random bytes the player skips,
between the MP4's chunks and at the end of each 360p segment.
