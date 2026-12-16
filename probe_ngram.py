import argparse
import time
import numpy as np
from sklearn.feature_extraction.text import HashingVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
import phishing_stacking as ps
from export_onnx import DEFAULT_CACHE, DEFAULT_DATA, load_data, make_split, canonical_url

ap = argparse.ArgumentParser()
ap.add_argument("--data", default=DEFAULT_DATA)
ap.add_argument("--cache", default=DEFAULT_CACHE)
args = ap.parse_args()
_, y, _, U, dates, split = load_data(args.data, args.cache)
tr, va, te = make_split(dates, split)
txt = np.array([canonical_url(u).lower() for u in U], dtype=object)
for nf, ng in [(2**14, (3, 5)), (2**16, (3, 5)), (2**16, (2, 6))]:
    t = time.time()
    hv = HashingVectorizer(analyzer="char", ngram_range=ng, n_features=nf, alternate_sign=False, norm="l2")
    H = hv.transform(txt)
    for C in (10,):
        m = LogisticRegression(C=C, max_iter=300, solver="liblinear").fit(H[tr], y[tr])
        p = m.predict_proba(H[te])[:, 1]; pv = m.predict_proba(H[va])[:, 1]
        thr = np.quantile(pv[y[va] == 0], 0.999)
        r = ps.metrics(y[te], p)
        print(nf, ng, C, {k: round(v, 4) for k, v in r.items() if k in ("ROC-AUC", "PR-AUC", "TPR@FPR1%", "TPR@FPR0.1%")},
              "| thr TPR=%.3f FPR=%.4f" % ((p[y[te] == 1] >= thr).mean(), (p[y[te] == 0] >= thr).mean()), f"{time.time()-t:.0f}s", flush=True)
