"""Realistic webcam-like stress test for the pure-CPU OpenCV semaphore pipeline.

Run:  uv run --with numpy --with opencv-python-headless python tests/cv-stress-test.py
Simulates: sensor noise, lighting gradient, textured background, auto-exposure warm-up
ramp, exposure/white-balance steps, wide shoulders, bare arms resting at the sides,
rapid pose changes, and a sudden local lighting change (lamp switched off).
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src" / "python"))
import vision_pipeline as vp  # noqa: E402

W, H = 160, 120
RNG = np.random.default_rng(11)

SKIN = (140, 168, 214)
WOOD = (110, 150, 190)
SHIRT = (95, 80, 135)

# Ground-truth hand tips in display (mirrored) coordinates
CX = 80
SHOULDER_L = (CX - 26, 64)
SHOULDER_R = (CX + 26, 64)
TIPS = {
    ("left", "side"): (CX - 26 - 52, 64),
    ("right", "side"): (CX + 26 + 52, 64),
    ("left", "up"): (CX - 26 - 24, 18),
    ("right", "up"): (CX + 26 + 24, 18),
}


def base_scene() -> np.ndarray:
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    grad = 60 + 38 * xx / W + 18 * yy / H
    img = np.stack([grad * 0.92, grad, grad * 1.06], axis=-1)
    # Textured background: shelf, window, wooden skin-colored door
    cv2.rectangle(img, (104, 8), (154, 48), (70, 60, 52), -1)
    cv2.rectangle(img, (108, 12), (128, 30), (150, 140, 120), -1)
    cv2.rectangle(img, (4, 6), (30, 42), (205, 210, 200), -1)
    cv2.rectangle(img, (2, 62), (30, 116), WOOD, -1)
    return img


BASE = base_scene()


def arm_pixels(img, side, state, sleeves):
    sx, sy = SHOULDER_L if side == "left" else SHOULDER_R
    color = (45, 50, 60) if sleeves else SKIN
    if state == "down":
        dx = -3 if side == "left" else 3
        cv2.line(img, (sx, sy), (sx + dx, 110), color, 9)
        cv2.circle(img, (sx + dx, 110), 5, SKIN, -1)
    else:
        tip = TIPS[(side, state)]
        cv2.line(img, (sx, sy), tip, color, 9)
        cv2.circle(img, tip, 7, SKIN, -1)


def render(left="down", right="down", sleeves=False, gain=1.0, cast=(0, 0, 0), dark_right=0.0, sway=0):
    img = BASE.copy()
    cx = CX + sway
    cv2.ellipse(img, (cx, 40), (14, 18), 0, 0, 360, SKIN, -1)
    cv2.rectangle(img, (cx - 26, 58), (cx + 26, 119), SHIRT, -1)
    arm_pixels(img, "left", left, sleeves)
    arm_pixels(img, "right", right, sleeves)

    if dark_right > 0:
        img[:, 100:] -= dark_right
    img = img * gain + np.array(cast, dtype=np.float32)
    img += RNG.normal(0.0, 4.0, img.shape).astype(np.float32)
    img = np.clip(img, 0, 255).astype(np.uint8)

    raw = cv2.flip(img, 1)
    return cv2.cvtColor(raw, cv2.COLOR_BGR2RGBA).tobytes()


class Proxy:
    def __init__(self, data):
        self._d = data

    def to_py(self):
        return memoryview(self._d)


def feed(frame, mask=False):
    return json.loads(vp.process_frame(Proxy(frame), include_debug_mask=mask))


def check(cond, msg):
    if not cond:
        print("FAIL:", msg)
        sys.exit(1)


def calibrate():
    vp.init_pipeline(W, H)
    vp.start_calibration(frames=24)
    res = None
    for i in range(32):
        # Auto-exposure warm-up ramp during the first frames
        gain = 0.62 + 0.38 * min(1.0, i / 6.0)
        res = feed(render(gain=gain))
    check(res["calibrated"], f"calibration not finished: {res}")


def tracking_error(res, side, state):
    hand = res["hands"][side]
    if hand is None:
        return None
    tx, ty = TIPS[(side, state)]
    return math.hypot(hand["x"] * W - tx, hand["y"] * H - ty)


def hold(label, expected, frames=8, max_err=14.0, **kwargs):
    left = kwargs.get("left", "down")
    right = kwargs.get("right", "down")
    confirmed = None
    errors = []
    last = None
    for _ in range(frames):
        last = feed(render(**kwargs), mask=True)
        if last["confirmedCommand"]:
            confirmed = last["confirmedCommand"]
        for side, state in (("left", left), ("right", right)):
            if state != "down":
                err = tracking_error(last, side, state)
                if err is not None:
                    errors.append(err)
    worst = max(errors) if errors else None
    print(f"{label:30s} active={last['activePose']:7s} confirmed={str(confirmed):5s} "
          f"fg={last['fgRatio']:.3f} maxTrackErr={worst if worst is None else round(worst, 1)} ms={last['processingMs']}")
    check(last["activePose"] == expected, f"{label}: expected {expected}, got {last['activePose']}")
    if expected != "NEUTRAL":
        check(confirmed == expected, f"{label}: command {expected} not confirmed")
        check(worst is not None and worst <= max_err, f"{label}: hand circle error {worst}")
    else:
        check(confirmed is None, f"{label}: unexpected command {confirmed}")


def main():
    calibrate()

    # 1. Quiet neutral with noise: no phantom hands, tiny foreground
    ratios = []
    for _ in range(40):
        res = feed(render())
        ratios.append(res["fgRatio"])
        check(res["activePose"] == "NEUTRAL" and res["confirmedCommand"] is None, f"phantom pose in neutral: {res}")
        check(res["hands"]["left"] is None and res["hands"]["right"] is None, f"phantom hand in neutral: {res['hands']}")
    print(f"NEUTRAL x40 (noise)            mean fgRatio={np.mean(ratios):.4f} max={max(ratios):.4f}")
    check(max(ratios) < 0.05, "background flooded with foreground in neutral")

    # 2. Auto exposure / white balance steps must not flood the mask
    hold("AE +18% + warm cast", "NEUTRAL", gain=1.18, cast=(-4, 2, 7))
    hold("AE -22%", "NEUTRAL", gain=0.78, cast=(3, 0, -3))
    hold("Body sway +7px", "NEUTRAL", gain=1.0, sway=7)
    hold("Back to normal", "NEUTRAL")

    # 3. Single poses
    hold("LEFT bare", "LEFT", left="side")
    hold("RIGHT sleeved AE+12%", "RIGHT", right="side", sleeves=True, gain=1.12)
    hold("STOP T-pose", "STOP", left="side", right="side", gain=0.9)
    hold("GO V-up sleeved", "GO", left="up", right="up", sleeves=True)

    # 4. Rapid alternation: hand circle must keep following
    seq = [("L", dict(left="side")), ("R", dict(right="side")), ("L", dict(left="side")),
           ("R", dict(right="side")), ("L", dict(left="side"))]
    for name, kw in seq:
        hold(f"rapid {name}", "LEFT" if name == "L" else "RIGHT", frames=6, **kw)

    # 5. Sudden lamp switch-off on the right side: must self-recover (no stuck cyan)
    statuses = []
    res = None
    for _ in range(40):
        res = feed(render(dark_right=48.0), mask=True)
        statuses.append(res["status"])
    print(f"LAMP OFF right-third           statuses seen={sorted(set(statuses))} final={statuses[-1]} fg={res['fgRatio']:.3f}")
    check("relearning" in statuses, "global change was not detected")
    check(statuses[-1] == "ok" and res["activePose"] == "NEUTRAL", f"did not recover after lamp change: {res}")
    check(res["fgRatio"] < 0.05, "foreground still flooded after relearning")

    # 6. Poses still work after the relearning
    hold("LEFT after relearn", "LEFT", left="side", dark_right=48.0)

    print("ALL_CV_STRESS_TESTS_PASSED")


if __name__ == "__main__":
    main()
