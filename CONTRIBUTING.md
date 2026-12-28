# Contributing to PhishGuard

Issues and pull requests in English or Vietnamese are welcome.

1. For a bug, include the extension version, browser and version, expected behavior, and a reproducible case. Use example URLs and remove private data from screenshots and logs.
2. Build with Node.js 24 and npm 11. Run `npm ci`, `npm run build`, and `npm test`. For Python cache changes, install the packages in `requirements.txt` and run `npm run test:cache`.
3. For extension UI or navigation changes, run the relevant Chrome and Edge cases in the [README](README.md#build-and-test). E2E replaces website responses with local HTML.
4. Keep localized messages in both `extension/_locales/en/messages.json` and `extension/_locales/vi/messages.json`. Check visible text, accessible names, and score formatting in both languages. Use `npm run test:popup` to check catalog coverage and risk-level boundaries.
5. Open a focused pull request against `main` and describe the verification you performed. For model changes, document the training data and split, report metrics at the warning threshold, and re-run Python–JavaScript parity.

Use the [security reporting guide](SECURITY.md) for suspected vulnerabilities. Contributions to the code are covered by the [MIT license](LICENSE).
