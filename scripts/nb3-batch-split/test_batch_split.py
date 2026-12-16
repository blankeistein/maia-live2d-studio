"""Unit tests for scripts/nb3-batch-split/batch_split.py (Issue #221)."""

import base64
import io
import json
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest
import unicodedata
import urllib.error
from unittest import mock

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import batch_split  # noqa: E402

HAS_IMAGING = batch_split.Image is not None and batch_split.np is not None
try:
    import cv2 as _cv2  # noqa: F401
except ModuleNotFoundError:
    HAS_CV2 = False
else:
    HAS_CV2 = True


def _png_b64(size=(16, 16), color=(255, 255, 255, 255)):
    im = batch_split.Image.new("RGBA", size, color)
    buf = io.BytesIO()
    im.save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _fg_png(size=(16, 16), color=(255, 255, 255, 255)):
    im = batch_split.Image.new("RGBA", size, (0, 0, 0, 0))
    im.putpixel((0, 0), color)
    return im


def _fg_png_b64(size=(16, 16), color=(255, 255, 255, 255)):
    buf = io.BytesIO()
    _fg_png(size=size, color=color).save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


class FakeResponse:
    def __init__(self, payload_dict):
        self._buf = io.BytesIO(json.dumps(payload_dict).encode("utf-8"))
        self.closed = False

    def read(self, *args):
        return self._buf.read(*args)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.closed = True
        return False


class CollectAndCliTests(unittest.TestCase):
    def test_cjk_and_unicode_filenames_do_not_collide(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            for fname in ("墨铃.png", "语核酱.png", "モーリン.png", "모링.png"):
                (root / fname).write_bytes(b"fake")
            items = batch_split.collect(root)
            names = [n for _, n in items]
            self.assertEqual(len(names), 4)
            self.assertEqual(len(set(names)), 4)
            self.assertEqual(set(names), {"墨铃", "语核酱", "モーリン", "모링"})

    def test_colliding_extensions_subpaths_and_punctuation_deduplicate(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            (root / "a").mkdir()
            for rel in (
                "foo.png",
                "foo.jpg",
                "foo-2.png",
                "a/b.png",
                "a-b.png",
                "!!!.png",
                "@@@.png",
            ):
                (root / rel).write_bytes(b"fake")
            items = batch_split.collect(root)
            names = [n for _, n in items]
            self.assertEqual(len(names), 7)
            self.assertEqual(len(set(names)), 7)
            self.assertIn("image", names)
            self.assertIn("image-2", names)

    def test_sanitize_names_that_windows_cannot_create(self):
        for stem, expected in (("???", "image"), ("CON", "_con"), ("CON.v1", "_con.v1")):
            with self.subTest(stem=stem):
                self.assertEqual(batch_split.sanitize_name([stem]), expected)

    def test_collect_skips_nested_out_root_on_reruns(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            (root / "hero.png").write_bytes(b"fake")
            out_dir = root / "out" / "split"
            (out_dir / "hero" / "raw" / "p1_body").mkdir(parents=True)
            (out_dir / "hero" / "parts").mkdir(parents=True)
            (out_dir / "hero" / "raw" / "p1_body" / "layer_0.png").write_bytes(b"fake")
            (out_dir / "hero" / "parts" / "00_background.png").write_bytes(b"fake")
            (out_dir / "hero" / "compare.jpg").write_bytes(b"fake")

            items = batch_split.collect(root, out_root=out_dir)
            self.assertEqual([n for _, n in items], ["hero"])

    def test_collect_keeps_inputs_when_chars_is_inside_out_root(self):
        with tempfile.TemporaryDirectory() as td:
            out_root = pathlib.Path(td)
            chars = out_root / "inputs"
            chars.mkdir()
            (chars / "alice.png").write_bytes(b"fake")
            items = batch_split.collect(chars, out_root=out_root)
            self.assertEqual([n for _, n in items], ["alice"])

    def test_collect_ignores_empty_exclude_tokens_and_handles_nfd(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            nfd = unicodedata.normalize("NFD", "café.png")
            (root / nfd).write_bytes(b"fake")
            (root / "hero_turnaround.png").write_bytes(b"fake")

            items = batch_split.collect(root, exclude=("turnaround", "", "   "))
            self.assertEqual([n for _, n in items], ["café"])

    def test_parse_args_flags_ordering_and_normalization(self):
        args = batch_split.parse_args(
            ["--workers", "4", "chars", "out", "--only", "MyChar, 墨铃 ", "--exclude", "turnaround,"]
        )
        self.assertEqual(args.chars, pathlib.Path("chars"))
        self.assertEqual(args.out_root, pathlib.Path("out"))
        self.assertEqual(args.workers, 4)
        self.assertEqual(args.only, {"mychar", "墨铃"})
        self.assertEqual(args.exclude, ["turnaround"])

    def test_parse_args_empty_only_matches_nothing_and_empty_exclude_skips_nothing(self):
        args = batch_split.parse_args(["chars", "out", "--only", "", "--exclude", ""])
        self.assertEqual(args.only, set())
        self.assertEqual(args.exclude, [])

    def test_parse_args_rejects_non_positive_workers_and_missing_args(self):
        for bad_argv in ([], ["only_one"], ["chars", "out", "--workers", "0"], ["chars", "out", "--workers", "-2"]):
            with self.assertRaises(SystemExit) as ctx:
                with mock.patch("sys.stderr", new_callable=io.StringIO):
                    batch_split.parse_args(bad_argv)
            self.assertEqual(ctx.exception.code, 2, f"Expected exit 2 for {bad_argv}")

    def test_cli_help_exits_cleanly_zero(self):
        proc = subprocess.run(
            [sys.executable, "-B", str(SCRIPT_DIR / "batch_split.py"), "--help"],
            capture_output=True,
            text=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("--workers", proc.stdout)

    def test_pass_label_extracts_tag_from_sha256_dir_and_preserves_direct_tag(self):
        sha = "a" * 64
        self.assertEqual(batch_split._pass_label(pathlib.Path("out/hero/raw/p1_body") / sha), "p1_body")
        self.assertEqual(batch_split._pass_label(pathlib.Path("/tmp/test/p2_face")), "p2_face")
        self.assertEqual(batch_split._pass_label(pathlib.Path("/") / sha), sha)
        self.assertEqual(batch_split._pass_label(pathlib.Path(sha)), sha)


@unittest.skipUnless(HAS_IMAGING, "Pillow and NumPy are required for imaging tests")
class ApiCacheAndEdgeCaseTests(unittest.TestCase):
    def test_call_api_releases_semaphore_before_retry_sleep_and_closes_response(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p1_body"
            src = batch_split.Image.new("RGB", (8, 8), (120, 130, 140))
            sem = threading.Semaphore(1)
            ok_resp = FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _fg_png_b64()}]})
            calls = []

            def fake_urlopen(req, timeout=1200):
                calls.append(timeout)
                if len(calls) == 1:
                    raise urllib.error.HTTPError(
                        batch_split.URL, 429, "Too Many Requests", {}, io.BytesIO(b"rate limited")
                    )
                if len(calls) == 2:
                    raise TimeoutError("simulated timeout")
                return ok_resp

            sleep_checks = []

            def fake_sleep(seconds):
                acquired = sem.acquire(blocking=False)
                if acquired:
                    sem.release()
                sleep_checks.append((seconds, acquired))

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=fake_sleep):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")

            self.assertEqual(len(layers), 2)
            self.assertTrue(ok_resp.closed)
            self.assertEqual(sleep_checks, [(30, True), (40, True)])
            self.assertTrue((raw_dir / "layer_0.png").is_file())
            self.assertTrue((raw_dir / "layer_1.png").is_file())
            self.assertEqual(list(raw_dir.glob("*.tmp")), [])

    def test_call_api_retries_corrupt_payload_without_partial_cache_files(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p2_face"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            sem = threading.Semaphore(1)
            bad_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64()},
                    {"type": "image", "data": base64.b64encode(b"not-a-png").decode("ascii")},
                ]
            })
            good_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64(color=(10, 20, 30, 255))},
                    {"type": "image", "data": _fg_png_b64(color=(40, 50, 60, 255))},
                ]
            })
            resps = [bad_resp, good_resp]

            def fake_urlopen(req, timeout=1200):
                # On retry 2, no partial layer_0.png should have been committed from attempt 1
                if len(resps) == 1:
                    self.assertFalse((raw_dir / "layer_0.png").exists())
                return resps.pop(0)

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep"):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")

            self.assertEqual(len(layers), 2)
            self.assertEqual(layers[0].getpixel((0, 0)), (10, 20, 30, 255))
            self.assertEqual(layers[1].getpixel((0, 0)), (40, 50, 60, 255))

    def test_call_api_skips_sleep_after_final_failed_attempt(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p1_body"
            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            sleeps = []
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=TimeoutError("net down")), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=sleeps.append):
                with self.assertRaises(RuntimeError):
                    batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")
            # 5 attempts -> sleeps only between attempts (4 sleeps, not 5)
            self.assertEqual(sleeps, [20, 40, 60, 80])

    def test_main_runs_cjk_files_in_parallel_without_summary_collision(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            chars = root / "chars"
            out_root = root / "out"
            chars.mkdir()
            for fname in ("墨铃.png", "语核酱.png"):
                batch_split.Image.new("RGB", (8, 8), (10, 20, 30)).save(chars / fname)

            seen = []

            def fake_process(src_path, name, out_dir, sem, key):
                seen.append((src_path.name, name))
                return {"name": name, "restack_diff_character": 1.2, "seconds": 1}

            with mock.patch.dict("os.environ", {"GEMINI_API_KEY": "fake-key"}), \
                 mock.patch.object(batch_split, "process", side_effect=fake_process):
                batch_split.main([str(chars), str(out_root), "--workers", "2"])

            summary = json.loads((out_root / "summary.json").read_text(encoding="utf-8"))
            self.assertEqual({entry["name"] for entry in summary}, {"墨铃", "语核酱"})
            self.assertEqual(len(seen), 2)

    def test_call_api_cache_ignores_stray_files_slices_exact_indices_and_heals_corrupt_cache(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p3_hair"
            raw_dir.mkdir(parents=True)
            (raw_dir / "layer_tmp.png").write_bytes(b"stray non-numeric")
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(raw_dir / "layer_0.png")
            _fg_png((8, 8), (4, 5, 6, 255)).save(raw_dir / "layer_1.png")
            _fg_png((8, 8), (7, 8, 9, 255)).save(raw_dir / "layer_2.png")

            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=AssertionError("should use cache")):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")
            self.assertEqual(len(layers), 2)
            self.assertEqual(layers[1].getpixel((0, 0)), (4, 5, 6, 255))

            # Corrupt one cached file -> should purge stale siblings before refetching
            (raw_dir / "layer_1.png").write_bytes(b"truncated")
            ok_resp = FakeResponse({
                "usage": None,
                "outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _fg_png_b64()}],
            })

            def check_purged_then_respond(req, timeout=1200):
                self.assertFalse((raw_dir / "layer_0.png").exists())
                self.assertFalse((raw_dir / "layer_1.png").exists())
                return ok_resp

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=check_purged_then_respond):
                healed = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "test", sem, "fake-key")
            self.assertEqual(len(healed), 2)

    def test_call_api_retries_non_dict_json_payload(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p4_eyes"
            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            resps = [
                FakeResponse(None),
                FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}]}),
            ]
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=lambda *a, **k: resps.pop(0)), \
                 mock.patch.object(batch_split.time, "sleep"):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 1, "test", sem, "fake-key")
            self.assertEqual(len(layers), 1)

    def test_split_pass_retries_opaque_foreground_without_poisoning_cache(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            sem = threading.Semaphore(1)
            opaque_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64(color=(10, 20, 30, 255))},
                    {"type": "image", "data": _png_b64(color=(200, 100, 50, 255))},
                ]
            })
            valid_resp = FakeResponse({
                "outputs": [
                    {"type": "image", "data": _png_b64(color=(10, 20, 30, 255))},
                    {"type": "image", "data": _fg_png_b64(color=(40, 50, 60, 255))},
                ]
            })
            resps = [opaque_resp, valid_resp]
            sleep_checks = []

            def fake_sleep(seconds):
                acquired = sem.acquire(blocking=False)
                if acquired:
                    sem.release()
                sleep_checks.append((seconds, acquired))

            def fake_urlopen(req, timeout=1200):
                if len(resps) == 1:
                    # Attempt 1's opaque foreground must never have been committed to cache
                    self.assertEqual(list(raw_root.rglob("layer_*.png")), [])
                return resps.pop(0)

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=fake_sleep):
                layers = batch_split.split_pass(src, "p2_face", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertEqual(len(layers), 2)
            self.assertEqual(sleep_checks, [(20, True)])
            self.assertEqual(layers[1].getpixel((0, 0)), (40, 50, 60, 255))
            self.assertEqual(layers[1].getchannel("A").getextrema()[0], 0)

            # Subsequent call must hit the validated cache without touching the network
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=AssertionError("should use cache")):
                cached = batch_split.split_pass(src, "p2_face", "1:1", raw_root, 2, "hero", sem, "fake-key")
            self.assertEqual(cached[1].getpixel((0, 0)), (40, 50, 60, 255))

    def test_split_pass_leaves_no_cache_when_all_attempts_return_opaque_foreground(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            sem = threading.Semaphore(1)
            sleeps = []

            def fake_urlopen(req, timeout=1200):
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64()},
                        {"type": "image", "data": _png_b64(color=(255, 0, 0, 255))},
                    ]
                })

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=sleeps.append):
                with self.assertRaises(RuntimeError) as ctx:
                    batch_split.split_pass(src, "p1_body", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertIn("p1_body gave up", str(ctx.exception))
            self.assertEqual(sleeps, [20, 40, 60, 80])
            self.assertEqual(list(raw_root.rglob("layer_*.png")), [])

    def test_split_pass_heals_already_poisoned_opaque_foreground_cache(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            encoded = io.BytesIO()
            src.save(encoded, "PNG")
            folder = batch_split.request_dir(raw_root / "p3_hair", encoded.getvalue(), batch_split.PROMPTS["p3_hair"], "1:1", 2)
            folder.mkdir(parents=True)
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(folder / "layer_0.png")
            batch_split.Image.new("RGBA", (8, 8), (9, 9, 9, 255)).save(folder / "layer_1.png")

            sem = threading.Semaphore(1)

            def check_purged_then_respond(req, timeout=1200):
                self.assertFalse((folder / "layer_0.png").exists())
                self.assertFalse((folder / "layer_1.png").exists())
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64(color=(1, 2, 3, 255))},
                        {"type": "image", "data": _fg_png_b64(color=(8, 9, 10, 255))},
                    ]
                })

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=check_purged_then_respond):
                healed = batch_split.split_pass(src, "p3_hair", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertEqual(healed[1].getpixel((0, 0)), (8, 9, 10, 255))
            self.assertEqual(healed[1].getchannel("A").getextrema()[0], 0)

    def test_split_pass_offline_invalid_cache_preserves_files_and_reports_reason(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            encoded = io.BytesIO()
            src.save(encoded, "PNG")
            folder = batch_split.request_dir(raw_root / "p3_hair", encoded.getvalue(), batch_split.PROMPTS["p3_hair"], "1:1", 2)
            folder.mkdir(parents=True)
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(folder / "layer_0.png")
            # RGB PNG foreground (no alpha channel at all)
            batch_split.Image.new("RGB", (8, 8), (9, 9, 9)).save(folder / "layer_1.png")

            sem = threading.Semaphore(1)
            logs = []
            with mock.patch.object(batch_split, "log", side_effect=lambda name, msg: logs.append(msg)):
                with self.assertRaises(RuntimeError) as ctx:
                    batch_split.split_pass(src, "p3_hair", "1:1", raw_root, 2, "hero", sem, None)

            self.assertIn("p3_hair: cached layer invalid", str(ctx.exception))
            self.assertIn("GEMINI_API_KEY", str(ctx.exception))
            self.assertEqual(logs, [])
            self.assertTrue((folder / "layer_0.png").is_file())
            self.assertTrue((folder / "layer_1.png").is_file())

    def test_call_api_rejects_rgb_foreground_payload_and_retries(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p2_face" / ("c" * 64)
            src = batch_split.Image.new("RGB", (8, 8), (10, 20, 30))
            rgb_buf = io.BytesIO()
            batch_split.Image.new("RGB", (8, 8), (50, 60, 70)).save(rgb_buf, "PNG")
            rgb_b64 = base64.b64encode(rgb_buf.getvalue()).decode("ascii")
            resps = [
                FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": rgb_b64}]}),
                FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _fg_png_b64(color=(7, 8, 9, 255))}]}),
            ]
            sem = threading.Semaphore(1)
            sleeps = []
            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=lambda *a, **k: resps.pop(0)), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=sleeps.append):
                layers = batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "hero", sem, "fake-key")

            self.assertEqual(sleeps, [20])
            self.assertEqual(layers[1].getpixel((0, 0)), (7, 8, 9, 255))

    def test_call_api_backs_off_on_layer_count_mismatch_and_skips_final_sleep(self):
        with tempfile.TemporaryDirectory() as td:
            raw_dir = pathlib.Path(td) / "p4_eyes" / ("b" * 64)
            src = batch_split.Image.new("RGB", (8, 8), (0, 0, 0))
            sem = threading.Semaphore(1)
            sleep_checks = []
            logs = []

            def fake_sleep(seconds):
                acquired = sem.acquire(blocking=False)
                if acquired:
                    sem.release()
                sleep_checks.append((seconds, acquired))

            def fake_urlopen(req, timeout=1200):
                return FakeResponse({"status": "completed", "outputs": [{"type": "image", "data": _png_b64()}]})

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep", side_effect=fake_sleep), \
                 mock.patch.object(batch_split, "log", side_effect=lambda name, msg: logs.append(msg)):
                with self.assertRaises(RuntimeError) as ctx:
                    batch_split.call_api(src, "prompt", "1:1", raw_dir, 2, "hero", sem, "fake-key")

            self.assertEqual(sleep_checks, [(20, True), (40, True), (60, True), (80, True)])
            self.assertIn("p4_eyes gave up", str(ctx.exception))
            self.assertEqual(len(logs), 5)
            for idx, msg in enumerate(logs):
                self.assertIn("p4_eyes", msg)
                self.assertNotIn("b" * 64, msg)
                if idx < 4:
                    self.assertIn("retrying", msg)
                else:
                    self.assertIn("failed:", msg)
                    self.assertNotIn("retrying", msg)

    def test_split_pass_logs_pass_tag_instead_of_sha256_hash(self):
        with tempfile.TemporaryDirectory() as td:
            raw_root = pathlib.Path(td) / "raw"
            src = batch_split.Image.new("RGB", (8, 8), (15, 25, 35))
            encoded = io.BytesIO()
            src.save(encoded, "PNG")
            folder = batch_split.request_dir(raw_root / "p2_face", encoded.getvalue(), batch_split.PROMPTS["p2_face"], "1:1", 2)
            sha_name = folder.name
            # Seed a poisoned opaque cache so cache-invalid log is exercised too
            folder.mkdir(parents=True)
            batch_split.Image.new("RGBA", (8, 8), (1, 2, 3, 255)).save(folder / "layer_0.png")
            batch_split.Image.new("RGBA", (8, 8), (4, 5, 6, 255)).save(folder / "layer_1.png")

            sem = threading.Semaphore(1)
            logs = []
            calls = [0]

            def fake_urlopen(req, timeout=1200):
                calls[0] += 1
                if calls[0] == 1:
                    raise urllib.error.HTTPError(batch_split.URL, 503, "Unavailable", {}, io.BytesIO(b"busy"))
                if calls[0] == 2:
                    raise TimeoutError("transient timeout")
                if calls[0] == 3:
                    return FakeResponse(None)
                if calls[0] == 4:
                    return FakeResponse({"outputs": [{"type": "image", "data": _png_b64()}, {"type": "image", "data": _png_b64()}]})
                return FakeResponse({
                    "outputs": [
                        {"type": "image", "data": _png_b64()},
                        {"type": "image", "data": _fg_png_b64()},
                    ]
                })

            with mock.patch.object(batch_split.urllib.request, "urlopen", side_effect=fake_urlopen), \
                 mock.patch.object(batch_split.time, "sleep"), \
                 mock.patch.object(batch_split, "log", side_effect=lambda name, msg: logs.append(msg)):
                batch_split.split_pass(src, "p2_face", "1:1", raw_root, 2, "hero", sem, "fake-key")

            self.assertEqual(len(logs), 6)
            for msg in logs:
                self.assertIn("p2_face", msg)
                self.assertNotIn(sha_name, msg)

    def test_main_rejects_same_input_and_output_dir_and_preserves_summary_on_empty_match(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            chars = root / "chars"
            out_root = root / "out"
            chars.mkdir()
            out_root.mkdir()
            (chars / "alice.png").write_bytes(b"fake")
            summary_path = out_root / "summary.json"
            summary_path.write_text('[{"name": "existing"}]', encoding="utf-8")

            with self.assertRaises(SystemExit) as same_ctx:
                batch_split.main([str(chars), str(chars)])
            self.assertIn("same", str(same_ctx.exception.code).lower())

            with self.assertRaises(SystemExit) as file_ctx:
                batch_split.main([str(chars), str(summary_path)])
            self.assertIn("not a directory", str(file_ctx.exception.code).lower())

            # 0 matched items should return early without requiring GEMINI_API_KEY or wiping summary.json
            with mock.patch.dict("os.environ", {}, clear=True):
                batch_split.main([str(chars), str(out_root), "--only", "nonexistent"])
            self.assertEqual(summary_path.read_text(encoding="utf-8"), '[{"name": "existing"}]')

    def test_degenerate_crop_square_place_and_empty_magenta_sheet(self):
        with tempfile.TemporaryDirectory() as td:
            src = batch_split.Image.new("RGB", (32, 32), (100, 110, 120))
            crop, box = batch_split.crop_square(src, 16.0, 16.0, 0.0, 64, (0, 0, 0))
            self.assertEqual(crop.size, (64, 64))
            self.assertEqual(box[2], 1)

            placed = batch_split.place(batch_split.Image.new("RGBA", (16, 16), (255, 0, 0, 255)), (5, 5, 0), (32, 32))
            self.assertEqual(placed.size, (32, 32))

            sheet_path = pathlib.Path(td) / "contact.jpg"
            batch_split.magenta_sheet([], sheet_path)
            self.assertTrue(sheet_path.is_file())
            with batch_split.Image.open(sheet_path) as sheet_im:
                self.assertGreater(sheet_im.width, 0)
                self.assertGreater(sheet_im.height, 0)

    def test_process_handles_zero_span_eye_bbox_without_zerodivision(self):
        with tempfile.TemporaryDirectory() as td:
            root = pathlib.Path(td)
            src_path = root / "tiny.png"
            batch_split.Image.new("RGB", (64, 64), (200, 210, 220)).save(src_path)
            out_root = root / "out"

            def fake_call_api(img, prompt, aspect, raw_dir, n_layers, name, sem, key):
                return [batch_split.Image.new("RGBA", (64, 64), (0, 0, 0, 0)) for _ in range(n_layers)]

            def fake_register(layers, ref_img, name, tag, use_layer0):
                return layers, []

            bbox_seq = [
                (16.0, 8.0, 48.0, 32.0),  # head bbox
                (30.0, 20.0, 30.0, 20.0),  # 0-span degenerate eye bbox
            ]

            def fake_bbox(layer, lo=0.5, hi=99.5):
                return bbox_seq.pop(0) if bbox_seq else None

            with mock.patch.object(batch_split, "call_api", side_effect=fake_call_api), \
                 mock.patch.object(batch_split, "register_layers", side_effect=fake_register), \
                 mock.patch.object(batch_split, "robust_bbox", side_effect=fake_bbox):
                # The all-transparent eye-box fixture has no face or hair by design.
                status = batch_split.process(src_path, "tiny", out_root, threading.Semaphore(1), "fake-key", rear_required=False)

            self.assertEqual(status["eye_box"][2], 1)
            self.assertEqual(status["eye_width_px_in_input"], 0)
            self.assertTrue((out_root / "tiny" / "contact.jpg").is_file())
            self.assertTrue((out_root / "tiny" / "manifest.json").is_file())


@unittest.skipUnless(HAS_IMAGING and HAS_CV2, "OpenCV, Pillow, and NumPy are required for warp tests")
class RegistrationAndWarpTests(unittest.TestCase):
    def test_warp_rgba_resizes_cross_size_layer_before_applying_matrix(self):
        # Reference canvas is 120x120; layer is returned at half size (60x60) with a bright box at [10:20, 10:20]
        # -> in 120x120 coordinates the box is at [20:40, 20:40]. Shift by (+30, +20) -> expected at [50:70, 40:60].
        layer = batch_split.Image.new("RGBA", (60, 60), (0, 0, 0, 0))
        arr = batch_split.np.asarray(layer).copy()
        arr[10:20, 10:20] = (240, 80, 120, 255)
        layer = batch_split.Image.fromarray(arr, "RGBA")

        M = batch_split.np.array([[1.0, 0.0, 30.0], [0.0, 1.0, 20.0]], dtype=batch_split.np.float32)
        warped = batch_split.warp_rgba(layer, M, (120, 120))
        out = batch_split.np.asarray(warped)
        ys, xs = batch_split.np.nonzero(out[..., 3] > 200)
        self.assertGreater(len(xs), 0)
        self.assertAlmostEqual(float(xs.mean()), 59.5, delta=1.5)
        self.assertAlmostEqual(float(ys.mean()), 49.5, delta=1.5)

    def test_warp_rgba_premultiplied_prevents_dark_halos_on_transparent_edges(self):
        layer = batch_split.Image.new("RGBA", (64, 64), (0, 0, 0, 0))
        arr = batch_split.np.asarray(layer).copy()
        arr[16:48, 16:48] = (255, 255, 255, 255)
        layer = batch_split.Image.fromarray(arr, "RGBA")

        # Half-pixel translation forces interpolation along all 4 edges against transparent (0,0,0,0)
        M = batch_split.np.array([[1.0, 0.0, 0.5], [0.0, 1.0, 0.5]], dtype=batch_split.np.float32)
        warped = batch_split.warp_rgba(layer, M, (64, 64))
        out = batch_split.np.asarray(warped)
        edge_mask = (out[..., 3] >= 16) & (out[..., 3] <= 240)
        self.assertTrue(edge_mask.any())
        edge_rgb_min = int(out[edge_mask, :3].min())
        self.assertGreaterEqual(edge_rgb_min, 250, f"Dark edge fringe detected: min RGB {edge_rgb_min}")
        transparent_mask = out[..., 3] == 0
        self.assertTrue(transparent_mask.any())
        self.assertEqual(int(out[transparent_mask, :3].max()), 0)

    def test_register_layers_sift_aligns_half_resolution_shifted_layer(self):
        rng = batch_split.np.random.default_rng(42)
        # Build a rich high-contrast 256x256 pattern so SIFT finds abundant stable keypoints
        ref_arr = batch_split.np.zeros((256, 256, 3), dtype=batch_split.np.uint8)
        ref_arr[:, :] = (30, 35, 45)
        for _ in range(120):
            x = int(rng.integers(56, 184))
            y = int(rng.integers(56, 184))
            w = int(rng.integers(6, 18))
            h = int(rng.integers(6, 18))
            col = rng.integers(80, 255, size=3, dtype=batch_split.np.uint8)
            ref_arr[y:y + h, x:x + w] = col
        ref_img = batch_split.Image.fromarray(ref_arr, "RGB")
        layer0 = ref_img.convert("RGBA")

        # Create layer1 with the foreground shifted by (-24, -18) and returned at HALF resolution (128x128)
        shifted = batch_split.np.zeros((256, 256, 4), dtype=batch_split.np.uint8)
        shifted[38:182, 32:176, :3] = ref_arr[56:200, 56:200]
        shifted[38:182, 32:176, 3] = 255
        layer1_half = batch_split.Image.fromarray(shifted, "RGBA").resize((128, 128), batch_split.Image.LANCZOS)

        out_layers, report = batch_split.register_layers([layer0, layer1_half], ref_img, "test", "p1_body", use_layer0=False)
        self.assertEqual(report[0]["fix"], "match")
        aligned = batch_split.np.asarray(out_layers[1])
        self.assertEqual(aligned.shape[:2], (256, 256))
        ys, xs = batch_split.np.nonzero(aligned[..., 3] > 200)
        # Shifted foreground should be snapped back to [56:200, 56:200] -> center ~ (127.5, 127.5)
        self.assertAlmostEqual(float(xs.mean()), 127.5, delta=3.0)
        self.assertAlmostEqual(float(ys.mean()), 127.5, delta=3.0)


if __name__ == "__main__":
    unittest.main()
