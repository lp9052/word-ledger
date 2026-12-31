# Word Ledger

A personal vocabulary notebook. Look up an English word, get a plain meaning, the Chinese and an example, and review it on a widening schedule. Android first; iOS and Mac are meant to reuse the same `web/` folder.

## Layout

| Folder | What it is |
|---|---|
| `web/` | The whole app, with no framework and no build step |
| `web/core.js` | Lookup, review, reading, word list |
| `web/setup.js` | First-run setup and Settings |
| `web/store.js` | Words on the device, merging and copies. No interface code |
| `web/ai.js` | Claude, Gemini, and OpenAI-style services |
| `web/drive.js` | Google Drive sync and backup |
| `web/host.js` | The only file that knows which system it runs on |
| `web/dict/`, `web/shelf/` | ECDICT dictionary, word roots, public-domain book pages |
| `android/` | A thin Android shell: web view, encrypted keys, voice, Google sign-in |
| `test/` | The full flow in Chrome at Pixel size, with a stand-in phone, AI and Drive |

A new platform supplies one function, `AndroidHost.call(id, method, json)`, and answers through `__host.reply` and `__host.event`. The methods are listed in `MainActivity.java`.

## Build

Needs JDK 17 or later and the Android SDK (platform 36).

    cd android
    ./gradlew assembleRelease

The release build is signed with `signing/word-ledger.jks`, described by `signing/signing.properties`. Neither is in this repository. Keep them: Android only accepts an update signed with the same key, and Google sign-in is tied to it.

## Google Drive, once per signing key

1. In [Google Cloud Console](https://console.cloud.google.com/), make a project and enable the **Google Drive API**.
2. Under **Google Auth Platform**, fill in the app name and your email, choose **External**, add the scope `drive.file`, then press **Publish app**. That scope needs no review. An app left in testing makes you sign in again every week.
3. Under **Clients**, create a client of type **Android**:
   - Package name: `io.github.lp9052.wordledger`
   - SHA-1: `2A:96:35:7D:6D:88:8C:C2:13:4A:1D:17:10:04:24:F4:45:D4:3C:C3`

Nothing needs to be copied back into the app.

## Test

    npm install puppeteer-core
    COPY=path/to/saved-copy.json node test/run.mjs

The copy is a file made by **Settings, Save a full copy**. Personal copies are ignored by git.

## Work by others

The dictionary and word roots come from [ECDICT](https://github.com/skywind3000/ECDICT) (MIT). The book pages are in the public domain in the United States. The fonts are Newsreader and IBM Plex Sans (SIL Open Font License). Full notices are in `web/NOTICES.txt`.
