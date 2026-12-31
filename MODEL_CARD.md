# PhishGuard model card

| Field | Detail |
| --- | --- |
| Default model | Stacked URL classifier packaged in `outputs_export/`. The v2.0.0 development build uses the same default model and warning threshold as v1.4.0. The dashboard model ID is derived from the bundled model files. |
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

The candidate has lower recall and more false positives at its chosen warning threshold. Use the candidate package to evaluate it while the default package continues to use the v1.4 detector. See [training entry point](train_v2_model.py) and [evaluation output](outputs_export/v2_report.json).

The training report and candidate metadata record the SHA-256 fingerprint of the frozen base model files. Packaging verifies those files before bundling the candidate.

```sh
python train_v2_model.py --data phreshphish_urls.parquet --cache cache_phresh_v2.npz --cache-ngram cache_phresh_ngram_v2.npz --out reproduction/v2_candidate
```

## Limitations

- The test set is 45.7% phishing. Precision will depend on how common phishing is in the traffic being scanned.
- The score is useful for ranking and has not been validated as a calibrated probability for ordinary browsing.
- New campaigns, changed URL patterns, and language or region differences can affect performance. No current real-world accuracy or per-language performance is claimed.
- The classifier can miss phishing on familiar-looking URLs or flag benign pages. It cannot assess the page body or steps after navigation. The extension's warning follows navigation commit, so it does not prevent the initial request.
