# Gloss · 拾词

This is a Chrome MV3 extension for reading English: select-to-look-up, sentence translation and breakdown, YouTube bilingual subtitles, a vocab book with spaced review, and lookups inside PDFs.

- **Tech:** plain ES modules. There's no build step and no npm.
- **Language:** the UI, the code comments and the user are all Chinese, so answer in Chinese.

## Layout

| Path | What it is |
|---|---|
| `background.js` | Service worker. Message handlers (`handlers` + `EXTENSION_ONLY`), the AI port (`chrome.runtime.onConnect` 'ai'), Ollama preload, highlight terms, PDF redirect. |
| `content/content.js` | Select-to-look-up cards (word, phrase, sentence), page highlighting, rules for whether a selection is English. |
| `content/youtube.js` | YouTube subtitles: caption fetch, AI or Parakeet segmentation, translation, cache keys `yt:<id>:...`. |
| `content/yt-main.js` | Code that runs in the page itself on YouTube. |
| `lib/ai.js` | `prompts.*` (word / phrase / sentence / analyze / yt*) and `streamChat` (OpenAI-compatible). |
| `lib/dict.js` | Offline ECDICT dictionary, in three tiers loaded lazily: `data/dict.json`, `dict-ext.json`, `dict-more.json`. Also `lemma.json`, `guessBase` and `baseCandidates`. |
| `lib/vocab.js`, `lib/srs.js` | Vocab book in `chrome.storage.local` (`vocab`) and the review schedule. |
| `lib/settings.js` | `DEFAULT_SETTINGS`. The default AI is `http://localhost:11434/v1` with `gemma4:26b`. |
| `review/`, `popup/`, `options/` | Vocab book and review page, toolbar popup (quick lookup ⌥⇧L), settings page. |
| `pdf/` | Bundled Mozilla PDF.js 6.5.438. Only `web/gloss-pdf.js`, `web/gloss-pdf.css` and the `viewer.html` edits are ours. |
| `services/` | Local service installers and servers: `stt_server.py` (Parakeet), `server.py` (Kokoro), `install_*.sh`. |
| `scripts/build_dict.py` | Rebuilds `data/*.json` from the ECDICT csv, which isn't in the repo. |

## Local services (all on this Mac, nothing in the cloud)

| Service | Address | Runs from | Login item |
|---|---|---|---|
| Ollama `gemma4:26b` | 127.0.0.1:11434 | the Ollama app | `local.ollama-env` sets `OLLAMA_ORIGINS=chrome-extension://*` and `OLLAMA_KEEP_ALIVE=1h` |
| Parakeet speech recognition | 127.0.0.1:8178 | `~/.gloss-parakeet` | `local.gloss-stt` |
| Kokoro read-aloud | 127.0.0.1:8880 | — | `local.kokoro-tts` |

- **Ollama:** the first model load takes about 10 s.
- **Parakeet:** if it's down, check `launchctl list | grep gloss`. Its log is `~/.gloss-parakeet/server.log`. Reload it with `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.gloss-stt.plist`.
- Don't modify the Ollama app, Clash or system settings.

## Testing

**Test server**
- Run `python3 test/server.py` with Bash `run_in_background`. Port 8766 serves the repo directly. Port 8765 is taken by another app.
- Don't use `preview_start`: the app's launcher can't read `~/Downloads`.
- Open pages with the browser tool's `navigate`. Stop the server with `pkill -f test/server.py`.

**Pages**
- `test/harness.html`: `content.js` plus mocked `chrome.*`.
- `test/page.html?p=review|popup|options`.
- `/watch?v=TEST` mocks YouTube with manual captions.
- `/watch?v=BAKERY&audio=fake` tests Parakeet.

**Options**
- In a page, `window.__realAI = true` uses the real Ollama. On the YouTube page use `?ai=real`.
- Mock storage lives in `localStorage.mockStore`.
- Fixtures are in `test/fixtures/`, which is gitignored because it holds captions and audio.

**Checks**
- Syntax: `osascript -l JavaScript scripts/check_syntax.js <files...>`.
- Selection in the harness: set a Range, then dispatch `mouseup` on the paragraph.
- The card is in the shadow root of `ell-popup-host`, under `.box`.
- After changing extension code, the user must reload Gloss at `chrome://extensions`.

## Git

- **Repo:** https://github.com/vinll/gloss. Commit directly to `main`; there are no PRs.
- **When:** commit, push, tag or release only when the user asks.
- **Identity:** repo-local `user.name vinll` with the GitHub noreply email. Never change global git config.
- **Push:** `git -c credential.helper= -c credential.helper='!gh auth git-credential' push origin main`.
