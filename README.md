# PhishGuard

**English** · [Tiếng Việt](README.vi.md)

[![CI](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml/badge.svg)](https://github.com/EnTee6/PhishGuard/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/EnTee6/PhishGuard)](https://github.com/EnTee6/PhishGuard/releases/latest)
[![License](https://img.shields.io/github/license/EnTee6/PhishGuard)](LICENSE)

PhishGuard is an experimental Manifest V3 extension for Chrome, Edge, and Firefox. It scores HTTP(S) URLs on your device and warns about possible phishing. The extension packages its models and runtime, and sends no browsing URLs to the project or an external scoring service. See the [privacy policy](PRIVACY.md).

> [!NOTE]
> The extension can show a warning after the destination has received the initial request. Treat it as an extra layer of protection, and keep your browser's built-in protections enabled.

## Install

Install PhishGuard v2.2.0 for free from GitHub. Choose the default ZIP for your browser for everyday use.

| Browser | Default ZIP | Candidate ZIP for testing only |
| --- | --- | --- |
| Chrome and Edge | [phishguard-2.2.0.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0.zip) | [phishguard-2.2.0-candidate.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0-candidate.zip) |
| Firefox 140+ | [phishguard-2.2.0-firefox.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0-firefox.zip) | [phishguard-2.2.0-firefox-candidate.zip](https://github.com/EnTee6/PhishGuard/releases/download/v2.2.0/phishguard-2.2.0-firefox-candidate.zip) |

Both `-candidate.zip` packages use the experimental model and are **for testing only**. [Model comparison](MODEL_CARD.md#v220-experimental-candidate)

### Chrome and Edge

1. Download the Chrome and Edge ZIP from the table and extract it to a folder you can keep.
2. Open the extensions page in your browser. Use `chrome://extensions` in **Chrome** or `edge://extensions` in **Edge**.
3. Turn on **Developer mode**, click **Load unpacked**, and select the extracted folder that directly contains `manifest.json`.
4. Open the browser's **Extensions** menu and pin PhishGuard for quick access.

Keep the extracted folder in place so the browser can continue loading the extension. See the official instructions for [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) and [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading#locally-installing-and-running-an-extension).

### Firefox

1. Download the Firefox ZIP from the table.
2. Open `about:debugging#/runtime/this-firefox` and click **Load Temporary Add-on**.
3. Select the ZIP you downloaded.

The Firefox build runs in regular windows only. Load the ZIP again after restarting Firefox. [Firefox temporary installation guide](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/)

The interface follows the browser's display language. Vietnamese browsers use Vietnamese. English is the fallback for other languages.

## How it works

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/popup-v1.2.0-en.png" alt="PhishGuard popup showing a suspicious URL with a 99% risk score" width="260"></td>
    <td align="center"><img src="docs/screenshots/warning-v1.2.0-en.png" alt="PhishGuard warning with options to leave or continue" width="520"></td>
  </tr>
</table>

Screenshots from v1.2.0.

| Model score | Popup | Automatic action |
| --- | --- | --- |
| Below 50% | Low URL score | — |
| 50% to below 90% | Use caution | — |
| 90% to below the warning threshold | Suspicious | Shows a `?` badge on the tab |
| At or above the warning threshold (~99.324%) | High risk | Shows the warning page |

A risk score ranks URLs. A score of 99% does not establish a 99% chance of phishing in everyday browsing. **Leave this page** opens a blank tab and closes the warning tab. **Continue once** applies to the exact URL in the current tab. A session exception in v2.1.0 applies to the exact URL across tabs for 30 minutes and can be removed from the popup. A manual scan can score both exempt and internal URLs.

A `!` badge means a check failed or timed out. Open the popup and use **Reload model**. Automatic checks try to recover a degraded model after a cooldown. An `OFF` badge indicates that automatic warnings are off.

### URL signals and local statistics in v1.3.0

- Suspicious and high-risk results show observable URL properties, such as an IP address as the host or percent-encoded text in the path or query. These explain the URL structure. They do not measure how much each property contributed to the model score.
- Open **Local activity dashboard** from the popup to see totals for successful checks, warning pages opened, and suspicious badges shown. The dashboard also shows average inference time, current protection status, the bundled model ID, and the number of active session exceptions.

The extension counts completed scores from regular browsing, including automatic and manual checks. Several checks can target the same URL. A warning counts once the browser commits navigation to its warning page. The dashboard stores totals locally across restarts and skips private windows. **Clear statistics** resets the counters and excludes checks already underway. See the [privacy policy](PRIVACY.md).

If you allow PhishGuard in Chrome Incognito or Edge InPrivate, automatic warnings and manual checks are available there. Private windows offer **Continue once**. Session exceptions and the dashboard are available in regular windows.

### Optional protection in v2.1.0

- Open the dashboard and use **Block before connecting** to add a hostname. The browser can block that hostname and its subdomains in tabs and embedded pages using the request-blocking permission declared at installation. The list starts empty and works independently of automatic model warnings.
- Use **Sign-in form protection** to select a site and grant access. Reload the site's pages to start. PhishGuard checks form structure locally, flags cross-origin sign-in destinations, and stops standard submissions of password forms on or to an insecure connection. Frame checks apply to authorized sites. Script-managed transfers and page content outside those checks can still occur.
- The dashboard shows automatic attempts, policy skips, failures, timeouts, and the average time from the navigation event to the warning page. The automatic check has 15 seconds to reach its decision and dispatch a warning.

## Model and evaluation

PhishGuard combines XGBoost and Random Forest on 33 lexical URL features with a linear SVM on hashed character 3–5 grams. Logistic regression combines the three outputs. ONNX Runtime Web runs the tree models via WebAssembly, and the extension evaluates the SVM in JavaScript.

| Metric on PhreshPhish test set (168,060 URLs) | At 0.5 | At the warning threshold |
| --- | ---: | ---: |
| Accuracy | 94.19% | 81.95% |
| Precision | 95.83% | 99.79% |
| Recall | 91.27% | 60.64% |
| False positives | 3,053 | 98 |
| False negatives | 6,704 | 30,231 |

The test set is approximately 45.7% phishing. Real browsing traffic can have a much lower phishing rate, which affects precision. The warning threshold was selected on validation data to target a 0.1% false-positive rate. The observed test false-positive rate was 0.1074%. See the [model card](MODEL_CARD.md), [technical report in Vietnamese](docs/REPORT.md), and [raw metrics](outputs_export/phresh_metrics.json).

## Build and test

Use Node.js 24 and npm 11. The exported model files are included in `outputs_export/`.

```sh
npm ci
npm run build
npm test
python -I tests/test_export_cache.py
python package_extension.py
```

The Python cache tests require the packages in `requirements.txt`. Load `extension/` for local testing or extract the ZIP created under `dist/`.

End-to-end tests use temporary browser profiles and intercept website requests with local HTML. The commands below test both English and Vietnamese.

```sh
npm run test:e2e -- chrome extension en
npm run test:e2e -- chrome extension vi
npm run test:e2e -- edge extension en
npm run test:e2e -- edge extension vi
npm run test:e2e:incognito -- chrome extension
npm run test:e2e:incognito -- edge extension
```

Set `PHISHGUARD_BROWSER_PATH` for a browser installed outside the default Windows path. Both Edge suites use a matching [Edge WebDriver](https://developer.microsoft.com/en-us/microsoft-edge/tools/webdriver/) on `PATH` or in `PHISHGUARD_EDGE_DRIVER`. The private-window tests enable access in a temporary profile and verify that private checks leave regular statistics and exceptions intact.

### Build extension packages from source

```sh
npm run build
python package_extension.py
python package_extension.py --browser firefox
python package_extension.py --candidate
python package_extension.py --browser firefox --candidate
```

## JavaScript SDK and CLI

The v1.4.0 source includes a Node.js 24 SDK and a CLI. After `npm ci`, run the CLI from the repository or import the SDK from an ES module in the checkout.

```sh
node cli/scan.mjs "https://example.test/"
```

```js
import { PhishGuard } from "phishguard";

const detector = await PhishGuard.load();
const { score, threshold, isPhishing } = await detector.scan("https://example.test/");
```

Pass an absolute HTTP(S) URL. The SDK uses the browser's URL serialization and scores it locally without contacting its host. The CLI prints the same fields as JSON and accepts one URL through standard input with `--stdin`. A completed scan exits with code 0 for either decision. Errors produce a nonzero exit code.

### Temporal benchmark

With the Python dependencies installed, run `python download_phreshphish.py` to get the pinned dataset, then run `python benchmark_temporal.py --data phreshphish_urls.parquet`. The command reports overall and monthly results at the deployed warning threshold using the saved test scores. See the [model card](MODEL_CARD.md#monthly-test-cohorts) for results and limitations.

## Reproduce the experiments

See the [Vietnamese reproduction guide](README.vi.md#tái-lập-phần-huấn-luyện-python) for command-line options and cache details. The reference environment used Python 3.14.3.

1. Install `requirements.txt` in a Python environment.
2. Download the [PhiUSIIL CSV](https://archive.ics.uci.edu/dataset/967/phiusiil+phishing+url+dataset) to the repo root. Run `python download_phreshphish.py` to obtain the URL columns from the [pinned PhreshPhish revision](https://huggingface.co/datasets/phreshphish/phreshphish/tree/dd3e82ce0bc80d30715e8bde350895e780a5416c).
3. Use separate output directories for reproduction.

```sh
python phishing_stacking.py --out reproduction/outputs_phiusiil --seeds 42 7 123 --a-seeds 42
python export_onnx.py --out reproduction/outputs_phresh
node tests/test_parity.mjs reproduction/outputs_phresh/feature_parity_cases.json
node tests/test_onnx_web.mjs reproduction/outputs_phresh
```

## Project resources

- [Contributing](CONTRIBUTING.md) and [security reporting](SECURITY.md)
- [Privacy policy](PRIVACY.md) and [model card](MODEL_CARD.md)
- [Changelog](CHANGELOG.md) and [Chrome Web Store preparation](docs/CHROME_WEB_STORE.md)
- [MIT license](LICENSE) and [ONNX Runtime Web notices](licenses/onnxruntime-web/)

The PhiUSIIL and PhreshPhish datasets are available from their respective sources under CC BY 4.0. The extension package includes the PhishGuard MIT license, the ONNX Runtime Web license, and third-party notices.
