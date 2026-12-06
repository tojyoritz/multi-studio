# Public-release review

**Scope.** The source baseline is the studio’s version 18. Review covered the voice, image and video modules, the HTML/JS entry points, tests, persistence and credential boundaries, build scaffold, third-party material and release contents. No changes were made to the hosted private application. This repository is the audited public edition, **not** a byte-for-byte or feature-complete mirror.

| Finding | Change in this edition |
| --- | --- |
| Hosted UI opened with account status, billing and provider setup; a new visitor could not try the core workflow without private services. | A loopback/static workbench opens directly into a usable image proof. Voice, image and motion each follow the same prepare → inspect → export flow. |
| Source included owner-specific account configuration, example voice identities, media samples, data seeds, platform-specific identity headers and deployment bindings. | Constructed a new allowlisted tree. None of those records, recordings, identities, deployment files or Git history are part of the release. Only unbundled first-party engines and bounded synthetic test fixtures remain. |
| Hosted template shipped UI/build tooling not needed by the local media utilities. Image/video settings could drift between the UI and backend. | No front-end framework, package installation, remote font, SDK bundle or JS dependency in the public runtime. The browser and optional engine share the image normalizer and video schema/validators. |
| Credential shape checks diverged between image connection and storage. | Both now use the same validation function. The static app never imports credential modules or presents a key field. |
| Remote inputs, duration, frame/count, quote caps and ambiguous request outcomes all cross boundaries. | Retained bounded validation, explicit accepted formats, deterministic fixtures, and no automatic resubmission of an unknown provider outcome in the retained engine. Private hosted identity checks are not transplantable and no public routes are added for those adapters. |
| Apps could retain stale output, animate when not in use, or hide codec limitations. | Field changes invalidate exports; only an explicit click starts animation/recording; playback stops when a tab is hidden. Unsupported video-recording browsers can still play the preview and save the plan. Output descriptions explicitly say what was created locally. |

## Data and dependency boundaries

The local HTTP server exposes only recognized file types under `web/`, binds on loopback, uses read-only methods and has no generation endpoints. Browser output stays in memory until the person chooses an export. JSON contains the input intentionally selected for export, not source filenames, audio bytes, abilities to authenticate, provider credentials or storage records. Fixtures are synthetic values, not real API keys, user accounts or voices. No third-party media, font files, model weights or binaries are bundled. Dependencies for the built-in desktop HTTP server and test suite are Node built-ins. The server-side adapter source is inert unless a developer explicitly imports and supplies its required services.

## What verification does and does not establish

`npm test` covers the released adapters, offline WAV conversion/inspection, field limits, image and video plan validation, no-provider default, preset consistency, and the public HTTP entry point. Browser checks use procedural graphics and synthetic audio. No test contacts a paid provider or validates current provider prices, public model access, remote job quality or the safety of a future live deployment.

This is not a security certification or a live AI generation benchmark. Do not expose the optional adapter modules as remote endpoints merely by adding a route.

### Verified in this review

- Original version 18: **148/148** baseline tests passed, using local/mock transports.
- Sanitized release: **94/94** tests passed, including seven workbench-specific regressions. No live provider call was part of this verification.
- Actual browser actions exported a **1280 × 720 PNG**, a **4.965-second VP9 WebM** at the same dimensions and a **2-second, 48 kHz mono PCM WAV**. The WAV used the explicitly labeled calibration tone.
- The first UI pass found that the grid allowed a 410-pixel canvas to overflow a 225-pixel monitor. After repairing its min-content track, both the landscape and portrait proof fit the viewport, including the lower frame labels. The display is redrawn at most 30 times per second. On the browser tested, recording used WebM; other browsers may use MP4 or only offer playback.
