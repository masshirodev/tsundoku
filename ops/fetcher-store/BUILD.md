# Building the tsundoku fetcher from this source

This archive holds every file the fetcher's build reads; the rest of tsundoku is
not needed. The zips submitted were built exactly this way.

Requirements: Node.js 24.16.0 and Yarn 1.22.22, on Linux or macOS.

```sh
yarn install --frozen-lockfile --ignore-scripts
yarn run build:fetcher
```

The build writes two folders:

- `build-fetcher/store-firefox/`: the Firefox submission (`tsundoku-fetcher-firefox-0.1.0.zip`)
- `build-fetcher/store/`: the Chrome Web Store submission

`--ignore-scripts` is needed because the full project links a sibling
repository (`link:../kotoba`) that the fetcher never imports; without it yarn
stops on that dangling link.

What the build does (`fetcher/build.ts`): Vite bundles `fetcher/background.ts`,
`fetcher/content.ts` and the two pages (`fetcher/confirm.html`,
`fetcher/options.html`) into plain, unminified files, copies `fetcher/icons/`,
and writes each browser's manifest from `fetcher/manifest.json` through
`manifestFor()` in `src/lib/fetcher/protocol.ts`, which fills in the one origin
the extension answers, `https://tsundoku.lt`. The extension's logic is in
`src/lib/fetcher/`; `public_suffix_list.dat` there is the Public Suffix List,
vendored.
