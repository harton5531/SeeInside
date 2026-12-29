"""Run with python3 engine/checks/check_release.py episodes/<episode> (FFmpeg + ffprobe)."""

import argparse
import json
import math
import re
import subprocess
import unicodedata
from pathlib import Path


def run(*args):
    proc = subprocess.run(args, capture_output=True, text=True)
    if proc.returncode:
        raise RuntimeError(proc.stderr.strip()[-1500:] or f"{args[0]} failed")
    return proc


def probe(path, *args):
    return json.loads(run("ffprobe", "-v", "error", "-of", "json", *args, path).stdout)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def plain(text):
    return "".join(c for c in text if not c.isspace() and not unicodedata.category(c).startswith("P"))


def balanced(text):
    pairs = {"“": "”", "‘": "’", "「": "」", "『": "』"}
    stack = []
    for c in text:
        if c in pairs:
            stack.append(pairs[c])
        elif c in pairs.values() and (not stack or stack.pop() != c):
            return False
    return not stack


def milliseconds(stamp):
    if not re.fullmatch(r"\d{2}:[0-5]\d:[0-5]\d,\d{3}", stamp):
        raise ValueError(f"Bad SRT time {stamp!r}")
    h, m, s, ms = map(int, re.split("[:,]", stamp))
    return ((h * 60 + m) * 60 + s) * 1000 + ms


class Release:
    def __init__(self, episode):
        self.episode = episode
        self.audio = episode / "04_audio"
        self.out = episode / "05_render"
        self.video = self.out / "draft.mp4"
        self.metrics = {}
        self.errors = []

    def check(self, condition, message):
        if not condition:
            self.errors.append(message)

    def streams(self):
        streams = probe(self.video, "-show_streams")["streams"]
        v, = [s for s in streams if s["codec_type"] == "video"]
        a, = [s for s in streams if s["codec_type"] == "audio"]
        for name, stream, expected in [
            ("video", v, dict(codec_name="h264", width=1080, height=1920, pix_fmt="yuv420p",
                              avg_frame_rate="30/1", color_space="bt709", color_primaries="bt709",
                              color_transfer="bt709", color_range="tv")),
            ("audio", a, dict(codec_name="aac", sample_rate="48000", channels=2)),
        ]:
            fields = [*expected, "duration", "start_time", "time_base", "nb_frames", "profile", "level"]
            self.metrics[name] = {k: stream.get(k) for k in fields if k in stream}
            for key, wanted in expected.items():
                self.check(stream.get(key) == wanted,
                           f"{name}.{key} is {stream.get(key)!r}, expected {wanted!r}")
        duration = float(v["duration"])
        delta = abs(duration - float(a["duration"]))
        self.metrics["av_duration_delta_s"] = round(delta, 6)
        self.check(58 <= duration <= 75, f"Video duration {duration} s outside 58–75 s")
        self.check(round(delta, 6) < 0.06, f"A/V duration difference {delta:.6f} s")

    def presentation(self):
        timeline = read_json(self.audio / "timestamps.json")
        expected = timeline["total_frames"]
        # H.264 packets may contain reordered B-frames. Read decoded PTS in display
        # order without sorting so backwards timestamps and gaps remain visible.
        frames = probe(self.video, "-select_streams", "v:0", "-show_frames",
                       "-show_entries", "frame=pts_time")["frames"]
        times = [float(f["pts_time"]) for f in frames]
        packets = probe(self.video, "-select_streams", "a:0", "-show_packets",
                        "-show_entries", "packet=pts")["packets"]
        audio = [int(p["pts"]) for p in packets]
        worst = max(abs(t - i / 30) for i, t in enumerate(times))
        metrics = self.metrics["presentation"] = {
            "expected_frames": expected, "decoded_frames": len(times),
            "first_pts_s": times[0], "last_pts_s": times[-1], "max_error_s": round(worst, 7),
            "video_monotonic": all(a < b for a, b in zip(times, times[1:])),
            "audio_monotonic": bool(audio) and all(a < b for a, b in zip(audio, audio[1:])),
        }
        self.check(timeline["fps"] == 30 and abs(expected / 30 - timeline["total_duration"]) < .0001,
                   "Inconsistent frame count, fps or duration in timestamps.json")
        self.check(len(times) == expected, f"Decoded {len(times)} frames, expected {expected}")
        self.check(metrics["video_monotonic"] and metrics["audio_monotonic"], "Non-monotonic PTS")
        self.check(worst < .0005, f"30 fps presentation drift {worst:.6f} s")

    def loudness(self):
        log = run("ffmpeg", "-nostdin", "-hide_banner", "-i", self.video, "-map", "0:a:0",
                  "-af", "loudnorm=print_format=json", "-f", "null", "-").stderr
        match = re.search(r'\{[^{}]*"input_i"[^{}]*\}', log)
        if match is None:
            raise ValueError("No measurements from loudnorm")
        data = json.loads(match[0])
        lufs, peak = float(data["input_i"]), float(data["input_tp"])
        self.metrics["loudness"] = {k: float(v) if math.isfinite(float(v)) else v
                                    for k, v in data.items() if k.startswith("input_")}
        self.check(-16.8 <= lufs <= -15.2, f"Integrated loudness {lufs} LUFS outside range")
        self.check(math.isfinite(peak) and peak <= -1.5, f"True peak {peak} dBTP outside range")

    def decode(self):
        self.metrics["full_decode"] = False
        run("ffmpeg", "-nostdin", "-v", "error", "-xerror", "-i", self.video,
            "-map", "0:v", "-map", "0:a", "-f", "null", "-")
        self.metrics["full_decode"] = True

    def subtitles(self):
        timeline = read_json(self.audio / "timestamps.json")
        shots = {s["id"]: s for s in timeline["sentences"]}
        story = read_json(self.episode / "03_storyboard.json")["sentences"]
        # The approved captions deliberately condense the spoken narration.
        expected = [(shots[s["id"]], line) for s in story for line in (s.get("caption_lines") or [s["text"]])]
        srt = (self.audio / "subtitles.srt").read_text(encoding="utf-8-sig").strip()
        cues = re.split(r"\n[ \t]*\n+", srt) if srt else []
        stats = self.metrics["subtitles"] = {
            "cues": len(cues), "expected_cues": len(expected), "max_cjk_per_line": 0,
            "mismatched_cues": [], "unbalanced_quotes": [], "invalid_times": [],
        }
        self.check(len(cues) == len(expected) > 0, f"Found {len(cues)} cues, expected {len(expected)}")
        last = 0
        for n, block in enumerate(cues, 1):
            number, span, text = block.split("\n", 2)
            start, end = map(milliseconds, span.split(" --> "))
            self.check(number == str(n) and text.strip(), f"Invalid cue #{n}")
            valid = last <= start < end <= round(timeline["total_duration"] * 1000)
            if n <= len(expected):
                shot, line = expected[n - 1]
                valid = valid and shot["start"] * 1000 - 1 <= start and end <= shot["end"] * 1000 + 1
                if plain(line) != plain(text):
                    stats["mismatched_cues"].append(n)
            if not valid:
                stats["invalid_times"].append(n)
            if not balanced(text):
                stats["unbalanced_quotes"].append(n)
            for line in text.splitlines():
                count = len(re.findall(r"[\u3400-\u9fff\uf900-\ufaff\U00020000-\U000323af]", line))
                stats["max_cjk_per_line"] = max(stats["max_cjk_per_line"], count)
                self.check(count <= 18, f"Cue #{n} exceeds 18 CJK characters on one line")
            last = end
        for key in ("invalid_times", "mismatched_cues", "unbalanced_quotes"):
            self.check(not stats[key], f"Subtitle {key} {stats[key]}")

    def png(self, name, size):
        stream, = probe(self.out / name, "-count_frames", "-show_streams")["streams"]
        actual = stream["width"], stream["height"]
        self.metrics[name] = {"size": actual}
        self.check(stream["codec_name"] == "png" and actual == size and stream.get("nb_read_frames") == "1",
                   f"Expected one {size} PNG at {name}, got {actual}")

    def cover(self):
        self.png("cover_3x4.png", (1080, 1440))

    def sheets(self):
        timeline = read_json(self.audio / "timestamps.json")
        last = timeline["total_frames"] - 1
        frames = [round(last * i / 35) for i in range(36)]
        shots = {s.get("visual_directive", {}).get("scene"): s for s in timeline["sentences"]}
        review = [0]
        for scene, progress, fallback in [("naive_single_pin", .94, .14), ("wrong_key_too_high", .82, .63),
                                          ("plug_rotate_unlock", .85, .80)]:
            shot = shots.get(scene)
            review.append(round((shot["start"] + shot["duration"] * progress) * 30)
                          if shot else round(last * fallback))

        def select(indices):
            return "select='" + "+".join(f"eq(n,{i})" for i in indices) + "'"

        # Apply the UI mask at native resolution, before tiling. Both sheets
        # sample exact frame indices from the same decode, including frame zero.
        graph = (
            "[0:v:0]split=2[c][s];"
            f"[c]{select(frames)},scale=270:480:flags=lanczos,format=rgb24,tile=6x6[contact];"
            f"[s]{select(review)},format=rgb24,"
            "drawbox=0:0:iw:230:red@0.35:fill,"
            "drawbox=916:881:iw-916:680:red@0.35:fill,"
            "drawbox=0:1561:iw:ih-1561:red@0.35:fill,tile=4x1[safe]"
        )
        run("ffmpeg", "-nostdin", "-y", "-v", "error", "-xerror", "-i", self.video,
            "-filter_complex", graph, "-map", "[contact]", "-frames:v", "1", self.out / "contact_sheet.png",
            "-map", "[safe]", "-frames:v", "1", self.out / "safe_zone_check.png")
        for name, size, indices in [("contact_sheet.png", (1620, 2880), frames),
                                    ("safe_zone_check.png", (4320, 1920), review)]:
            self.png(name, size)
            self.metrics[name]["frames"] = indices

    def verify(self):
        self.out.mkdir(parents=True, exist_ok=True)
        for test in (self.streams, self.presentation, self.loudness, self.decode,
                     self.subtitles, self.cover, self.sheets):
            try:
                test()
            except (OSError, ValueError, LookupError, TypeError, AttributeError, RuntimeError) as exc:
                self.errors.append(f"{test.__name__} failed: {exc}")
        report = dict(passed=not self.errors, metrics=self.metrics, errors=self.errors)
        data = json.dumps(report, indent=2, ensure_ascii=False)
        (self.out / "qa_report.json").write_text(data + "\n", encoding="utf-8")
        print(data)
        return int(bool(self.errors))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("episode", type=Path)
    raise SystemExit(Release(parser.parse_args().episode).verify())
