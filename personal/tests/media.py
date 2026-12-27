"""Measure quiet audio with real FFmpeg. All fixtures and processing stay local."""

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import meeting


class Research(unittest.TestCase):
    def test_web_evidence_requires_a_result_for_the_cited_document(self):
        from worker import cites_search_result

        sources = {"https://docs.example.org/help?id=7&hl=en"}
        self.assertTrue(
            cites_search_result(
                "[문서](https://docs.example.org/help?hl=ko&id=7#how)", sources
            )
        )
        for cited in (
            "https://docs.example.org/help?id=8",
            "https://docs.example.org.evil.invalid/help?id=7",
            "https://docs.example.org@evil.invalid/help?id=7",
            "https://docs.example.org/elsewhere?id=7",
            "https://[invalid/",
        ):
            self.assertFalse(cites_search_result(cited, sources))
        self.assertFalse(cites_search_result(next(iter(sources)), set()))


class Minutes(unittest.TestCase):
    def test_structured_analysis_with_progress_and_merge(self):
        import json

        calls = []
        progress = []

        class Analysis:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                pass

            def models(self):
                return [
                    {"id": meeting.MODEL, "inputModalities": ["text", "image", "audio"]}
                ]

            def summarize(self, inputs, model, instructions, schema):
                calls.append(schema)
                return json.dumps(
                    {
                        "summary": "일정",
                        "items": [
                            {
                                "kind": "decision",
                                "text": "다음 주 확정",
                                "previous": "",
                                "owner": "",
                                "due": "",
                                "sources": ["A1"],
                            }
                        ],
                        "research": ["행사장 대관 요금"],
                    }
                )

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            parts = []
            for i in range(2):
                file = f"piece{i:03d}.mp3"
                (root / file).write_bytes(b"audio-sample")
                parts.append(
                    {
                        "audio": file,
                        "start": i * 180,
                        "stop": 180 + i * 180,
                        "frames": [],
                    }
                )
            cache = {}

            def checkpoint(index, note=None):
                if note is not None:
                    cache[index] = note
                return cache.get(index)

            def interrupt(label):
                if label.endswith("2/2"):
                    raise OSError("interrupted")

            offered = []
            with self.assertRaises(OSError):
                meeting.run(root, parts, lambda _: Analysis(), interrupt, checkpoint)
            self.assertEqual(list(cache), [0])
            result = meeting.run(
                root,
                parts,
                lambda _: Analysis(),
                progress.append,
                checkpoint,
                offered.extend,
            )
        self.assertEqual(offered, ["행사장 대관 요금"])
        self.assertIn("다음 주 확정", result)
        self.assertEqual(calls, [meeting.MINUTES] * 3)
        self.assertEqual(
            progress, ["음성·화면 확인 1/2", "음성·화면 확인 2/2", "회의록 통합 중"]
        )

    def test_sources_and_missing_fields(self):
        item = {
            "kind": "task",
            "text": "우산 17개 준비",
            "previous": "13개",
            "owner": "민지",
            "due": "",
            "sources": ["A1", "fake"],
        }
        note = {
            "summary": "우산 수량을 조정했다.",
            "items": [item, dict(item, text="확인 안 된 일", sources=["fake"])],
        }
        text = meeting.render_minutes(note, {"A1": "음성 00:00:00–00:03:00"})
        self.assertEqual(
            [s for s in text.splitlines() if s.startswith("## ")],
            ["## 핵심 요약", "## 결정과 변경", "## 할 일", "## 확인할 점", "## 근거"],
        )
        self.assertIn("민지 · 13개 → 우산 17개 준비 · 기한 미정 〔1〕", text)
        self.assertNotIn("fake", text)
        self.assertIn("근거 확인 필요 · 확인 안 된 일", text)
        self.assertNotIn("확인 안 된 일", text.split("## 확인할 점")[0])

    def test_repeated_sources_and_proposals(self):
        item = {
            "kind": "open",
            "text": "다음 일정 협의",
            "previous": "",
            "owner": "",
            "due": "",
            "sources": ["F0"],
        }
        note = {
            "summary": "일정을 논의했다.",
            "items": [item, dict(item, text="다음 장소 협의")],
        }
        text = meeting.render_minutes(note, {"F0": "화면 00:00:00"})
        self.assertEqual(text.count("화면 00:00:00"), 1)
        self.assertIn("확정된 결정 없음", text)
        self.assertIn("확인된 할 일 없음", text)


class Meter(unittest.TestCase):
    def audio(self, root, signal):
        source = root / "test.wav"
        subprocess.run(
            [
                "ffmpeg",
                "-nostdin",
                "-loglevel",
                "error",
                "-f",
                "lavfi",
                "-i",
                signal,
                str(source),
            ],
            check=True,
        )
        return meeting.prepare(source, root, audio_only=True)

    def test_silent_needs_no_model(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            parts = self.audio(root, "anullsrc=r=16000:cl=mono:d=5")
            self.assertTrue(parts[0].get("quiet"))
            message = meeting.run(
                root, parts, lambda _: self.fail("unexpected model call")
            )
            self.assertIn("음량", message)
            inputs = meeting.material(None, [(0, root / "frame00001.jpg")])
            self.assertEqual(
                [item["type"] for item in inputs], ["text", "text", "localImage"]
            )

    def test_quiet_lead_in_does_not_hide_sound(self):
        with tempfile.TemporaryDirectory() as folder:
            parts = self.audio(
                Path(folder),
                "sine=frequency=600:duration=2:sample_rate=16000,adelay=181000",
            )
            self.assertEqual([bool(p.get("quiet")) for p in parts], [True, False])


if __name__ == "__main__":
    unittest.main()
