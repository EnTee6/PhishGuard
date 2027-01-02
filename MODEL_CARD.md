# PhishGuard model card

| Field | Detail |
| --- | --- |
| Default model | Stacked URL classifier packaged in `outputs_export/`. v2.1.0 bundles the default model and warning threshold used in v1.4.0. The dashboard model ID is derived from the bundled model files. |
| Inputs | An HTTP(S) URL. The classifier derives 33 lexical URL features and hashed character 3–5 grams with 65,536 dimensions. It does not inspect page content. |
| Architecture | XGBoost and Random Forest (ONNX), a linear SVM evaluated in JavaScript, and a logistic regression combiner. |
| Intended use | On-device phishing triage and warnings for top-level browser navigation and manual URL checks. |
| Training data | [PhreshPhish pinned revision](https://huggingface.co/datasets/phreshphish/phreshphish/tree/dd3e82ce0bc80d30715e8bde350895e780a5416c), CC BY 4.0. The separate [PhiUSIIL](https://archive.ics.uci.edu/dataset/967/phiusiil+phishing+url+dataset) benchmark evaluates training approaches. |
| Reproduction | Seed 42. See [model metadata](outputs_export/meta.json), the [export script](export_onnx.py), and the [reproduction guide](README.vi.md#tái-lập-phần-huấn-luyện-python). |

## Evaluation

PhreshPhish was deduplicated by URL and split chronologically into 372,381 training URLs, 125,874 validation URLs, and 168,060 test URLs. Training used hostname groups for cross-validation. The same hostname can still occur in different chronological splits. The warning threshold `0.9932406129829678` was selected on validation data to target a 0.1% false-positive rate.

| Metric | Test result |
| --- | ---: |
| ROC-AUC | 0.9754 |
| Average precision | 0.9790 |
| F1 at score threshold 0.5 | 0.9349 |
| Recall at the warning threshold | 60.64% |
| Precision at the warning threshold | 99.79% |
| False-positive rate at the warning threshold | 0.1074% |
| True positives / false positives / false negatives / true negatives | 46,569 / 98 / 30,231 / 91,162 |

See [raw metrics](outputs_export/phresh_metrics.json) and the [technical report](docs/REPORT.md).

### Monthly test cohorts

Run `python benchmark_temporal.py --data phreshphish_urls.parquet` to break down the pinned test scores at the shipped warning threshold. The script verifies the model files, score archive, deployment threshold, and alignment with the deduplicated test rows. The report includes the model ID and aggregate counts and rates.

| Collection month | URLs | Phishing share | Recall | False-positive rate |
| --- | ---: | ---: | ---: | ---: |
| 2025-09 | 31,692 | 13.50% | 26.78% | 0.1240% |
| 2025-10 | 114,043 | 46.76% | 64.11% | 0.0972% |
| 2025-11 | 21,308 | 90.08% | 58.54% | 0.0947% |
| 2025-12 | 1,017 | 0.00% | — | 0.2950% |

The holdout spans September 8 through December 16, 2025. The class balance varies by month, and the December cohort has zero phishing samples, so recall is undefined for December. These figures measure historical performance on PhreshPhish.

### v2.0.0 fusion candidate

The candidate uses the frozen XGBoost, random forest, and n-gram SVM outputs. A new logistic regression combines their probabilities and clipped log-odds. The fusion model was fitted on 84,616 rows from July 1 through August 15, 2025. The warning threshold was selected separately on 40,577 rows from August 16 through September 7 to target a 0.1% false-positive rate.

| Metric on the 168,060-URL holdout | Default | Candidate |
| --- | ---: | ---: |
| ROC-AUC | 0.9754 | 0.9777 |
| Brier score | 0.0470 | 0.0455 |
| Recall at each model's warning threshold | 60.64% | 44.79% |
| False-positive rate at each model's warning threshold | 0.1074% | 0.1403% |

The original candidate had lower recall and more false positives at its chosen warning threshold. See the [original training entry point](https://github.com/EnTee6/PhishGuard/blob/v2.0.0/train_v2_model.py) and [evaluation output](https://github.com/EnTee6/PhishGuard/blob/v2.0.0/outputs_export/v2_report.json).

The training report and candidate metadata record the SHA-256 fingerprint of the frozen base model files. Packaging verifies those files before bundling the candidate. Run the following command from the v2.0.0 tag to reproduce the original candidate.

```sh
python train_v2_model.py --data phreshphish_urls.parquet --cache cache_phresh_v2.npz --cache-ngram cache_phresh_ngram_v2.npz --out reproduction/v2_candidate
```

### v2.1.0 candidate re-evaluation

We recomputed scores from the exact bundled model files over the 168,060 pinned PhreshPhish test URLs and reproduced the reference warning decisions for the default model. Each model was evaluated at its shipped threshold. At those thresholds the default model detected 46,569 phishing URLs with 98 false positives. The candidate detected 34,402 phishing URLs with 128 false positives, so it remains an experimental download.

| Hostname cohort | URLs | Default recall | Candidate recall | Default false-positive rate | Candidate false-positive rate |
| --- | ---: | ---: | ---: | ---: | ---: |
| Seen in the dataset's `train` split | 57,666 | 23.61% | 19.84% | 0.0253% | 0.0199% |
| Unseen in the dataset's `train` split | 110,394 | 61.76% | 45.55% | 0.2343% | 0.3264% |

The cohort uses exact hostname groups from preprocessing. The dataset's `train` split includes the training and calibration windows used by the models. The two cohorts have different class balances, and the December test cohort contains only benign URLs. The comparison uses the same historical holdout as the original evaluation.

The [aggregate report](docs/v2.1.0-candidate-evaluation.json) includes model IDs, monthly results, confusion counts, and the fingerprint of the hostname set in the dataset's `train` split. The comparison uses the historical Python URL preprocessing. Reproduce it from the v2.1.0 tag with the pinned parquet from `download_phreshphish.py`. The command checks the training-host fingerprint, verifies that both models share the frozen components, and creates feature caches at the specified paths if needed.

```sh
python benchmark_candidate.py --data phreshphish_urls.parquet --cache cache_phresh_v2.npz --cache-ngram cache_phresh_ngram_v2.npz
```

### v2.2.0 experimental candidate

The v2.2.0 candidate uses the same frozen component models. We fitted 16 logistic regression configurations on 58,372 July 2025 URLs. We ranked them by phishing detections at a 0.1% false-positive budget on 26,244 URLs from August 1–15. The selected configuration uses raw probabilities and logits clipped at input probabilities of 0.01 and 0.99, with inverse regularization strength `C=1`.

We refitted the selected configuration on all 84,616 URLs through August 15. We reserved 40,577 URLs from August 16 through September 7 for calibration. A 0.08% false-positive budget leaves headroom below the 0.1% target. The candidate threshold is 0.9660482258308807. The calibration procedure leaves a score margin of 0.000001 to accommodate rounding in ONNX Web. The metadata key `threshold_fpr_0.1pct` refers to the target cap.

| Historical test set | Recall | Phishing detected / 76,800 | False positives / 91,260 | False-positive rate |
| --- | ---: | ---: | ---: | ---: |
| v2.1.0 candidate | 44.79% | 34,402 | 128 | 0.1403% |
| Default | 60.64% | 46,569 | 98 | 0.1074% |
| v2.2.0 candidate | 61.64% | 47,338 | 65 | 0.0712% |

The candidate remains experimental. It detected 769 more phishing URLs overall than the default, but detected 253 fewer in September and 26 fewer on hostnames seen in the training split. In December it flagged 6 of 1,017 benign URLs, compared with 3 for the default. These comparisons reuse the historical holdout.

Run these commands from the v2.2.0 source tree with the pinned parquet. The training command writes a separate copy. The benchmark reads the bundled candidate in `outputs_export/v2_meta.json`.

```sh
python train_v2_model.py --data phreshphish_urls.parquet --cache cache_phresh_v2.npz --cache-ngram cache_phresh_ngram_v2.npz --out reproduction/v220_candidate
python benchmark_candidate.py --data phreshphish_urls.parquet --cache cache_phresh_v2.npz --cache-ngram cache_phresh_ngram_v2.npz --verify docs/v2.2.0-candidate-evaluation.json
```

[Training and calibration report](outputs_export/v2_report.json) · [Monthly and hostname results](docs/v2.2.0-candidate-evaluation.json)

### Offline browser runtime evaluation

The [ONNX Web report](docs/v2.2.0-runtime-evaluation.json) scores the frozen models with the extension's JavaScript code under Node 24. It normalizes HTTP(S) addresses with the WHATWG URL parser, excludes conflicting labels, keeps the earliest record for each normalized URL, and removes URLs seen in earlier data. Hostname groups use the normalized hostname. Each cohort is split into consecutive 14-day windows starting on its first observation date. Empty windows are omitted and rates with zero denominators are null.

The external comparison uses the [PhishTrap test split by saidutta69](https://huggingface.co/datasets/saidutta69/PhishTrap/tree/8d3174808cea55c7a32cfe6486e2b0ec237ce91d/data) after excluding addresses from both PhreshPhish splits. The model and threshold were frozen before this evaluation. The source uses Tranco sites for benign examples and threat feeds for phishing. Benign observations precede phishing observations in this sample. The class mix, dates and sources limit comparisons with ordinary browsing and with PhreshPhish. No evaluated URLs are fetched.

On the 40,577 calibration rows, applying WHATWG normalization before feature extraction changed one missed phishing URL into a true positive. Python and ONNX Web agreed on every decision with the same normalized input. Both recorded 24 false positives among 31,008 benign URLs (0.0774%).

| Normalized source | URLs | Default recall | Candidate recall | Default FP / benign | Candidate FP / benign |
| --- | ---: | ---: | ---: | ---: | ---: |
| PhreshPhish | 168,043 | 60.64% | 61.64% | 98 / 91,244 | 65 / 91,244 |
| PhishTrap | 2,989 | 85.79% | 84.92% | 906 / 1,497 | 749 / 1,497 |

Normalization removed 14 duplicates and 3 training overlaps from the historical test split. Five external URLs overlapped with earlier data. The candidate missed 13 more positives than the default on PhishTrap and flagged 50.03% of its benign samples. Both models performed poorly on this benign sample. The historical recall gain did not transfer to this dataset. Keep the candidate experimental.

Install the project dependencies, then save the [pinned test parquet](https://huggingface.co/datasets/saidutta69/PhishTrap/resolve/8d3174808cea55c7a32cfe6486e2b0ec237ce91d/data/test.parquet) as `phishtrap-test.parquet`. The benchmark verifies its SHA-256 digest before loading it.

```sh
python benchmark_runtime.py --data phreshphish_urls.parquet --external phishtrap-test.parquet
```

## Limitations

- The test set is 45.7% phishing. Precision will depend on how common phishing is in the traffic being scanned.
- The score is useful for ranking and has not been validated as a calibrated probability for ordinary browsing.
- New campaigns, changed URL patterns, and language or region differences can affect performance. No current real-world accuracy or per-language performance is claimed.
- The URL classifier can miss phishing on familiar-looking URLs or flag benign pages. The benchmark measures the model's URL score at the warning threshold. Browser-side rules and opt-in form signals operate separately. Model warnings follow navigation commit.
