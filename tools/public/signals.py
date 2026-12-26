"""Generate the public build's original, non-melodic UI sounds. No input samples."""
import argparse
import hashlib
import io
import json
import math
from pathlib import Path
import struct
import wave

RATE = 24000
# Frequency, attack, decay, repeats and spacing. Each cue is a short filtered impulse.
CUES = {
    "AGENT.wav": (740, .005, .052, 1, .22),
    "GOMOKU.wav": (510, .001, .017, 1, .14),
    "Mokugyo.wav": (425, .001, .086, 1, .34),
    "NOTIFICATION.wav": (930, .004, .076, 1, .36),
    "ALARM/ALARM_1.wav": (1050, .007, .10, 3, .55),
    "ALARM/ALARM_2.wav": (690, .006, .11, 4, .48),
    "ALARM/ALARM_3.wav": (825, .012, .19, 2, .93),
}


def encode(freq, rise, decay, count, period):
    output = io.BytesIO()
    samples = bytearray()
    for n in range(round(RATE * period) * count):
        t = (n % round(RATE * period)) / RATE
        phase = 2 * math.pi * freq * t
        amplitude = min(1, t / rise, (period - t) * 80) * math.exp(-t / decay)
        signal = math.sin(phase) + .26 * math.sin(2.67 * phase) * math.exp(-t/.018)
        samples += struct.pack('<h', round(17100 * signal * amplitude))
    with wave.open(output, 'wb') as w:
        w.setparams((1, 2, RATE, 0, 'NONE', ''))
        w.writeframes(samples)
    return output.getvalue()


def generate(directory):
    report = []
    for name, params in CUES.items():
        target = directory / 'audio' / name
        target.parent.mkdir(exist_ok=True, parents=True)
        data = encode(*params)
        target.write_bytes(data)
        report.append(dict(file=name, output_sha256=hashlib.sha256(data).hexdigest(),
                           channels=1, sample_rate=RATE, bytes=len(data)))
    (directory / 'audio-manifest.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf8')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('output', type=Path, help='Empty public build output directory')
    dest = p.parse_args().output
    if (dest / 'audio').exists():
        p.error('use an empty staging directory')
    generate(dest)
