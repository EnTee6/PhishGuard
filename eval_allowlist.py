import argparse
from pathlib import Path
import numpy as np
from export_onnx import DEFAULT_CACHE, DEFAULT_DATA, load_data, make_split
from build_allowlist import host_of, covered

ap = argparse.ArgumentParser()
ap.add_argument("--data", default=DEFAULT_DATA)
ap.add_argument("--cache", default=DEFAULT_CACHE)
ap.add_argument("--scores", default="outputs_export/scores.npz")
ap.add_argument("--allowlist", type=Path, default=Path("outputs_export/allowlist.txt"))
args = ap.parse_args()
_, y, _, U, dates, split = load_data(args.data, args.cache)
with np.load(args.scores, allow_pickle=False) as z:
    va, te, v, t = z["va"], z["te"], z["v_stack"], z["t_stack"]
_, expected_va, expected_te = make_split(dates, split)
if not np.array_equal(va, expected_va) or not np.array_equal(te, expected_te):
    ap.error("Chỉ số trong tệp điểm không khớp các tập validation và test của dữ liệu.")
hosts = np.array([host_of(u) for u in U])
allow = set(args.allowlist.read_text(encoding="utf-8").split())
cv_v, cv_t = covered(hosts[va], allow), covered(hosts[te], allow)
yv, yt = y[va], y[te]
print("Allowlist: %d domain" % len(allow))
for target in (0.001, 0.0005):
    for use in (False, True):
        sv = np.where(cv_v, -1, v) if use else v
        neg = sv[yv == 0]
        thr = float(np.nextafter(np.quantile(neg, 1 - target, method="higher"), 1.0))
        st = np.where(cv_t, -1, t) if use else t
        pred = st >= thr
        tpr, fpr = pred[yt == 1].mean(), pred[yt == 0].mean()
        print(f"FPR mục tiêu {target*100:.2f}% | allowlist={'có ' if use else 'không'} | thr={thr:.4f} | test TPR={tpr:.4f} FPR={fpr:.5f}")
