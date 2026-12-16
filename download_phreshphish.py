# -*- coding: utf-8 -*-
"""Tải các cột nhẹ (sha256,url,label,target,date,lang) của PhreshPhish, bỏ qua cột html (~36 GB).
Dữ liệu: https://huggingface.co/datasets/phreshphish/phreshphish (CC BY 4.0)
Kết quả: phreshphish_urls.parquet"""
from concurrent.futures import ThreadPoolExecutor
import argparse

import pandas as pd
import pyarrow.parquet as pq
from huggingface_hub import HfFileSystem

COLS = ["sha256", "url", "label", "target", "date", "lang"]
REVISION = "dd3e82ce0bc80d30715e8bde350895e780a5416c"
REPOSITORY = "datasets/phreshphish/phreshphish"


def read(fs, path):
    for attempt in range(4):
        try:
            with fs.open(path, "rb") as f:
                df = pq.ParquetFile(f).read(columns=COLS).to_pandas()
            df["split"] = "train" if "/train-" in path else "test"
            return df
        except Exception as e:  # noqa
            err = e
    raise err


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default="phreshphish_urls.parquet")
    args = parser.parse_args()
    fs = HfFileSystem()
    files = sorted(fs.glob(f"{REPOSITORY}@{REVISION}/data/*.parquet"))
    if not files:
        parser.error(f"Không tìm thấy các shard ở revision {REVISION}.")
    with ThreadPoolExecutor(8) as ex:
        parts = list(ex.map(lambda path: read(fs, path), files))
    df = pd.concat(parts, ignore_index=True)
    df.to_parquet(args.out, index=False)
    print(df.shape)
    print(df.groupby(["split", "label"]).size())
    print(df["date"].min(), df["date"].max())


if __name__ == "__main__":
    main()
