# Multi-Studio

A local-first production desk for **dialogue, image briefs and motion studies**, with a portable subset of the original studio’s generation engines. The public workbench needs no account, API key, package installation or external assets.

## Run

Use Node.js 22.13 or newer:

```sh
npm start
```

Open **http://127.0.0.1:4173**. The server binds only to loopback. To change its port, set `PORT`. A static host can serve just the files in `web/`; do not put the repository root on a web server.

```sh
npm test
```

## Try it

| Workspace | A quick experiment | Actual outputs |
|---|---|---|
| **Voice** | Write a line in English, Japanese or Chinese and add a performance note. Choose an audio file (up to 20 MB), set trim points, then **Prepare audio**. | A compiled script in JSON and an actual 48 kHz, 16-bit mono WAV. Without an input file, the WAV contains a synthetic two-second calibration tone, not speech. Browser codec support varies. |
| **Image** | Write a brief, select a canvas and palette, then **Build proof**. | A real PNG and validated JSON plan. The local orbit artwork is deterministic: the brief sets a seed, not an AI interpretation of the prompt. The plan distinguishes intended generation size from preview pixels. |
| **Motion** | Choose framing and duration, then **Build motion proof** and **Play preview**. | A local loop, validated shot plan and, where `captureStream` / `MediaRecorder` are supported, a recorded WebM or MP4. Keep the tab visible while recording. No sound is synthesized for the clip. |

Editing a field invalidates the last proof and disables its exports until rebuilt. An optional audio file is decoded in the browser; it is never uploaded or copied into the JSON plan. Closing the page clears the working session. The public app does not use cookies, analytics, cloud storage, model calls or external fonts.

### How this relates to the original Multi-Studio

This release is a **sanitized public edition**, not a copy of any account or hosted service. It shares dialogue compilation, PCM/WAV handling, image-task normalization and video-input validation with the original voice/image/video studio. The original application bundled authenticated provider jobs, quote validation, resumable image uploads, private result storage and voice preparation. The reusable implementations retained in `lib/` are separately tested with mock transports or in-memory stores.

The public browser deliberately has **no route to call providers**. It does not synthesize AI speech, generate AI images/video, clone voices, query balances, or replay an account’s work. The historical engine presets and cost assumptions are not a promise of current model availability, pricing or account eligibility. Provider integration would require a separate server implementation, authenticated storage, explicit spend approval and confirmation of the provider’s current terms. Do not paste API keys into the workbench.

### Layout

- `web/`: accessible, responsive, dependency-free workbench and reusable browser-safe core.
- `lib/images/`: server-side provider adapter, image requests, asset validation, job handling and cost guardrails.
- `lib/media/`: server-side video quote, submission and status logic; client and adapter share one model preset definition.
- `lib/voice/`: canonical audio inspection, source validation, voice preparation and storage interfaces.
- `tests/`: built-in Node tests. Provider tests use controlled fixtures; they do not demonstrate a paid provider call.
- `REVIEW.md`: engineering review, boundaries and verification notes.

## 日本語

マルチスタジオの公開用ローカル版です。セリフと演技メモの整理、手元の音声のトリミング・WAV変換、画像ブリーフのPNGプルーフ、動画のループプレビューと書き出しを試せます。デモの図柄はローカルで計算したもので、生成AIの出力ではありません。公開画面では課金・外部送信・アカウント接続は行いません。

## 简体中文

这是 Multi-Studio 的本地公开版本。你可以整理台词和表演提示、裁剪并转换本地音频、导出图像构图预览，以及播放或录制循环动态预览。演示图形由本地程序绘制，不是生成式 AI 的输出。公开界面不连接供应商、不上传素材，也不产生费用。
