"""Offline checks for the three catalog formats."""
import unittest
import tempfile
from pathlib import Path
from unittest.mock import patch
import sync_catalogs
from books import bucket, partition, words
from sync_catalogs import parse, public_rows, upstream
from packages import SHARDS, add_package


class CatalogTest(unittest.TestCase):
    def test_public_book_shards(self):
        self.assertEqual(224, bucket("bronte"))
        self.assertEqual(492, bucket("charlotte"))
        self.assertEqual(["紅樓", "樓夢", "bronte"], list(words("紅樓夢 Brontë!")))
        row = {"Text#": "12", "Type": "Text", "Title": " Jane   Eyre ",
               "Authors": "Brontë, Charlotte, 1816-1855", "Language": "en"}
        shards, count = partition([
            row, row, dict(row, **{"Text#": "15", "Type": "Audio"}),
            dict(row, **{"Text#": "16", "Title": "紅樓夢", "Authors": "Anonymous", "Language": "zh"}),
        ])
        self.assertEqual(count, 2)
        for key in ("charlotte", "bronte", "jane", "eyre"):
            self.assertEqual([[12, "Jane Eyre", "Charlotte Brontë", "en"]], shards[bucket(key)][key])
        self.assertEqual([[16, "紅樓夢", "", "zh"]], shards[bucket("紅樓")]["紅樓"])

    def test_public_package_index(self):
        source = "https://github.com/owner/project/archive/refs/tags/v1.0.tar.gz"
        self.assertEqual("owner/project", upstream({"urls":{"stable":{"url":source}}}))
        for url in [source.replace("github.com", "github.com.example.org"),
                    "https://github.com/owner/repo?secret=private", "https://x@github.com/name/repo",
                    "https://github.com/name/repo/path/to/file", "http://github.com/name/repo"]:
            self.assertIsNone(upstream({"url":url}))
        projects = {}
        rows = list(public_rows("formulae", '[{"name":"rg","homepage":"https://github.com/owner/project"}]', projects))
        self.assertEqual(rows, [("software","rg","https://formulae.brew.sh/formula/rg")])
        shards = [{} for _ in range(SHARDS)]
        record = {"title":"rg", "url":rows[0][2], "project":projects[rows[0][2]]}
        add_package(shards,"formula",record)
        for key in ["rg","owner/project","project"]:
            self.assertEqual(shards[bucket(key)%SHARDS][key],[["formula","rg","owner/project"]])
        self.assertIsNone(add_package(shards,"formula",dict(record,url="https://bad.example/file")))

    def test_slow_catalog_keeps_previous(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(sync_catalogs, "DEST", Path(tmp)):
            old = Path(tmp) / "casks.jsonl"
            old.write_text("previous")
            with patch("sync_catalogs.monotonic", side_effect=[0, 0, 91]), patch("sync_catalogs.urlopen") as call:
                call.return_value.__enter__.return_value.read1.return_value = b"partial"
                with self.assertRaises(TimeoutError):
                    sync_catalogs.refresh_public("casks")
            self.assertEqual(old.read_text(), "previous")

    def test_public(self):
        rows = list(public_rows("downloads", '[{"id":"a/b"},{"id":"b/c","private":true}]'))
        self.assertEqual(rows, [("model", "a/b", "https://huggingface.co/a/b")])
        rows = list(public_rows("gutenberg", '<a href="/ebooks/12">A &amp; B (111)</a>'))
        self.assertEqual(rows, [("book", "A & B", "https://www.gutenberg.org/ebooks/12")])
        self.assertEqual(list(public_rows("casks", '[{"token":"test","disabled":true}]')), [])
        rows = list(public_rows("papers", '[{"paper":{"id":"2301.12345"},"title":"A study"}]'))
        self.assertEqual(rows, [("paper", "A study", "https://arxiv.org/pdf/2301.12345")])

    def test_formats(self):
        url = "https://pan.baidu.com/s/example?pwd=test"
        for markup in (
            f"## Movie\n名称：Movie 4K\n描述：https://pan.quark.cn/s/other\n百度网盘：{url}",
            f"| Movie 4K | {url} | 2026 |",
            f'<tr><td>1</td><td>Movie 4K</td><td><a href="{url}">{url}</a></td></tr>',
        ):
            self.assertEqual(list(parse(markup)), [{"title": "Movie 4K", "url": url}])


if __name__ == "__main__":
    unittest.main()
