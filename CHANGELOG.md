# Changelog

## [2.2.0](https://github.com/EnTee6/PhishGuard/releases/tag/v2.2.0)

- Retrained the experimental fusion model with chronological model selection and a separate warning threshold calibration window.
- On the same 168,060 historical test URLs, candidate recall rose from 44.79% to 61.64% and false positives fell from 128 to 65. The candidate remains experimental because results vary across months and hostname groups. [Evaluation and limitations](MODEL_CARD.md#v220-experimental-candidate)
- Updated candidate browser parity fixtures and added checks for calibration boundaries, benchmark consistency and false positives on popular domains.
- Added a rounding margin at the warning threshold, offline ONNX Web benchmarks on normalized URLs and a later PhishTrap sample, and Edge InPrivate tests using a temporary WebDriver profile.

## [2.1.0](https://github.com/EnTee6/PhishGuard/releases/tag/v2.1.0)

- Added a local blocklist that can stop listed hostnames before the request, plus opt-in sign-in form checks for authorized sites.
- Recheck same-document navigation, refresh the active URL on manual scans, and allow manual URL checks on internal hosts.
- Count a Firefox navigation once when it restarts in a replacement process.
- Bound automatic decisions by a shared deadline, retry a degraded model after a cooldown, and show skipped checks, failures, timeouts, and warning latency in the dashboard. Session exceptions expire after 30 minutes.
- Added a reproducible comparison of the bundled default and candidate models at their shipped warning thresholds, with monthly and hostname-overlap results on the pinned test set.
- Pinned the hostname cohort and enforce the shared component configuration in the benchmark and candidate packages.
- Kept the candidate experimental. The default model detected 12,167 more phishing URLs with 30 fewer false positives on the same test set.

## [2.0.1](https://github.com/EnTee6/PhishGuard/releases/tag/v2.0.1)

- Fixed intermittent Firefox dashboard undercounts during process switches. A matching warning commit counts once even if the tab closes before page confirmation, and a delayed commit from the source document no longer discards the warning.
- Preserved warnings when Firefox restarts a same-URL navigation during a process switch and the replacement navigation commits.

## [2.0.0](https://github.com/EnTee6/PhishGuard/releases/tag/v2.0.0)

- Added an experimental Firefox build for regular windows with local inference in a dedicated worker.
- Trained a new fusion model and added separate evaluation packages for it. The default packages retain the v1.4 detector while the candidate is evaluated at the browser warning threshold.

## [1.4.0](https://github.com/EnTee6/PhishGuard/releases/tag/v1.4.0)

- Added a local JavaScript SDK and JSON CLI for scoring HTTP(S) URLs with the bundled detector.
- Added a reproducible monthly benchmark for the pinned PhreshPhish test set at the deployment threshold.

## [1.3.0](https://github.com/EnTee6/PhishGuard/releases/tag/v1.3.0)

- Added bilingual explanations of observable URL properties to suspicious and high-risk results.
- Added an on-device dashboard with check totals, warnings, suspicious badges, average inference time, and bundled model ID.
- Kept dashboard data in local browser storage with a reset control. The dashboard records totals without URLs and skips private-window checks.
- Counted warning pages only after navigation commits, kept pre-reset checks out of cleared totals, and ignored empty hostname labels in signal descriptions.
- Restored warnings in opt-in incognito windows. Private windows offer one-time exceptions and leave regular statistics and session exceptions untouched.

## [1.2.0](https://github.com/EnTee6/PhishGuard/releases/tag/v1.2.0)

- Added English and Vietnamese browser UI, localized extension metadata, and localized number formatting.
- Added bilingual installation and usage documentation, a privacy policy, contribution and security reporting guides, a model card, issue and pull request templates, and Chrome Web Store preparation materials.
- Added bilingual UI and package verification to the test suite.
- Clarified Limited Use disclosures, included the PhishGuard MIT license in the ZIP, and improved contrast for muted status labels.

## [1.1.3](https://github.com/EnTee6/PhishGuard/releases/tag/v1.1.3)

- Separated popup risk levels from the automatic warning threshold and handled score rounding at each boundary.
- Replaced history-based escape with a fresh blank tab. Added distinct one-time and session exceptions, plus session revocation.
- Added model recovery and ignored stale inference results when the model was replaced.
- Made the popular-domain check fail on a false positive and added navigation and concurrency regression coverage.

## [1.1.2](https://github.com/EnTee6/PhishGuard/releases/tag/v1.1.2)

- Packaged ONNX Runtime Web and third-party license notices with the extension.
