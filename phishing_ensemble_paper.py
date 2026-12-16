# -*- coding: utf-8 -*-
"""
"Development of Weighted Ensemble SVM-RF-XGBoost Model for Phishing Website Detection"
Phiên bản đánh giá sát thực tế (chạy được trên Google Colab: !pip install xgboost -q)

Khác với bản gốc của bài báo, để tránh số liệu lạc quan:
  1. Chia train/test THEO TÊN MIỀN (GroupShuffleSplit) nếu dataset có cột domain.
  2. MinMaxScaler và Feature Selection chỉ fit trên TẬP TRAIN (không nhìn thấy test).
  3. Trọng số ensemble được chọn trên TẬP VALIDATION (tách từ train), KHÔNG dùng test.
  4. Báo cáo thêm ROC-AUC, PR-AUC và Precision ở tỉ lệ phishing thực tế (PREVALENCE).
  5. Bảng 3: so sánh chia ngẫu nhiên và chia theo domain để đo mức rò rỉ (nếu có cột nhóm).
Đổi seed: đặt biến môi trường SEED (mặc định 42).
"""
import warnings
warnings.filterwarnings('ignore')
import os
import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
import seaborn as sns

from sklearn.preprocessing import MinMaxScaler
from sklearn.svm import LinearSVC, SVC
from sklearn.ensemble import RandomForestClassifier
from sklearn.feature_selection import RFE, SelectKBest, chi2
from sklearn.model_selection import train_test_split, GroupShuffleSplit
from sklearn.metrics import (confusion_matrix, accuracy_score, f1_score, roc_curve, auc,
                             roc_auc_score, average_precision_score)
from xgboost import XGBClassifier

plt.rcParams.update({'font.family': 'sans-serif', 'font.size': 11, 'axes.labelsize': 12,
                     'axes.titlesize': 13, 'figure.dpi': 300})
sns.set_style("whitegrid")

# ============================ CẤU HÌNH ============================
DATA_PATH = "PhiUSIIL_Phishing_URL_Dataset.csv"
LABEL_COL = "label"
# PhiUSIIL: 1 = Legitimate, 0 = Phishing -> đảo để Phishing = 1.
# (dataset.csv cũ: LABEL_COL="Result", LABEL_MAP={-1: 0, 1: 1}, GROUP_COL=None, USE_URL_ONLY_FEATURES=False)
LABEL_MAP = {1: 0, 0: 1}
GROUP_COL = "Domain"            # Cột nhóm để chia theo domain; None nếu dataset không có
USE_GROUP_SPLIT = True
PREVALENCE = 0.01               # Tỉ lệ phishing giả định ngoài thực tế (1%)

USE_URL_ONLY_FEATURES = True    # Loại đặc trưng rò rỉ & nội dung HTML (chỉ giữ đặc trưng URL)
DROP_FEATURES = [
    'URLSimilarityIndex', 'LineOfCode', 'LargestLineLength', 'HasTitle', 'DomainTitleMatchScore',
    'URLTitleMatchScore', 'HasFavicon', 'Robots', 'IsResponsive', 'NoOfURLRedirect', 'NoOfSelfRedirect',
    'HasDescription', 'NoOfPopup', 'NoOfiFrame', 'HasExternalFormSubmit', 'HasSocialNet',
    'HasSubmitButton', 'HasHiddenFields', 'HasPasswordField', 'Bank', 'Pay', 'Crypto',
    'HasCopyrightInfo', 'NoOfImage', 'NoOfCSS', 'NoOfJS', 'NoOfSelfRef', 'NoOfEmptyRef', 'NoOfExternalRef'
]
FS_SAMPLE_SIZE = 20000          # Mẫu con cho Feature Selection (RFE chậm)
SVM_MAX_TRAIN = 20000           # Mẫu con tối đa cho SVM RBF (O(n^2))
SEED = int(os.environ.get("SEED", 42))

# ================= BƯỚC 1: TIỀN XỬ LÝ =================
print("=" * 80, "\nBƯỚC 1: TIỀN XỬ LÝ DỮ LIỆU  (SEED = %d)\n" % SEED, "=" * 80, sep="")
try:
    import google.colab  # noqa
    if not os.path.exists(DATA_PATH):
        from google.colab import files
        DATA_PATH = list(files.upload().keys())[0]
except ImportError:
    pass
if not os.path.exists(DATA_PATH):
    raise FileNotFoundError(f"Không tìm thấy '{DATA_PATH}'. Hãy upload file vào thư mục làm việc.")

df = pd.read_csv(DATA_PATH)
print(f"[+] Kích thước ban đầu: {df.shape}")
if 'index' in df.columns:
    df.drop(columns=['index'], inplace=True)
print(f"[+] Giá trị khuyết: {df.isnull().sum().sum()}")
df.dropna(inplace=True)

df[LABEL_COL] = df[LABEL_COL].map(LABEL_MAP)
df.rename(columns={LABEL_COL: 'Result'}, inplace=True)

has_groups = USE_GROUP_SPLIT and GROUP_COL is not None and GROUP_COL in df.columns
df['__group__'] = df[GROUP_COL].astype(str).str.lower() if has_groups else np.arange(len(df))
text_cols = [c for c in df.select_dtypes(exclude=[np.number]).columns if c != '__group__']
df.drop(columns=text_cols, inplace=True)
if USE_URL_ONLY_FEATURES:
    df.drop(columns=[c for c in DROP_FEATURES if c in df.columns], inplace=True)

feat_cols = [c for c in df.columns if c not in ('Result', '__group__')]
df.drop_duplicates(subset=feat_cols + ['Result'], inplace=True)   # tránh trùng giữa train/test
print(f"[+] Sau khi loại dòng trùng: {len(df)} dòng, {len(feat_cols)} đặc trưng.")
vc = df['Result'].value_counts()
print(f"[+] Phishing (1): {vc.get(1, 0)} ({vc.get(1, 0)/len(df)*100:.2f}%) | "
      f"Legitimate (0): {vc.get(0, 0)} ({vc.get(0, 0)/len(df)*100:.2f}%)")

X_all = df[feat_cols].reset_index(drop=True)
y_all = df['Result'].values
groups_all = df['__group__'].values
feature_names = feat_cols

# ================= BƯỚC 1b: CHIA TRAIN/TEST (70/30) =================
print("\n" + "=" * 80 + "\nBƯỚC 1b: CHIA TRAIN/TEST 70/30 TRƯỚC KHI SCALE & CHỌN ĐẶC TRƯNG\n" + "=" * 80)
if has_groups:
    gss = GroupShuffleSplit(n_splits=1, test_size=0.30, random_state=SEED)
    tr_idx, te_idx = next(gss.split(X_all, y_all, groups_all))
    overlap = len(set(groups_all[tr_idx]) & set(groups_all[te_idx]))
    print(f"[+] Chia theo '{GROUP_COL}': số domain trùng giữa train và test = {overlap}")
else:
    tr_idx, te_idx = train_test_split(np.arange(len(X_all)), test_size=0.30, stratify=y_all, random_state=SEED)
    print("[+] Chia ngẫu nhiên có phân tầng (không có cột nhóm).")

Xtr_raw, Xte_raw = X_all.iloc[tr_idx], X_all.iloc[te_idx]
y_train, y_test = y_all[tr_idx], y_all[te_idx]
g_train = groups_all[tr_idx]
print(f"[+] Train: {len(tr_idx)} | Test: {len(te_idx)} | Phishing test: {y_test.mean()*100:.2f}%")

# MinMaxScaler chỉ fit trên train
scaler = MinMaxScaler().fit(Xtr_raw)
Xtr = pd.DataFrame(scaler.transform(Xtr_raw), columns=feature_names)
Xte = pd.DataFrame(np.clip(scaler.transform(Xte_raw), 0, 1), columns=feature_names)

# ================= BƯỚC 2: CHỌN LỌC ĐẶC TRƯNG (CHỈ TRÊN TRAIN) =================
print("\n" + "=" * 80 + "\nBƯỚC 2: CHỌN LỌC ĐẶC TRƯNG ĐA PHƯƠNG PHÁP (CHỈ DÙNG TẬP TRAIN)\n" + "=" * 80)

def plot_top_k(scores, title, xlabel, filename, palette, k=12):
    top = scores.sort_values(ascending=False).head(k)
    plt.figure(figsize=(10, 6))
    ax = sns.barplot(x=top.values, y=top.index, palette=palette, orient='h', edgecolor='black', linewidth=0.6)
    mx = top.values.max()
    for i, v in enumerate(top.values):
        ax.text(v + mx * 0.012, i, f"{v:.4f}", va='center', fontsize=9.5, fontweight='bold')
    plt.title(title, fontweight='bold', pad=12)
    plt.xlabel(xlabel, fontweight='bold'); plt.ylabel("Features", fontweight='bold')
    plt.xlim(0, mx * 1.15); plt.tight_layout()
    plt.savefig(filename, dpi=300, bbox_inches='tight'); plt.close()
    print(f"    -> Đã lưu '{filename}' (300 DPI).")

rng = np.random.RandomState(SEED)
fs_idx = rng.choice(len(Xtr), size=min(FS_SAMPLE_SIZE, len(Xtr)), replace=False)
X_fs, y_fs = Xtr.iloc[fs_idx], y_train[fs_idx]

# 2.1 Embedded SVM
svm_lin = LinearSVC(random_state=SEED, dual='auto', max_iter=5000).fit(X_fs, y_fs)
svm_raw = np.abs(svm_lin.coef_[0])
plot_top_k(pd.Series(svm_raw, index=feature_names), "Figure 1: Top 12 Features by Embedded SVM (|coef|)",
           "Absolute Coefficient Weight (|w|)", "Figure_1_Embedded_SVM_Top12.png", "Blues_r")

# 2.2 Wrapper RFE (Random Forest)
rf_imp = RandomForestClassifier(n_estimators=100, random_state=SEED, n_jobs=-1).fit(X_fs, y_fs)
rf_raw = rf_imp.feature_importances_
n_rfe = min(12, len(feature_names))
rfe = RFE(RandomForestClassifier(n_estimators=100, random_state=SEED, n_jobs=-1),
          n_features_to_select=n_rfe, step=1).fit(X_fs, y_fs)
rf_series = pd.Series(rf_raw, index=feature_names)
plot_top_k(rf_series[Xtr.columns[rfe.support_]], "Figure 2: Top 12 Features Selected by Wrapper RFE (Random Forest)",
           "Random Forest Feature Importance", "Figure_2_Wrapper_RFE_RF_Top12.png", "Greens_r")

# 2.3 Chi-square
chi_sel = SelectKBest(chi2, k=min(12, len(feature_names))).fit(Xtr, y_train)
chi_raw = chi_sel.scores_
plot_top_k(pd.Series(chi_raw, index=feature_names), "Figure 3: Top 12 Features by Univariate Chi-Square",
           "Chi-Square Score", "Figure_3_Univariate_Chi2_Top12.png", "Oranges_r")

# 2.4 Hợp nhất
rank = pd.DataFrame({'Feature': feature_names, 'SVM_Raw': svm_raw, 'RF_Raw': rf_raw, 'Chi2_Raw': chi_raw})
for c in ['SVM', 'RF', 'Chi2']:
    v = rank[f'{c}_Raw'].values
    rank[f'{c}_Norm'] = (v - v.min()) / (v.max() - v.min() + 1e-12)
rank['Mean_Importance_Score'] = rank[['SVM_Norm', 'RF_Norm', 'Chi2_Norm']].mean(axis=1)
rank = rank.sort_values('Mean_Importance_Score', ascending=False).reset_index(drop=True)
rank.index += 1
THRESHOLD = 0.15
selected = rank[rank['Mean_Importance_Score'] >= THRESHOLD]
if len(selected) < 10:
    print(f"[!] Chỉ {len(selected)} đặc trưng đạt ngưỡng {THRESHOLD} (<10) -> lấy Top 15.")
    selected = rank.head(15)
selected_features = selected['Feature'].tolist()
print("\nĐẶC TRƯNG ĐƯỢC CHỌN (X*):")
print(selected[['Feature', 'SVM_Norm', 'RF_Norm', 'Chi2_Norm', 'Mean_Importance_Score']]
      .to_string(float_format=lambda x: f"{x:.4f}"))
rank.to_csv("Table_Feature_Ranking_All.csv", index_label="Rank")
selected.to_csv("Table_Selected_Optimal_Features.csv", index_label="Rank")

Xtr_s, Xte_s = Xtr[selected_features], Xte[selected_features]

# ================= BƯỚC 3: TẬP VALIDATION (TỪ TRAIN) =================
print("\n" + "=" * 80 + "\nBƯỚC 3: TÁCH VALIDATION (20% TRAIN) ĐỂ CHỌN TRỌNG SỐ\n" + "=" * 80)
if has_groups:
    fit_i, val_i = next(GroupShuffleSplit(n_splits=1, test_size=0.20, random_state=SEED)
                        .split(Xtr_s, y_train, g_train))
else:
    fit_i, val_i = train_test_split(np.arange(len(Xtr_s)), test_size=0.20, stratify=y_train, random_state=SEED)
Xfit, yfit = Xtr_s.iloc[fit_i], y_train[fit_i]
Xval, yval = Xtr_s.iloc[val_i], y_train[val_i]
print(f"[+] Fit: {len(fit_i)} | Validation: {len(val_i)} | Test: {len(y_test)}")

# ================= BƯỚC 4: MÔ HÌNH & ENSEMBLE =================
print("\n" + "=" * 80 + "\nBƯỚC 4: 3 NHÁNH MÔ HÌNH & WEIGHTED ENSEMBLE\n" + "=" * 80)

def fit_svm(X, y):
    if len(X) > SVM_MAX_TRAIN:
        X, _, y, _ = train_test_split(X, y, train_size=SVM_MAX_TRAIN, stratify=y, random_state=SEED)
    return SVC(kernel='rbf', C=1.0, probability=True, random_state=SEED).fit(X, y)

def fit_rf(X, y, n=100):
    return RandomForestClassifier(n_estimators=n, random_state=SEED, n_jobs=-1).fit(X, y)

def fit_xgb(X, y, n=100):
    return XGBClassifier(n_estimators=n, learning_rate=0.1, max_depth=6, eval_metric='logloss',
                         random_state=SEED, n_jobs=-1).fit(X, y)

def proba(m, X):
    return m.predict_proba(X)[:, 1]

def grid_weights(ps, y):
    """Grid search trọng số (bước 0.1, tổng = 1) tối đa hóa (Accuracy, F1) trên tập y."""
    best, best_w = (-1, -1), None
    for i in range(11):
        for j in range(11 - i):
            w = np.array([i, j, 10 - i - j]) / 10.0
            pred = (sum(w[k] * ps[k] for k in range(3)) >= 0.5).astype(int)
            s = (accuracy_score(y, pred), f1_score(y, pred))
            if s > best:
                best, best_w = s, w
    return np.round(best_w, 1)

def fmt_w(w):
    return str(tuple(float(x) for x in w))

print("[4.1] Huấn luyện giai đoạn chọn trọng số (trên tập fit)...")
m_fit = (fit_svm(Xfit, yfit), fit_rf(Xfit, yfit), fit_xgb(Xfit, yfit))
P_val = [proba(m, Xval) for m in m_fit]

print("[4.2] Chọn trọng số trên VALIDATION (không dùng test)...")
W_opt = grid_weights(P_val, yval)
W_pairs = {"SVM + RF": (0, 1), "SVM + XGBoost": (0, 2), "RF + XGBoost": (1, 2)}
W_pair_opt = {}
for name, idx in W_pairs.items():
    best, bw = (-1, -1), None
    for i in range(1, 10):
        w = np.zeros(3); w[idx[0]] = i / 10; w[idx[1]] = 1 - i / 10
        pred = (sum(w[k] * P_val[k] for k in range(3)) >= 0.5).astype(int)
        s = (accuracy_score(yval, pred), f1_score(yval, pred))
        if s > best:
            best, bw = s, w
    W_pair_opt[name] = bw
print(f"    -> Trọng số tối ưu (W1 SVM, W2 RF, W3 XGB) = {fmt_w(W_opt)}")

print("[4.3] Huấn luyện lại 3 nhánh trên TOÀN BỘ TRAIN, dự đoán test...")
svm_model, rf_model, xgb_model = fit_svm(Xtr_s, y_train), fit_rf(Xtr_s, y_train), fit_xgb(Xtr_s, y_train)
P_svm, P_rf, P_xgb = proba(svm_model, Xte_s), proba(rf_model, Xte_s), proba(xgb_model, Xte_s)
P_te = [P_svm, P_rf, P_xgb]
P_ens = sum(W_opt[k] * P_te[k] for k in range(3))
y_pred_ens = (P_ens >= 0.5).astype(int)

# ================= BƯỚC 5: ĐÁNH GIÁ =================
print("\n" + "=" * 80 + "\nBƯỚC 5: ĐÁNH GIÁ TRÊN TẬP TEST\n" + "=" * 80)

def metrics(y_true, p, prevalence=PREVALENCE):
    pred = (p >= 0.5).astype(int)
    tn, fp, fn, tp = confusion_matrix(y_true, pred).ravel()
    acc = (tp + tn) / (tp + tn + fp + fn) * 100
    prec = tp / (tp + fp) * 100 if tp + fp else 0.0
    rec = tp / (tp + fn) * 100 if tp + fn else 0.0
    f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    fpr = fp / (fp + tn) * 100 if fp + tn else 0.0
    tpr_f, fpr_f = rec / 100, fpr / 100
    denom = tpr_f * prevalence + fpr_f * (1 - prevalence)
    prec_real = tpr_f * prevalence / denom * 100 if denom > 0 else 0.0
    return {'Accuracy (%)': acc, 'Precision (%)': prec, 'Recall (%)': rec, 'F1-Score (%)': f1,
            'FPR (%)': fpr, 'ROC-AUC': roc_auc_score(y_true, p),
            'PR-AUC': average_precision_score(y_true, p),
            f'Precision@{prevalence*100:.0f}% prev (%)': prec_real}

ff = lambda x: f"{x:.4f}" if x < 1.5 else f"{x:.2f}"

# Bảng 1
combos = {"Standalone SVM": P_svm, "Standalone RF": P_rf, "Standalone XGBoost": P_xgb}
for name, w in W_pair_opt.items():
    combos[name] = sum(w[k] * P_te[k] for k in range(3))
combos["Proposed SVM + RF + XGBoost"] = P_ens
t1 = pd.DataFrame([{'Model Configuration': n, **metrics(y_test, p)} for n, p in combos.items()])
print("\nBẢNG 1: ABLATION STUDY & SO SÁNH (trọng số chọn trên validation)")
print(t1.to_string(index=False, float_format=ff))
t1.to_csv("Table_1_Ablation_Study_Comparison.csv", index=False)

# Bảng 2
print("\n[5.3] Phân tích độ nhạy n_estimators = {60, 80, 100}...")
rows = []
for n in [60, 80, 100]:
    rf_f, xgb_f = fit_rf(Xfit, yfit, n), fit_xgb(Xfit, yfit, n)
    w = grid_weights([P_val[0], proba(rf_f, Xval), proba(xgb_f, Xval)], yval)
    p_te = w[0] * P_svm + w[1] * proba(fit_rf(Xtr_s, y_train, n), Xte_s) + w[2] * proba(fit_xgb(Xtr_s, y_train, n), Xte_s)
    rows.append({'Units (n_estimators)': f"{n} Units", 'Weights (W1, W2, W3)': fmt_w(w), **metrics(y_test, p_te)})
t2 = pd.DataFrame(rows)
print("\nBẢNG 2: HYPERPARAMETER SENSITIVITY")
print(t2.to_string(index=False, float_format=ff))
t2.to_csv("Table_2_Hyperparameter_Sensitivity.csv", index=False)

# Bảng 3: chia ngẫu nhiên vs chia theo domain (đo mức rò rỉ)
if has_groups:
    print("\n[5.4] So sánh chia NGẪU NHIÊN vs chia THEO DOMAIN (XGBoost, cùng tập đặc trưng X*)...")
    r_tr, r_te = train_test_split(np.arange(len(X_all)), test_size=0.30, stratify=y_all, random_state=SEED)
    xr = fit_xgb(X_all.iloc[r_tr][selected_features], y_all[r_tr])
    m_rand = metrics(y_all[r_te], proba(xr, X_all.iloc[r_te][selected_features]))
    m_grp = metrics(y_test, P_xgb)
    t3 = pd.DataFrame([{'Split Strategy': 'Random split (optimistic)', **m_rand},
                       {'Split Strategy': 'Domain-grouped split (realistic)', **m_grp}])
    print("\nBẢNG 3: ẢNH HƯỞNG CỦA CÁCH CHIA DỮ LIỆU")
    print(t3.to_string(index=False, float_format=ff))
    t3.to_csv("Table_3_Random_vs_Group_Split.csv", index=False)

# Biểu đồ
cm = confusion_matrix(y_test, y_pred_ens)
cmp_ = cm / cm.sum(axis=1)[:, None] * 100
ann = np.array([[f"{n}\n{cm[i, j]:,d}\n({cmp_[i, j]:.2f}%)" for j, n in enumerate(r)]
                for i, r in enumerate([['TN', 'FP'], ['FN', 'TP']])])
plt.figure(figsize=(7, 5.8))
sns.heatmap(cm, annot=ann, fmt='', cmap='Blues', xticklabels=['Legitimate (0)', 'Phishing (1)'],
            yticklabels=['Legitimate (0)', 'Phishing (1)'], annot_kws={"size": 12, "weight": "bold"},
            linewidths=1.5, linecolor='black')
acc_e = accuracy_score(y_test, y_pred_ens) * 100
plt.title(f"Figure 4: Confusion Matrix of Proposed Weighted Ensemble\n"
          f"(W={fmt_w(W_opt)} | Test Accuracy={acc_e:.2f}%)", fontweight='bold', pad=14)
plt.xlabel("Predicted Label", fontweight='bold'); plt.ylabel("Actual Label", fontweight='bold')
plt.tight_layout(); plt.savefig("Figure_4_Confusion_Matrix_Ensemble.png", dpi=300, bbox_inches='tight'); plt.close()

plt.figure(figsize=(8.5, 6.5))
for name, p, col, ls, lw in [("Standalone SVM", P_svm, "#1f77b4", "--", 1.8), ("Standalone RF", P_rf, "#2ca02c", "-.", 1.8),
                             ("Standalone XGBoost", P_xgb, "#ff7f0e", ":", 2.0),
                             ("Proposed Ensemble (SVM+RF+XGBoost)", P_ens, "#d62728", "-", 2.6)]:
    f, t, _ = roc_curve(y_test, p)
    plt.plot(f, t, color=col, linestyle=ls, linewidth=lw, label=f"{name} (AUC = {auc(f, t):.4f})")
plt.plot([0, 1], [0, 1], 'gray', linestyle='--', linewidth=1.2, label='Random Guess (AUC = 0.5000)')
plt.xlim([-0.01, 1.0]); plt.ylim([0.0, 1.02])
plt.xlabel("False Positive Rate (FPR)", fontweight='bold'); plt.ylabel("True Positive Rate (TPR)", fontweight='bold')
plt.title("Figure 5: ROC Curves Comparison", fontweight='bold', pad=12)
plt.legend(loc="lower right", fontsize=10.5); plt.grid(True, linestyle='--', alpha=0.6); plt.tight_layout()
plt.savefig("Figure_5_ROC_AUC_Comparison.png", dpi=300, bbox_inches='tight'); plt.close()
print("\n[+] Đã lưu Figure 4, Figure 5.\nHOÀN TẤT.")
