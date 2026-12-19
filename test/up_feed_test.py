import ast
import asyncio
import json
import re
import time
import types
import unittest
from pathlib import Path


SOURCE = Path(__file__).parents[1] / "vendor" / "bilibili-mcp" / "mcp_server.py"


def load_up_feed():
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"), filename=str(SOURCE))
    node = next(node for node in tree.body if isinstance(node, ast.AsyncFunctionDef) and node.name == "bili_up_feed")
    module = ast.Module(body=[node], type_ignores=[])
    return compile(module, str(SOURCE), "exec")


UP_FEED = load_up_feed()


class UpFeedTest(unittest.IsolatedAsyncioTestCase):
    async def test_exact_name_recent_videos_and_early_stop(self):
        now = time.time()
        page_calls = []

        async def search_by_type(name, search_type, page):
            return {"result": [{"uname": "别的 UP", "mid": 1}, {"uname": "精确昵称", "mid": 42}]}

        class FakeUser:
            def __init__(self, uid, credential):
                self.uid = uid

            async def get_videos(self, pn, ps, order):
                page_calls.append(pn)
                return {"list": {"vlist": [
                    {"bvid": "BV1abcdefghi", "title": "新片", "author": "精确昵称",
                     "created": int(now - 100), "length": "03:20", "play": 10, "comment": 2},
                    {"bvid": "BV1aaaaaaaab", "title": "旧片", "author": "精确昵称",
                     "created": int(now - 10 * 86400), "length": "01:00"},
                ]}}

        namespace = {
            "get_cred": lambda: object(),
            "re": re,
            "json": json,
            "time": time,
            "search": types.SimpleNamespace(search_by_type=search_by_type, SearchObjectType=types.SimpleNamespace(USER="user")),
            "user": types.SimpleNamespace(User=FakeUser, VideoOrder=types.SimpleNamespace(PUBDATE="pubdate")),
            "tool": lambda: lambda fn: fn,
        }
        async def no_throttle():
            return None
        namespace["_throttle"] = no_throttle
        exec(UP_FEED, namespace)
        result = json.loads(await namespace["bili_up_feed"]("精确昵称", days=7))
        self.assertTrue(result["ok"])
        self.assertEqual(result["count"], 1)
        self.assertEqual(result["videos"][0]["title"], "新片")
        self.assertEqual(result["videos"][0]["duration"], 200)
        self.assertEqual(result["ups"], [{"up": "精确昵称", "uid": 42}])
        self.assertEqual(page_calls, [1])

        overflow = json.loads(await namespace["bili_up_feed"]("\n".join(str(i) for i in range(1, 14))))
        self.assertEqual(overflow["skipped"], ["13"])

    async def test_empty_pool_is_rejected_before_any_request(self):
        namespace = {
            "get_cred": lambda: object(), "re": re, "json": json, "time": time,
            "tool": lambda: lambda fn: fn,
        }
        exec(UP_FEED, namespace)
        result = json.loads(await namespace["bili_up_feed"](" \n "))
        self.assertFalse(result["ok"])
        self.assertIn("没有给 UP 名单", result["error"])


if __name__ == "__main__":
    unittest.main()
