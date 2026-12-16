# -*- coding: utf-8 -*-
"""Tạo danh sách trắng domain phổ biến (Tranco) để đo đánh đổi trên tập test.
Quy tắc khớp (giống hệt allowlist.js cũ): host == D hoặc host kết thúc bằng '.' + D.
Loại D nếu có URL phishing (train+val) có host khớp D -> loại tự động các nền tảng hosting dùng chung
(blogspot, weebly, web.app, ...). Tập test không được dùng để chọn danh sách.
Bản cuối không đóng gói allowlist: hard bypass bỏ sót 181 URL phishing nhưng chỉ tránh 9 báo nhầm.
"""
import argparse
import json
import re

import numpy as np
import pandas as pd

from export_onnx import DEFAULT_CACHE, DEFAULT_DATA, HOST_RE, load_data, make_split

# Nền tảng cho phép bất kỳ ai tạo subdomain/đường dẫn: luôn loại dù dữ liệu chưa thấy phishing.
SHARED_HOSTING = {
    "github.io", "githubusercontent.com", "gitlab.io", "blogspot.com", "wordpress.com", "weebly.com",
    "wixsite.com", "wix.com", "web.app", "firebaseapp.com", "vercel.app", "netlify.app", "herokuapp.com",
    "pages.dev", "workers.dev", "azurewebsites.net", "cloudfront.net", "amazonaws.com", "s3.amazonaws.com",
    "appspot.com", "googleusercontent.com", "sites.google.com", "docs.google.com", "forms.gle",
    "typeform.com", "notion.site", "carrd.co", "webflow.io", "framer.app", "glitch.me", "repl.co",
    "ngrok.io", "ngrok-free.app", "000webhostapp.com", "duckdns.org", "no-ip.com", "bit.ly", "tinyurl.com",
    "t.co", "goo.gl", "ow.ly", "cutt.ly", "r2.dev", "myshopify.com", "squarespace.com", "godaddysites.com",
    "yolasite.com", "jimdofree.com", "strikingly.com", "mailchimpsites.com", "canva.site", "page.link",
    "dropbox.com", "drive.google.com", "onedrive.live.com", "sharepoint.com", "box.com", "mediafire.com",
}


def host_of(u):
    m = HOST_RE.match(u)
    return (m.group(1) if m else u).lower().rstrip(".")


def matches(host, dom):
    return host == dom or host.endswith("." + dom)


def covered(hosts, allow):
    """Mảng bool: host có thuộc danh sách trắng (duyệt các hậu tố)."""
    out = np.zeros(len(hosts), bool)
    for i, h in enumerate(hosts):
        labels = h.split(".")
        out[i] = any(".".join(labels[j:]) in allow for j in range(len(labels) - 1))
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default=DEFAULT_DATA)
    ap.add_argument("--cache", default=DEFAULT_CACHE)
    ap.add_argument("--tranco", default="top-1m.csv")
    ap.add_argument("--top", type=int, default=20000)
    ap.add_argument("--out", default="outputs_export/allowlist.txt")
    args = ap.parse_args()

    _, y, _, U, dates, split = load_data(args.data, args.cache)
    tr, va, te = make_split(dates, split)
    hosts = np.array([host_of(u) for u in U])
    tranco = pd.read_csv(args.tranco, header=None, names=["rank", "dom"])["dom"].str.lower().tolist()

    fit_idx = np.concatenate([tr, va])
    phish_hosts = set(hosts[fit_idx][y[fit_idx] == 1])
    # tập hậu tố của mọi host phishing đã thấy
    phish_suffix = set()
    for h in phish_hosts:
        L = h.split(".")
        for j in range(len(L) - 1):
            phish_suffix.add(".".join(L[j:]))

    for top in sorted({5000, 20000, 50000, args.top}):
        cand = [d for d in tranco[:top] if d not in SHARED_HOSTING and d not in phish_suffix
                and not any(d.endswith("." + s) for s in SHARED_HOSTING)]
        allow = set(cand)
        cv = covered(hosts[te], allow)
        yt = y[te]
        print(f"top={top:6d} giữ {len(allow):6d} domain | test: benign được miễn {cv[yt==0].mean()*100:5.2f}% | "
              f"phishing bị lọt {cv[yt==1].sum()}/{(yt==1).sum()} ({cv[yt==1].mean()*100:.3f}%)")
        if top == args.top:
            final = sorted(allow)
    with open(args.out, "w", encoding="utf-8") as f:
        f.write("\n".join(final) + "\n")
    print(f"Đã ghi {len(final)} domain -> {args.out}")
