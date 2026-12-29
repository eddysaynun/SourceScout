"""Offline checks for the three catalog formats."""
import unittest
from sync_catalogs import parse


class CatalogTest(unittest.TestCase):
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
