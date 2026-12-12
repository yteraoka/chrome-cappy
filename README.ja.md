# chrome-cappy

[English](./README.md) | 日本語

chrome-cappy は、Chrome のタブの音声（相手）とマイク（自分）を別々のトラックに録音し、タブのスクリーンショットを撮る Chrome 拡張機能です。録音は [cappy](https://github.com/yteraoka/cappy)（macOS）/ [wincappy](https://github.com/yteraoka/wincappy)（Windows）と同じセッション形式で保存するので、文字起こしと要約は `cappy transcribe` / `cappy summarize` でそのまま行えます。

Google Meet など、ブラウザで参加する会議を録音するためのものです。cappy の `--app chrome` は Chrome のすべてのタブの音を録音しますが、chrome-cappy は録音を始めたタブの音だけを録音します。

- 相手: `chrome.tabCapture` で取り込んだタブの音声（録音中もそのまま聞こえます）
- 自分: マイク（デバイスの選択、エコーキャンセル、ミュート）
- 2 つのトラックは 1 つの AudioContext で処理するので、ずれずに同じ長さになります
- スクリーンショット: 録音中のタブの映像から撮るので、タブが裏にあっても撮れます
- マーカー（ラベル付き）、マイクのミュート区間、マイクの切断（`gaps`）を `session.json` に記録します
- Chrome が落ちても、録音した音声は失われません（ポップアップの「復旧して保存」で保存します）

録音は参加者への告知と同意を得たうえで行ってください。

## 動作環境

- Chrome 116 以降（デスクトップ版。Edge など Chromium 系のブラウザでも動くはずです）
- 文字起こしと要約には cappy（macOS）または wincappy の `cappy.exe`（Windows）と、その設定（`config.toml`）

## インストール

Chrome ウェブストアには公開していないので、パッケージ化されていない拡張機能として読み込みます。

1. このリポジトリを clone します（または `npm run package` で作った zip を展開します）
2. `chrome://extensions` を開き、右上の「デベロッパー モード」をオンにします
3. 「パッケージ化されていない拡張機能を読み込む」で、`manifest.json` のあるフォルダを選びます
4. ツールバーのパズルのアイコンから chrome-cappy をピン留めしておくと便利です

インストールすると設定ページが開きます。

## 設定

設定ページ（ポップアップの ⚙、または `chrome://extensions` の「拡張機能のオプション」）で次を行います。

1. **保存先フォルダ**: cappy / wincappy の `output_dir` を選びます。拡張機能はこのフォルダの中にしか書き込みません。
   - macOS: `~/Recordings/cappy`
   - Windows: `%USERPROFILE%\Recordings\wincappy`

   フォルダがなければ選択画面で作成してください。Chrome が編集の許可を求めたら許可します（「アクセスを常に許可」が表示されたら選ぶと次から聞かれません）。Chrome を再起動した後などに許可が切れたときは、ポップアップの「許可する」で許可し直せます。
2. **コマンドで使うフォルダのパス**: 拡張機能からはフォルダの実際の場所が分からないため、保存後に表示する `cappy transcribe` コマンド用にシェルから見たパスを入力します。空欄なら macOS / Linux は `$HOME/Recordings/cappy`、Windows は `$env:USERPROFILE\Recordings\wincappy`（PowerShell）です。
3. **マイク**: 「マイクを許可」を一度押してください（録音はバックグラウンドのページで動くため、そこでは許可を求められません）。入力デバイス、ミュートで開始、エコーキャンセル・ノイズ抑制・自動音量調整を選べます。エコーキャンセルはスピーカーから出た会議の音をマイクが拾った分を取り除くので、既定でオンです。
4. **スクリーンショット**: 「タブの映像も取り込む」をオフにすると、表示中のタブを撮ります（録音中のタブを前面に出しておく必要があります）。

## 使い方

1. 会議のタブを開き、ツールバーの chrome-cappy をクリックします
2. 必要なら名前（`weekly-sync` など。フォルダ名に使います）を入れて「● 録音開始」
3. 録音中はポップアップで経過時間とレベル、マイクのミュート、スクリーンショット、マーカー（ラベル付き）が使えます。ツールバーのアイコンに `REC`（ミュート中は `MUTE`）と表示されます
4. 「■ 停止して保存」で保存します。タブを閉じたときも自動で停止して保存します
5. 保存すると通知とポップアップに文字起こしのコマンドが表示されます（ポップアップの ⧉ でコピー）

```sh
cappy transcribe "$HOME/Recordings/cappy/2026-11-11T1000_weekly-sync" --summarize
```

1 分経ってもタブから音が出ていないと、録音するタブが違うかもしれないと通知します。

### キーボードショートカット

| キー | 動作 |
| --- | --- |
| Alt+Shift+R | 現在のタブの録音を開始 / 停止 |
| Alt+Shift+M | マイクのミュート / 解除 |
| Alt+Shift+S | 録音中のタブのスクリーンショット |
| Alt+Shift+K | マーカーを追加 |

`chrome://extensions/shortcuts` で変更できます（ほかの拡張機能と重なると割り当てられないことがあります）。会議アプリでミュートしてもマイクは開いたままなので、録音側も一緒にミュートしてください。

## 出力

cappy / wincappy と同じレイアウトです。

```text
~/Recordings/cappy/2026-11-11T1000_weekly-sync/
├── session.json        # メタデータと処理の状態（tracks, gaps, markers, mic_mutes, screenshots ...）
├── remote.wav          # 相手（タブの音声）: 48 kHz（AudioContext のレート）ステレオ 16 bit PCM
├── mic.wav             # 自分（マイク）: 同じレートのモノラル 16 bit PCM
├── screenshots/        # 001_00-12-34.png ...（連番と録音開始からの時刻）
└── chrome-cappy.log    # イベント・時刻・エラーのみ（会議の内容は含みません）
```

`cappy transcribe` を実行すると、cappy / wincappy が送信用ファイル（macOS は `remote.flac`、Windows は `remote-16k.wav`）を作ってから、`transcript.{md,json,srt}` と `summary.md` を作ります。`cappy speakers`、`cappy summarize --force` なども、cappy で録音したセッションと同じように使えます。

- `session.json` は `recording.state = "finalized"`（録音は確定済みで送信用ファイルは未作成）で保存します。`targets` は `kind = "app"`、`bundle_id` は macOS が `com.google.Chrome`、Windows が `chrome.exe` です
- 2 つのトラックは同じ時刻に始まり同じ長さなので、文字起こしの `start_ms` はどちらも録音開始からの時間です
- WAV の大きさは 1 時間あたり `remote.wav` が約 690 MB、`mic.wav` が約 350 MB です。文字起こしに送るのは 16 kHz モノラルに変換したファイルです

### しくみと復旧

録音中の音声はまず拡張機能専用の領域（Origin Private File System）に書き込み、ヘッダーを 5 秒ごとに更新します。停止すると保存先フォルダにコピーして、専用の領域からは削除します（保存先には録音中も `session.json` とスクリーンショットが書かれます）。そのため録音中は、保存先とは別に録音と同じ大きさの空き容量が要ります。

Chrome や拡張機能が録音中に止まった場合や、保存先に書き込めなかった場合は、ツールバーのアイコンに `!` が付きます。ポップアップの「復旧して保存」で、書き込めていたところまでを保存し（`stop_reason = "recovered"`）、そのまま `cappy transcribe` できます。復旧するか破棄するまで次の録音は始められません。

## 制限

- 録音できるのは http(s) と file のページです（`chrome://` やウェブストアのページは録音できません）
- 1 度に録音できるのは 1 つのタブだけです
- タブの録音中は Chrome がタブに録音中の表示を出します
- ポップアップ以外から録音を始めるときは、録音するタブを表示した状態でショートカット（Alt+Shift+R）を使ってください（Chrome は拡張機能を操作したタブしか録音させません）
- 自動で文字起こしはしません。保存後に `cappy transcribe` を実行してください

## 開発

ビルドは不要です。依存パッケージもありません。Node.js のバージョンは [mise](https://mise.jdx.dev/) で管理しています（`mise.toml`）。最初に `mise install` を実行してください。

```sh
npm test               # src/lib のテスト（node:test）
npm run icons          # icons/*.png を作り直す
npm run package        # dist/chrome-cappy-<version>.zip（zip コマンドが必要）
```

| ファイル | 役割 |
| --- | --- |
| `src/background.js` | サービスワーカー: 録音の開始、ショートカット、バッジ、通知、オフスクリーンドキュメントの管理 |
| `src/engine/offscreen.js` | 録音エンジン: タブとマイクの取り込み、スクリーンショット、`session.json`、保存と復旧 |
| `src/engine/recorder-worklet.js` | AudioWorklet: 2 つの入力を同じブロックごとに 16 bit PCM にする |
| `src/engine/writer-worker.js` | Worker: OPFS に WAV を書く（同期アクセスハンドル）、修復、削除 |
| `src/lib/session.js` | cappy 形式の `session.json`、フォルダ名、スクリーンショットのファイル名 |
| `src/ui/` | ポップアップと設定ページ |

### リリース

[tagpr](https://github.com/Songmu/tagpr) が `main` の変更をまとめたリリース PR を開いておきます（`manifest.json` と `package.json` のバージョン、`CHANGELOG.md` を更新します）。これをマージすると `v<version>` のタグが push され、release ワークフローが GitHub Releases に `chrome-cappy-<version>.zip` を添付して公開します。既存のタグでリリースし直すときは、release ワークフローをそのタグを指定して手動で実行してください。

ワークフローで使う action は `.github/workflows/actions.lock` でコミットに固定していて、CI でその内容を検査しています。`uses:` を変えたら `gh actions-lock` を実行し（`gh extension install github/gh-actions-lock` で入ります）、lockfile も一緒にコミットしてください。

## ライセンス

MIT
