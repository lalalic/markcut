#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = ["librosa==0.11.0", "numpy==2.4.6", "scipy==1.17.1", "soundfile==0.14.0"]
# ///
"""Offline, source-relative music analysis. No inference service or media mutation."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile

import librosa
import numpy as np
from scipy.signal import find_peaks

VERSION = 1
SR, HOP = 22050, 256


def analyze(path, digest):
    y, sr = librosa.load(path, sr=SR, mono=True)
    duration = len(y) / sr
    if not duration or not np.isfinite(y).all():
        raise ValueError('Empty or non-finite audio')
    # Padding protects feature extraction for sub-second inputs; all output stays source-bounded.
    signal = np.pad(y, (0, max(0, 4096 - len(y))))
    onset = librosa.onset.onset_strength(y=signal, sr=sr, hop_length=HOP)
    rms = librosa.feature.rms(y=signal, frame_length=2048, hop_length=HOP)[0]
    t = librosa.frames_to_time(np.arange(len(rms)), sr=sr, hop_length=HOP)
    attacks = librosa.onset.onset_detect(onset_envelope=onset, sr=sr, hop_length=HOP, units='time')
    attacks = attacks[(attacks >= 0) & (attacks < duration)]
    # Avoid presenting a fabricated metrical grid for silence/very short audio.
    tempo, beats = (0, np.array([], dtype=int))
    if duration >= 3 and len(attacks) >= 4 and np.max(rms) > 1e-5:
        tempo, beats = librosa.beat.beat_track(onset_envelope=onset, sr=sr, hop_length=HOP, trim=False)
    bt = librosa.frames_to_time(beats, sr=sr, hop_length=HOP)
    bt = bt[(bt >= 0) & (bt < duration)]
    bpm = float(np.asarray(tempo).item())
    bpm = round(bpm, 2) if len(bt) >= 4 and math.isfinite(bpm) and bpm > 0 else None
    if bpm is None:
        bt = np.array([])
    # Relative onset strength near each estimated beat, not a downbeat probability.
    scale = max(float(np.percentile(onset, 95)), 1e-8)
    strengths = [round(float(np.max(onset[max(0, i-2):min(len(onset), i+3)])) / scale, 4)
                 for i in np.rint(bt * sr / HOP).astype(int)]
    # Adjacent four-second feature windows yield candidate changes, not verified song sections.
    chroma = librosa.feature.chroma_stft(y=signal, sr=sr, hop_length=HOP, n_fft=2048)
    mel = librosa.feature.melspectrogram(y=signal, sr=sr, hop_length=HOP, n_mels=32)
    mfcc = librosa.feature.mfcc(S=librosa.power_to_db(mel, ref=np.max), n_mfcc=8)
    f = np.vstack([mfcc, chroma, rms[None, :], onset[None, :]])
    f = (f - f.mean(axis=1, keepdims=True)) / (f.std(axis=1, keepdims=True) + 1e-8)
    step = round(sr / HOP)
    w = 4 * step
    cs = np.pad(np.cumsum(f, axis=1), ((0, 0), (1, 0)))
    inds = np.arange(w, f.shape[1] - w, max(1, step // 4), dtype=int)
    novelty = np.linalg.norm((cs[:, inds+w] - 2*cs[:, inds] + cs[:, inds-w]) / w, axis=0)
    peaks, _ = find_peaks(novelty, distance=round(6*step/(step//4)), prominence=0.8)
    candidates = inds[peaks] * HOP / sr
    if len(bt):
        candidates = [float(bt[np.argmin(abs(bt-x))]) for x in candidates]
    bounds = [0] + sorted(set(x for x in candidates if 6 < x < duration-6)) + [duration]
    reference = max(float(np.percentile(rms[t < duration], 95)), 1e-8)

    def stats(a, b):
        rr = rms[(t >= a) & (t < b)]
        amplitude = max(float(np.sqrt(np.mean(rr**2))) if len(rr) else 0, 1e-8)
        return {'start': round(a, 6), 'end': round(b, 6),
                'rms_dbfs': round(20*math.log10(amplitude), 2),
                'relative_rms_db': round(20*math.log10(amplitude/reference), 2),
                'onsets_per_sec': round(float(np.sum((attacks >= a) & (attacks < b))) / (b-a), 2),
                'beat_count': int(np.sum((bt >= a) & (bt < b)))}

    return {'schema_version': VERSION, 'file': path.name, 'sha256': digest,
            'duration_seconds': round(duration, 6),
            'analysis': {'method': 'librosa beat/onset; RMS/chroma/MFCC novelty',
                         'librosa_version': librosa.__version__, 'sample_rate': sr, 'hop_length': HOP,
                         'beat_status': 'estimated' if bpm else 'unavailable',
                         'semantic_sections': 'unverified', 'vocal_presence': 'unverified', 'downbeats': 'unverified'},
            'estimated_bpm': bpm, 'beat_times_seconds': np.round(bt, 6).tolist(),
            'onset_times_seconds': np.round(attacks, 6).tolist(),
            'beat_strengths': strengths,
            'candidate_sections': [stats(a, b) for a, b in zip(bounds, bounds[1:])],
            'energy_windows': [stats(a, min(a+4, duration)) for a in np.arange(0, duration, 4)]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('audio', type=Path)
    parser.add_argument('--output', type=Path, help='Defaults to <audio-stem>.profile.json beside source')
    parser.add_argument('--refresh', action='store_true', help='Recompute a matching existing profile')
    args = parser.parse_args()
    path = args.audio.resolve(strict=True)
    out = (args.output or path.with_suffix('.profile.json')).absolute()
    if out.resolve() == path or out.suffix != '.json' or out.is_symlink():
        parser.error('Output must be a separate JSON file, not a symlink or source audio')
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if out.exists():
        existing = json.loads(out.read_text())
        if existing.get('schema_version') != VERSION or existing.get('sha256') != digest:
            parser.error('Existing output is not a matching v1 profile; choose a new output or remove stale profile explicitly')
        if not args.refresh:
            print(json.dumps({'status': 'CACHED', 'path': str(out), 'sha256': digest}))
            return
    profile = analyze(path, digest)
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise RuntimeError('Source changed during analysis')
    with tempfile.NamedTemporaryFile(mode='w', dir=out.parent, prefix='.'+out.name+'.', delete=False) as tmp:
        try:
            json.dump(profile, tmp, indent=2, allow_nan=False)
            tmp.write('\n')
            tmp.close()
            os.replace(tmp.name, out)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
    print(json.dumps({'status': 'CREATED', 'path': str(out), 'sha256': digest, 'estimated_bpm': profile['estimated_bpm']}))


if __name__ == '__main__':
    main()
