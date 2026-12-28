# Changelog

## 1.2.0 — In development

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
