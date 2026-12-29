"""Mix the sample-locked narration and procedural Foley after `node render.cjs events`."""
import json
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

HERE = Path(__file__).resolve().parent
AUDIO = HERE.parent / "04_audio"
SR = 48_000
TAU = 2 * np.pi
FFMPEG = ["ffmpeg", "-nostdin", "-hide_banner", "-nostats"]


def time_axis(seconds):
    return np.arange(round(seconds * SR)) / SR


def band(rng, n, lo, hi):
    """Unit-RMS noise through a smooth bandpass, for contact and friction."""
    freq = np.fft.rfftfreq(n, 1 / SR)
    rolloff = (1 - np.exp(-(freq / lo) ** 2)) * np.exp(-(freq / hi) ** 2)
    x = np.fft.irfft(np.fft.rfft(rng.standard_normal(n)) * rolloff, n=n)
    return x / np.std(x)


def ring(t, hz, decay, modes):
    """Coupled metal resonances. Each mode is (frequency ratio, weight, decay ratio)."""
    return sum(level * np.sin(TAU * hz * r * t) * np.exp(-t / (decay * d))
               for r, level, d in modes)


def impact(rng, hz, decay, heavy=False):
    t = time_axis(6 * decay)
    modes = [(1, 1, 1), (1.034, .28, .76), (2.73, .66, .52), (4.52, .47, .34)]
    sound = ring(t, hz, decay, modes)
    sound += .78 * band(rng, len(t), 1000, 8200) * np.exp(-t / .003)
    if heavy:
        # A heavy core hits the stop, then the fittings ring and bounce.
        sound += 2.9 * np.sin(TAU * (84 * t + 1.9 * (1 - np.exp(-t * 65)))) * np.exp(-t * 23)
        sound += 1.1 * band(rng, len(t), 180, 1650) * np.exp(-t * 43)
        for delay, gain in [(.018, .9), (.043, .53), (.078, .34), (.115, .19)]:
            i = round(delay * SR)
            rebound = impact(rng, rng.uniform(870, 1560), .025)
            sound[i:i + len(rebound)] += gain * rebound
    return sound


def glide(rng, duration, spin):
    t = time_axis(duration)
    u = t / duration
    speed = np.sin(np.pi * u)
    travel = .5 - .5 * np.cos(np.pi * u)
    # Friction follows velocity. Spaced ridges pass the contact point faster mid-stroke.
    ridges = (.5 + .5 * np.cos(TAU * travel * (37 if spin else 64))) ** 3
    sound = band(rng, len(t), 180, 1050 if spin else 3300)
    sound += (.13 + .63 * ridges) * band(rng, len(t), 1800, 5200)
    if spin:
        phase = TAU * np.cumsum(75 + 94 * speed) / SR
        sound += .9 * np.sin(phase) + .42 * np.sin(3.08 * phase)
    return speed ** .7 * sound


def synthesize(rng, event, span):
    """Return mono signal, peak amplitude and stereo pan."""
    kind = event["type"]
    if kind in ("pin_click", "pin_ramp", "pin_click_single"):
        chamber = event.get("chamber", 3)
        freq = [1220, 1510, 1330, 1650, 1410][chamber - 1] * rng.uniform(.984, 1.016)
        level = {"pin_click": .19, "pin_ramp": .075, "pin_click_single": .24}[kind]
        return impact(rng, freq, .033), level, (chamber - 3) * .15
    if kind in ("wire_slide", "key_slide", "key_withdraw", "plug_rotate"):
        level = {"wire_slide": .092, "key_slide": .116, "key_withdraw": .102, "plug_rotate": .15}[kind]
        return glide(rng, span, kind == "plug_rotate"), level, -.15
    if kind in ("torque_jam", "bolt_retract", "unlock_cheap", "key_stop"):
        hz, level = {"torque_jam": (345, .52), "bolt_retract": (237, .49),
                     "unlock_cheap": (567, .28), "key_stop": (429, .19)}[kind]
        return impact(rng, hz, .085, True), level, .18 if kind == "bolt_retract" else 0
    if kind in ("jam_alert_low", "jam_alert_high"):
        high = kind == "jam_alert_high"
        return impact(rng, 690 if high else 406, .09), .27, .24 if high else -.24
    if kind in ("laser_split", "xray_open"):
        laser = kind == "laser_split"
        t = time_axis(.54 if laser else .82)
        u = t / t[-1]
        sound = band(rng, len(t), 900 if laser else 125, 5800 if laser else 950)
        if laser:
            sound += 1.15 * np.sin(TAU * (2350 * t - 1640 * t ** 2))
        return sound * (1 - np.exp(-u * 50)) * (1 - u) ** 2, .19, 0
    if kind in ("shear_ignite", "closing_tone"):
        bright = kind == "shear_ignite"
        t = time_axis(2.7)
        modes = [(1, 1, 1), (2.002, .4, .7), (3, .29, .55), (4.009, .22, .29)]
        chime = ring(t, 784 if bright else 392, .46, modes)
        chime *= 1 - np.exp(-t / (.002 if bright else .03))
        return chime, .195 if bright else .105, 0
    if kind == "matrix_ticks":
        return impact(rng, rng.uniform(990, 1720), .017), .106, rng.uniform(-.32, .32)
    raise ValueError(f"Unknown Foley event {kind!r}")


def foley(events, sentences, n, rng):
    effects = np.zeros((n, 2))
    stops = {"wire_slide": "pin_click_single", "key_slide": "key_stop",
             "plug_rotate": "bolt_retract"}
    for i, event in enumerate(events):
        start, kind = event["time"], event["type"]
        offset = round(start * SR)
        if not 0 <= offset < n:
            raise ValueError(f"Event outside timeline: {event}")
        # Each sustained action ends with its physical impact. The old key
        # clears the slot silently, just before the matching key enters.
        span = None
        if kind in stops or kind == "key_withdraw":
            scene = next(s for s in sentences if s["start"] <= start < s["end"])
            if kind == "key_withdraw":
                end = scene["start"] + scene["duration"] * .21
            else:
                end = next((e["time"] for e in events[i + 1:]
                            if e["type"] == stops[kind] and e["time"] <= scene["end"]), None)
            if end is None or end <= start:
                raise ValueError(f"Missing end of motion for {event}")
            span = end - start
        x, level, pan = synthesize(rng, event, span)
        x[:24] *= np.linspace(0, 1, 24)
        x[-240:] *= np.linspace(1, 0, 240)
        x *= level / np.max(np.abs(x))
        count = min(n - offset, len(x))
        effects[offset:offset + count] += x[:count, None] * np.sqrt([1 - pan, 1 + pan])
    # Short, cross-fed early reflections keep the dry attacks localizable on headphones.
    for delay, gain in [(.013, .108), (.023, .063), (.041, .041)]:
        i = round(delay * SR)
        effects[i:] += effects[:-i, ::-1] * gain
    return effects


def atmosphere(voice):
    # Track 10 ms speech RMS, smoothing gain changes across syllables.
    hop = SR // 100
    power = np.add.reduceat(voice ** 2, np.arange(0, len(voice), hop)) / hop
    activity = np.clip((10 * np.log10(power + 1e-10) + 45) / 20, 0, 1)
    for i in range(1, len(activity)):
        rate = .32 if activity[i] > activity[i - 1] else .042
        activity[i] = activity[i - 1] + rate * (activity[i] - activity[i - 1])
    t = np.arange(len(voice)) / SR
    duck = 1 - .56 * np.interp(t + .025, np.arange(len(activity)) / 100, activity)
    envelope = np.clip(t / .35, 0, 1) * np.clip((t[-1] - t) / 1.55, 0, 1) * duck
    pulse = (.5 + .5 * np.sin(TAU * 1.13 * t)) ** 6
    base = (.015 + .022 * pulse) * np.sin(TAU * 65.4 * t)
    bed = np.empty((len(t), 2))
    for side in (0, 1):
        air = .009 * np.sin(TAU * (130.8 + .11 * side) * t + .47 * np.sin(t * .68))
        air += .005 * np.sin(TAU * 196.2 * t + side + .38 * np.sin(t * 1.2))
        bed[:, side] = envelope * (base + air)
    return bed


def limit_peaks(mix):
    """Stereo-linked 5 ms lookahead for loud coincidences before linear mastering."""
    hop = SR // 200
    points = np.arange(0, len(mix), hop)
    peaks = np.maximum.reduceat(np.max(np.abs(mix), axis=1), points)
    gain = np.minimum(1, .716 / np.maximum(peaks, 1e-8))
    gain[1:] = np.minimum(gain[1:], gain[:-1])
    for i in range(1, len(gain)):
        gain[i] = min(gain[i], gain[i - 1] + .09 * (1 - gain[i - 1]))
    mix *= np.interp(np.arange(len(mix)), points, gain)[:, None]


def master(mix):
    raw = mix.astype("<f4").tobytes()
    args = FFMPEG + ["-f", "f32le", "-ar", str(SR), "-ac", "2", "-i", "pipe:0", "-af"]
    target = "loudnorm=I=-16:LRA=9:TP=-2.2:print_format=json"

    def run(audio_filter, output):
        proc = subprocess.run(args + [audio_filter] + output, input=raw, stderr=subprocess.PIPE)
        log = proc.stderr.decode()
        if proc.returncode:
            raise RuntimeError(log)
        return json.loads(log[log.rindex("{"):log.rindex("}") + 1])

    stats = run(target, ["-f", "null", "-"])
    measured = "".join(f":measured_{k}={stats['input_' + k]}" for k in ("i", "lra", "tp", "thresh"))
    second = f"{target}{measured}:offset={stats['target_offset']}:linear=true"
    with TemporaryDirectory(dir=HERE) as tmp:
        wav = Path(tmp) / "master.wav"
        report = run(second, ["-ar", str(SR), "-ac", "2", "-c:a", "pcm_s24le", str(wav)])
        if (report["normalization_type"] != "linear" or abs(float(report["output_i"]) + 16) > .4
                or float(report["output_tp"]) > -1.8):
            raise RuntimeError(f"Master out of spec: {report}")
        wav.replace(HERE / wav.name)
        print(f"Linear master: {report['output_i']} LUFS, {report['output_tp']} dBTP")


def main():
    timeline = json.loads((AUDIO / "timestamps.json").read_text())
    events = json.loads((HERE / "events.json").read_text())
    pcm = subprocess.check_output(FFMPEG + ["-v", "error", "-i", str(AUDIO / "voice.wav"),
                                             "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"])
    voice = np.frombuffer(pcm, dtype="<f4")
    if len(voice) != round(timeline["total_duration"] * SR):
        raise ValueError("Voice length does not match timestamps.json")
    mix = foley(events, timeline["sentences"], len(voice), np.random.default_rng(1))
    mix += atmosphere(voice)
    mix += voice[:, None]
    limit_peaks(mix)
    master(mix)


if __name__ == "__main__":
    main()
