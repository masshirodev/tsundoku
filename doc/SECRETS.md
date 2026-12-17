# Secrets

tsundoku's configuration is environment variables. `.env.example` lists them.
The app reads them from `.env`: a checkout's own `.env` in development, and the
data folder's, `$TSUNDOKU_HOME/.env`, when it runs a released bundle, whose
launcher reads that file ([`SERVING.md`](SERVING.md)). Variables already set in
the shell win over the file.

The author's deployment keeps the master copy in an
[Infisical](https://infisical.com) instance and writes the data folder's `.env`
from it with `yarn run secrets:pull` ("Pulling from Infisical", below). Nothing
else needs Infisical: any way of writing `.env` works.

## What's in it

### Typed in SETTINGS

**Some secrets are not in `.env`: the ones typed in SETTINGS › CATALOGUES.**
A TMDB key (`src/lib/server/tmdb-key.ts`), a Ranobe token, and a Kumiko
token with its deck (`src/lib/server/service-tokens.ts`). Each is the install's own, kept in the
database's `settings` table beside the trackers' OAuth tokens, and shown
only by its last four characters. That database is where the reader is, so a
token typed in the web edition stays in that browser and one typed on THIS
PHONE stays in the app: nothing is sent anywhere but to its own service.
`.env` is the reader's own and only ever appended to, so a screen never
writes it. **The environment always wins**: `TMDB_API_RC_TOKEN` or
`TMDB_API_KEY` over the typed key, `RANOBE_TOKEN` over the typed token, `KUMIKO_TOKEN` (with its own `KUMIKO_DECK`) over the typed pair, and
the row then says it is set there and offers nothing to change. Each typed
one is in `knownSecrets()` (SAVE A REPORT takes it out) and stays out of a
library file (`SETTINGS_OUT`, [`LIBRARY-FILE.md`](LIBRARY-FILE.md)).
`tests/service-tokens-db.spec.ts` and `tests/secrets.spec.ts` hold it.

### The list

**A new secret goes on the list.** `src/lib/server/secrets.ts` is the one
list of what the app keeps secret, and SAVE A REPORT takes every value on it
out ([`LOGS.md`](LOGS.md)): a new secret variable joins `SECRET_ENV`, and a
new secret the app stores joins `knownSecrets()`. `tests/secrets.spec.ts`
fails on a `*_TOKEN`, `*_SECRET`, `*_KEY` or `*_PASSWORD` variable read
anywhere in `src/` and missing from `SECRET_ENV`; a stored one has no such
check, so it is on whoever adds it.

**The keys, the non-secret ones too:**

| Key                                                    | What for                                                                                                                               |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `TSUNDOKU_TOKEN`                                       | Signing in to the app ([`INSTALL.md`](INSTALL.md))                                                                                     |
| `DATABASE_PATH`, `LIBRARY_ROOT`                        | Which library `serve` opens ([`SERVING.md`](SERVING.md))                                                                               |
| `TSUNDOKU_HOME`, `BACKUP_DIR`                          | The data folders; not secrets ([`DISTRIBUTION.md`](DISTRIBUTION.md))                                                                   |
| `KUMIKO_TOKEN`, `KUMIKO_DECK`                          | Mined words to Kumiko ([`JAPANESE.md`](JAPANESE.md)); or typed in SETTINGS (above)                                                     |
| `ANILIST_CLIENT_*`, `MAL_CLIENT_*`                     | Tracking sign-ins ([`TRACKING.md`](TRACKING.md))                                                                                       |
| `TMDB_API_RC_TOKEN`, `TMDB_API_KEY`                    | The TMDB catalogue for films and shows; either one                                                                                     |
| `RANOBE_TOKEN`                                         | Novels to Ranobe ([`RANOBE.md`](RANOBE.md)); or typed in SETTINGS (above)                                                              |
| `RANOBE_SUGGEST_TOKEN`                                 | Suggestions to Ranobe, as its app account (RANOBE.md)                                                                                  |
| `ENGINE_URL`                                           | The extension engine ([`EXTENSION-ENGINE.md`](EXTENSION-ENGINE.md)); not a secret, `http://127.0.0.1:4590`                             |
| `ENGINE_TOKEN`                                         | The engine's bearer token: the compose file requires it, tsundoku sends it                                                             |
| `NOVEL_SOLVER_URL`                                     | Where the app reaches the solver for a novel plugin's site check ([`NOVELS.md`](NOVELS.md)); `http://127.0.0.1:8193/v1` in development |
| `TSUNDOKU_GOOGLE_CLIENT_ID`                            | The web edition's Google sign-in; public, not a secret ([`WEB-CLOUD.md`](WEB-CLOUD.md), "Configuration")                               |
| `TSUNDOKU_GOOGLE_PICKER_API_KEY`                       | The web edition's Google picker; public, not a secret, despite its name                                                                |
| `TSUNDOKU_GOOGLE_PROJECT_NUMBER`                       | The picker's app ID; public                                                                                                            |
| `TSUNDOKU_DROPBOX_APP_KEY`                             | The web edition's Dropbox sign-in; public, not a secret, despite its name                                                              |
| `TSUNDOKU_ONEDRIVE_CLIENT_ID`                          | The web edition's Microsoft sign-in; public                                                                                            |
| `TSUNDOKU_ANILIST_CLIENT_ID`, `TSUNDOKU_MAL_CLIENT_ID` | The web edition's AniList and MyAnimeList sign-ins; public, the web build only ([`TRACKING.md`](TRACKING.md), "In the web edition")    |

**The five cloud values are read at build time, by the web build only**
(`vite.config.ts`), and set into the page, where anyone can read them: a
browser-only OAuth app has no secret, and none of the three services is given
a client secret. So they are not in `SECRET_ENV`, and SAVE A REPORT doesn't
take them out. `tests/secrets.spec.ts` doesn't flag the two named `*_KEY`,
because nothing in `src/` reads them from the environment. The deployed
build takes them from GitHub repository variables, not secrets
([`WEB-CLOUD.md`](WEB-CLOUD.md), "Configuration"). **The two tracker ids
are the same kind of value**, read the same way into `__TRACKER_APPS__`, and
are not the self-hosted app's `ANILIST_CLIENT_ID` and `MAL_CLIENT_ID`, which
come with a secret ([`TRACKING.md`](TRACKING.md), "In the web edition").

The serving settings (`HOST`, `PORT`, `TSUNDOKU_SERVE`, `TSUNDOKU_HTTPS_PORT`,
`TSUNDOKU_BIND_ANY`) and the data folders' overrides are in `.env.example`
with their defaults.

`DATABASE_PATH` must be **absolute** for a released bundle. The bundle runs
from its own folder, so a relative path would open a new, empty library there.

## Pulling from Infisical

`yarn run secrets:pull` (`scripts/secrets-pull.sh`) writes `$TSUNDOKU_HOME/.env`
from one Infisical project and environment. It never touches a checkout's own
`.env`. The app never reads Infisical itself: it reads `.env`, so it starts at
boot and restarts on its own even when the Infisical server cannot be reached.
The pull is run by hand when something changes, never at boot.

### Once

1. In Infisical, create a project for tsundoku and pick its environment (for
   example **Production**, slug `prod`).
2. Import an existing `.env`: _Secrets → Add → upload a .env file_.
3. Under _Access Control → Machine Identities_, create an identity with
   **Universal Auth**. Add it to the project as a **Viewer**: it only ever
   reads. Create a client secret for it.
4. Write the identity into the checkout the pull runs from:

   ```sh
   install -m 600 /dev/null .infisical-identity
   $EDITOR .infisical-identity
   ```

   ```
   INFISICAL_CLIENT_ID=…
   INFISICAL_CLIENT_SECRET=…
   INFISICAL_PROJECT_ID=…        # the project's settings page
   INFISICAL_ENVIRONMENT=prod
   INFISICAL_API_URL=https://infisical.example.com
   ```

   It is untracked (`.gitignore`), and so is `.env.bak`.

5. `yarn run secrets:pull --dry-run`, then `yarn run secrets:pull`. The first
   time, it should list no changes but what you added.

### A change

Change the value in Infisical, then:

```sh
yarn run secrets:pull --dry-run    # what would change, by name; writes nothing
yarn run secrets:pull && systemctl --user restart tsundoku
```

The pull prints what changed by name (`+` added, `-` dropped, `~` changed)
and never a value. It keeps the previous `.env` as `.env.bak`. It refuses an
empty list (a new project, or the wrong environment) and a relative
`DATABASE_PATH`, and leaves `.env` as it was.

A pull writes Infisical's list and nothing else, so a key that exists only in
`.env` is dropped. The script names each one it drops.

### How it works

- a universal-auth login with the identity;
- `GET /api/v3/secrets/raw` for the project and environment;
- a `chmod 600` temporary file, moved over `.env`.

It needs only `curl` and `jq`, not Infisical's CLI.

Each value is written JSON-quoted (`KEY="value"`), which Node's `loadEnvFile`
reads. A value with a `"` or a `\` in it would need care.
