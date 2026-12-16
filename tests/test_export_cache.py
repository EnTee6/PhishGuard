"""python -I tests/test_export_cache.py — dữ liệu giả, không huấn luyện."""
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
# Chỉ nạp mã dự án được kiểm thử; chạy từ mọi working directory.
sys.path.insert(0, str(ROOT))
import export_onnx as export


class CacheTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.source = self.base / 'source.parquet'
        self.source.write_bytes(b'fake parquet source')
        self.cache = self.base / 'features.npz'
        self.ngram = self.base / 'ngrams.npz'
        self.df = pd.DataFrame({
            'url': ['https://one.example/', 'https://two.example/login'],
            'label': ['legit', 'phish'], 'date': ['2025-01-01', '2025-01-02'],
            'split': ['train', 'train'],
        })

    def load(self):
        with patch.object(export.pd, 'read_parquet', return_value=self.df):
            return export.load_data(self.source, self.cache)

    def test_valid_cache(self):
        first = self.load()
        with patch.object(export.pd, 'read_parquet', side_effect=AssertionError('cache should be used')):
            second = export.load_data(self.source, self.cache)
        for a, b in zip(first, second):
            np.testing.assert_array_equal(a, b)
        h = export.load_ngrams(first[3], self.ngram)
        self.assertEqual((h != export.load_ngrams(first[3], self.ngram)).nnz, 0)

    def test_changed_source(self):
        self.load()
        self.source.write_bytes(b'changed same-name source')
        with self.assertRaisesRegex(ValueError, 'cache mới'):
            self.load()

    def test_changed_version_and_feature_order(self):
        self.load()
        for obj, attr, value in [(export, 'PREPROCESS_VERSION', export.PREPROCESS_VERSION + 1),
                                  (export.ps, 'FEATURE_NAMES', list(reversed(export.ps.FEATURE_NAMES)))]:
            with patch.object(obj, attr, value), self.assertRaises(ValueError):
                self.load()

    def test_legacy_cache_not_overwritten(self):
        np.savez(self.cache, urls=np.array(['legacy'], dtype=object))
        original = self.cache.read_bytes()
        with self.assertRaisesRegex(ValueError, 'thiếu metadata'):
            self.load()
        self.assertEqual(original, self.cache.read_bytes())

    def test_ngram_order_and_settings(self):
        urls = self.load()[3]
        export.load_ngrams(urls, self.ngram)
        with self.assertRaises(ValueError):
            export.load_ngrams(urls[::-1], self.ngram)
        with patch.object(export, 'NGRAM_RANGE', (2, 6)), self.assertRaises(ValueError):
            export.load_ngrams(urls, self.ngram)
        Path(str(self.ngram) + '.json').unlink()
        with self.assertRaises(ValueError):
            export.load_ngrams(urls, self.ngram)

    def test_corrupt_artifact_rejected(self):
        self.load()
        self.cache.write_bytes(b'bad cache')
        with self.assertRaises(ValueError):
            self.load()

    def test_variable_length_urls_round_trip_without_pickle(self):
        long_url = 'https://long.example/' + 'đ' * 25_000
        self.df.loc[1, 'url'] = long_url
        first = self.load()
        second = self.load()
        np.testing.assert_array_equal(first[3], second[3])
        self.assertEqual(second[3][1], long_url)
        with np.load(self.cache, allow_pickle=False) as saved:
            self.assertTrue(all(not saved[name].dtype.hasobject for name in saved.files))
            self.assertLess(saved['urls_utf8'].nbytes, len(long_url) * 3)


if __name__ == '__main__':
    unittest.main()
