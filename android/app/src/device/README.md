# The emulator's made-up source

What `doc/ANDROID.md`'s Device checks run on an emulator, with no real site: an
extension of four sources, the site they read, and the repository that offers
it. Nothing here is compiled into either app.

- `MadeUp.java`, `AndroidManifest.xml`: the extension. **Made Up** reads a
  plain site. **Made Up Check** reads the same one behind a browser check.
  **Made Up WebView** reads it with an `android.webkit.WebView` of its own, as
  the extensions do that let a site's script run. **Made Up Jar** looks for the
  app's cookies, with a WebView of its own, with `CookieManager` and by opening
  the cookie files, and lists what it found as titles, names only.
- `make.sh <folder>`: builds and signs it, with a key made there on the first
  run, and writes the repository beside it. Neither the key nor the APK is ever
  committed. It needs the phone app compiled first (`./gradlew
assembleMobileDebug`), whose classes are the source API it is built against.
- `site.mjs <folder> [port]`: serves both, on this machine's loopback address, and
  says each request it was asked.

The emulator reaches it at its own `127.0.0.1:8791`, through
`adb -s emulator-<port> reverse tcp:8791 tcp:<the port it printed>`: the app
takes a repository over plain http from the loopback address alone.
