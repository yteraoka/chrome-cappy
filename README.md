# chrome-cappy

English | [日本語](./README.ja.md)

chrome-cappy is a Chrome extension that records a tab's audio (the remote side) and your microphone (you) as separate tracks, and takes screenshots of the tab. Recordings are saved in the session format of [cappy](https://github.com/yteraoka/cappy) (macOS) / [wincappy](https://github.com/yteraoka/wincappy) (Windows), so `cappy transcribe` / `cappy summarize` transcribe and summarize them as they are.

It is meant for meetings you join in the browser, such as Google Meet. cappy's `--app chrome` records every tab of Chrome; chrome-cappy records only the tab you started recording.

- Remote: the tab's audio, captured with `chrome.tabCapture` (you keep hearing it while recording)
- You: the microphone (device choice, echo cancellation, mute)
- Both tracks are processed by one AudioContext, so they stay aligned and have the same length
- Screenshots: taken from the recorded tab's video, so they work while the tab is in the background
- Markers (with labels), muted periods of the microphone and microphone disconnections (`gaps`) are recorded in `session.json`
- If Chrome stops while recording, the audio is kept ("Recover and save" in the popup)

Tell the participants and get their consent before recording.

## Requirements

- Chrome 116 or later on the desktop (other Chromium browsers such as Edge should work too)
- For transcription and summaries: cappy (macOS) or `cappy.exe` of wincappy (Windows), with its `config.toml`

## Install

The extension is not on the Chrome Web Store; load it unpacked.

1. Clone this repository (or extract a zip made with `npm run package`)
2. Open `chrome://extensions` and turn on "Developer mode" (top right)
3. Click "Load unpacked" and choose the folder with `manifest.json`
4. Pin chrome-cappy from the puzzle icon in the toolbar

The settings page opens after installing.

## Settings

On the settings page (⚙ in the popup, or "Extension options" in `chrome://extensions`):

1. **Output folder**: choose the `output_dir` of cappy / wincappy. The extension writes only inside this folder.
   - macOS: `~/Recordings/cappy`
   - Windows: `%USERPROFILE%\Recordings\wincappy`

   Create the folder in the picker if it does not exist. Allow Chrome to edit files in it (choose "Allow on every visit" when offered, so you are not asked again). If the permission expires, for example after restarting Chrome, "Allow" in the popup grants it again.
2. **Path of the folder for the command line**: the browser does not tell the extension where the folder is, so enter its path as your shell sees it, for the `cappy transcribe` command shown after saving. Empty means `$HOME/Recordings/cappy` on macOS / Linux and `$env:USERPROFILE\Recordings\wincappy` (PowerShell) on Windows.
3. **Microphone**: click "Allow the microphone" once (the recorder runs in a background page, which cannot ask for it). Choose the input device, starting muted, and echo cancellation / noise suppression / automatic gain control. Echo cancellation removes the meeting audio that the microphone picks up from the speakers, and is on by default.
4. **Screenshots**: with "Capture the tab's video" off, screenshots capture the visible tab (the recorded tab must be in front).

## Usage

1. Open the meeting tab and click chrome-cappy in the toolbar
2. Optionally enter a name (`weekly-sync`, used in the folder name) and click "● Start recording"
3. While recording, the popup shows the elapsed time and levels, and has mute, screenshot and marker (with a label). The toolbar icon shows `REC` (`MUTE` while muted)
4. "■ Stop and save" saves the session. Closing the tab also stops and saves it
5. The notification and the popup show the command to transcribe it (⧉ in the popup copies it)

```sh
cappy transcribe "$HOME/Recordings/cappy/2026-11-11T1000_weekly-sync" --summarize
```

If the tab has made no sound after a minute, a notification says that the tab may be the wrong one.

### Keyboard shortcuts

| Keys | Action |
| --- | --- |
| Alt+Shift+R | Start / stop recording the current tab |
| Alt+Shift+M | Mute / unmute the microphone |
| Alt+Shift+S | Screenshot of the recorded tab |
| Alt+Shift+K | Add a marker |

Change them in `chrome://extensions/shortcuts` (a key used by another extension may not be assigned). Meeting apps keep the microphone open while you are muted in them, so mute the recording too.

## Output

The same layout as cappy / wincappy:

```text
~/Recordings/cappy/2026-11-11T1000_weekly-sync/
├── session.json        # metadata and processing state (tracks, gaps, markers, mic_mutes, screenshots ...)
├── remote.wav          # remote (the tab's audio): 48 kHz (the AudioContext rate) stereo 16-bit PCM
├── mic.wav             # you (microphone): mono 16-bit PCM at the same rate
├── screenshots/        # 001_00-12-34.png ... (sequence number and time from the start)
└── chrome-cappy.log    # events, times and errors only (no meeting content)
```

`cappy transcribe` makes the files to send (`remote.flac` on macOS, `remote-16k.wav` on Windows), then `transcript.{md,json,srt}` and `summary.md`. `cappy speakers`, `cappy summarize --force` and the other commands work as with sessions recorded by cappy.

- `session.json` is saved with `recording.state = "finalized"` (recordings complete, files to send not made yet). `targets` has `kind = "app"` with `bundle_id` `com.google.Chrome` on macOS and `chrome.exe` on Windows
- Both tracks start at the same instant and have the same length, so `start_ms` in the transcript is the time from the start for both
- An hour of `remote.wav` is about 690 MB and of `mic.wav` about 350 MB. What is sent for transcription is the 16 kHz mono conversion

### How it works, and recovery

While recording, the audio is written to the extension's own storage (the origin private file system), with the WAV headers updated every 5 seconds. When the recording stops, the files are copied to the output folder and removed from that storage (`session.json` and screenshots are written to the output folder during the recording). The disk therefore needs free space for the recording besides the output folder.

If Chrome or the extension stops while recording, or the output folder cannot be written, the toolbar icon shows `!`. "Recover and save" in the popup saves everything written so far (`stop_reason = "recovered"`), ready for `cappy transcribe`. A new recording cannot start until the old one is recovered or discarded.

## Limitations

- Only http(s) and file pages can be recorded (not `chrome://` pages or the Web Store)
- One tab at a time
- Chrome marks the tab as being captured while recording
- To start without the popup, use the shortcut (Alt+Shift+R) with the tab to record in front (Chrome lets an extension capture only a tab on which it was invoked)
- Nothing is transcribed automatically: run `cappy transcribe` after saving

## Development

No build step and no dependencies. The Node.js version is managed with [mise](https://mise.jdx.dev/) (`mise.toml`): run `mise install` first.

```sh
npm test               # tests of src/lib (node:test)
npm run icons          # regenerate icons/*.png
npm run package        # dist/chrome-cappy-<version>.zip (needs the zip command)
```

| File | Role |
| --- | --- |
| `src/background.js` | Service worker: starting a recording, shortcuts, badge, notifications, the offscreen document |
| `src/engine/offscreen.js` | Recording engine: capturing the tab and the microphone, screenshots, `session.json`, saving and recovery |
| `src/engine/recorder-worklet.js` | AudioWorklet: turns both inputs into 16-bit PCM block by block |
| `src/engine/writer-worker.js` | Worker: writes the WAV files to OPFS (synchronous access handles), repairs and removes them |
| `src/lib/session.js` | cappy's `session.json`, directory names, screenshot file names |
| `src/ui/` | Popup and settings page |

### Releases

[tagpr](https://github.com/Songmu/tagpr) keeps a release pull request open for the changes on `main`, which updates the version in `manifest.json` and `package.json` and `CHANGELOG.md`. Merging it pushes the tag `v<version>`, and the release workflow then attaches `chrome-cappy-<version>.zip` to the GitHub Release. To release an existing tag again, run the release workflow by hand with the tag.

The actions the workflows use are locked to commits in `.github/workflows/actions.lock`, which CI checks. After changing a `uses:` line, run `gh actions-lock` (install it with `gh extension install github/gh-actions-lock`) and commit the lockfile with the change.

## License

MIT
