import ast
import asyncio
import datetime
import os
import tempfile
import types
import unittest
from pathlib import Path


SOURCE = Path(__file__).parents[1] / "vendor" / "bilibili-mcp" / "mcp_server.py"


def load_functions():
    tree = ast.parse(SOURCE.read_text(encoding="utf-8"), filename=str(SOURCE))
    names = {"_transcribe_run", "_job_note", "_job_bvid"}
    body = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in names]
    assert {node.name for node in body} == names
    return ast.Module(body=body, type_ignores=[])


FUNCTIONS = compile(load_functions(), str(SOURCE), "exec")


class FakeProcess:
    def __init__(self, running=True):
        self.pid = 4242
        self.returncode = None if running else 0
        self.running = running

    def poll(self):
        return None if self.running else self.returncode

    def kill(self):
        self.running = False
        self.returncode = -9


class TranscribePersistenceTest(unittest.IsolatedAsyncioTestCase):
    def namespace(self, root, process):
        out = root / "tmp" / "BV1abcdefghij.txt"
        out.parent.mkdir(parents=True, exist_ok=True)
        popen_calls = []

        def popen(args, **kwargs):
            popen_calls.append((args, kwargs))
            return process

        subprocess = types.SimpleNamespace(
            Popen=popen,
            DEVNULL=-3,
            CREATE_NEW_PROCESS_GROUP=512,
            DETACHED_PROCESS=8,
        )
        namespace = {
            "asyncio": asyncio,
            "os": os,
            "json": __import__("json"),
            "subprocess": subprocess,
            "_dt": datetime,
            "_TRANSCRIBE_SEM": asyncio.Semaphore(1),
            "_TRANSCRIBE_TIMEOUT": 5,
            "_TRANSCRIBE_JOBS_DIR": root / "tmp" / "jobs",
            "_transcribe_paths": lambda bv: ("python", "asr.py", out),
            "_transcribe_read": lambda path: path.read_text(encoding="utf-8"),
            "_pid_alive": lambda pid: True,
        }
        exec(FUNCTIONS, namespace)
        return namespace, out, popen_calls

    async def test_cancelled_parent_keeps_live_child_pid(self):
        with tempfile.TemporaryDirectory() as tmp:
            process = FakeProcess(running=True)
            namespace, out, popen_calls = self.namespace(Path(tmp), process)
            task = asyncio.create_task(namespace["_transcribe_run"]("BV1abcdefghij"))
            running = out.parent / "BV1abcdefghij.running"
            while not running.exists() or running.read_text() != "4242":
                await asyncio.sleep(0.01)
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass
            self.assertEqual(running.read_text(), "4242")
            if os.name == "nt":
                self.assertEqual(popen_calls[0][1]["creationflags"], 520)
            else:
                self.assertTrue(popen_calls[0][1]["start_new_session"])

    async def test_finished_child_cleans_pid(self):
        with tempfile.TemporaryDirectory() as tmp:
            process = FakeProcess(running=False)
            namespace, out, _ = self.namespace(Path(tmp), process)
            await namespace["_transcribe_run"]("BV1abcdefghij")
            self.assertFalse((out.parent / "BV1abcdefghij.running").exists())

    async def test_existing_result_skips_process(self):
        with tempfile.TemporaryDirectory() as tmp:
            process = FakeProcess()
            namespace, out, popen_calls = self.namespace(Path(tmp), process)
            out.write_text("已有转写", encoding="utf-8")
            result = await namespace["_transcribe_run"]("BV1abcdefghij")
            self.assertEqual(result, "已有转写")
            self.assertEqual(popen_calls, [])

    def test_job_mapping_survives_namespace_reload(self):
        with tempfile.TemporaryDirectory() as tmp:
            namespace, _, _ = self.namespace(Path(tmp), FakeProcess())
            namespace["_job_note"]("tj-test", "BV1abcdefghij")
            reloaded, _, _ = self.namespace(Path(tmp), FakeProcess())
            self.assertEqual(reloaded["_job_bvid"]("tj-test"), "BV1abcdefghij")


if __name__ == "__main__":
    unittest.main()
