"""Top-level pure-CPU vision orchestrator invoked by Pyodide Web Worker."""

from __future__ import annotations

import json
import time
import cv2
import numpy as np

from background_model import NeutralBackgroundModel
from polar_detector import PolarArmDetector
from semaphore_classifier import SemaphoreClassifier

_ZERO_SCORES = {"left": 0.0, "upLeft": 0.0, "upRight": 0.0, "right": 0.0}


class VisionPipeline:
    def __init__(self, width: int = 160, height: int = 120) -> None:
        self.width = int(width)
        self.height = int(height)
        self.bg_model = NeutralBackgroundModel(width=self.width, height=self.height)
        self.polar = PolarArmDetector(width=self.width, height=self.height)
        self.classifier = SemaphoreClassifier()
        self.last_mask_bytes: bytes | None = None

    def start_calibration(self, frames: int = 24) -> None:
        self.bg_model.reset(calibration_frames=frames)
        self.polar.reset()
        self.classifier.reset()
        self.last_mask_bytes = None

    def set_sensitivity(self, value: float) -> None:
        self.bg_model.set_sensitivity(value)

    def _payload(self, t0: float, **fields) -> str:
        data = {
            "calibrated": True,
            "calibrationProgress": 1.0,
            "status": "ok",
            "fgRatio": round(self.bg_model.fg_ratio, 3),
            "anchor": {
                "x": round(self.polar.cx / self.width, 4),
                "y": round(self.polar.cy / self.height, 4),
            },
            "hands": {"left": None, "right": None},
            "zoneScores": dict(_ZERO_SCORES),
            "angles": {"left": None, "right": None},
            "activePose": "NEUTRAL",
            "confirmedCommand": None,
            "holdProgress": 0.0,
            "hasMask": False,
        }
        data.update(fields)
        data["processingMs"] = round((time.perf_counter() - t0) * 1000.0, 2)
        return json.dumps(data)

    def process_rgba(self, raw_bytes, include_debug_mask: bool = False) -> str:
        t0 = time.perf_counter()

        # Pyodide JsProxy(Uint8Array) -> memoryview; plain bytes also supported (tests)
        raw_view = raw_bytes.to_py() if hasattr(raw_bytes, "to_py") else raw_bytes
        if isinstance(raw_view, (bytes, bytearray)):
            buf = np.frombuffer(raw_view, dtype=np.uint8)
        else:
            buf = np.asarray(raw_view, dtype=np.uint8)

        expected = self.width * self.height * 4
        if buf.size != expected:
            raise ValueError(f"Expected {expected} RGBA bytes, got {buf.size}")

        rgba = buf.reshape((self.height, self.width, 4))
        bgr = cv2.cvtColor(rgba, cv2.COLOR_RGBA2BGR)
        # Mirror so left/right matches the mirrored webcam preview
        bgr = cv2.flip(bgr, 1)

        if not self.bg_model.is_calibrated:
            progress = self.bg_model.update_calibration(bgr)
            self.last_mask_bytes = None
            if self.bg_model.is_calibrated:
                self.polar.set_base_anchor(self.bg_model.face_center)
                return self._payload(t0, calibrated=True, calibrationProgress=1.0)
            return self._payload(
                t0,
                calibrated=False,
                calibrationProgress=round(progress, 3),
                status="calibrating",
            )

        fg_mask, hand_skin_mask, raw_skin_mask = self.bg_model.extract_cues(bgr)

        if self.bg_model.global_change:
            self.classifier.reset()
            self.polar.reset_tracks()
            self.last_mask_bytes = None
            return self._payload(t0, status="relearning")

        polar_out = self.polar.analyze(fg_mask, hand_skin_mask, raw_skin_mask)
        self.bg_model.adapt_orphans(self.polar.last_orphan_mask)
        cls_out = self.classifier.update(polar_out["hands"], polar_out["anchor"])

        if include_debug_mask:
            # 0 = background, 128 = foreground arm, 255 = hand skin
            debug_mask = np.zeros_like(fg_mask)
            debug_mask[fg_mask > 0] = 128
            debug_mask[hand_skin_mask > 0] = 255
            self.last_mask_bytes = debug_mask.tobytes()
        else:
            self.last_mask_bytes = None

        return self._payload(
            t0,
            anchor=polar_out["anchor"],
            hands=polar_out["hands"],
            zoneScores=polar_out["zoneScores"],
            angles=polar_out["angles"],
            activePose=cls_out["activePose"],
            confirmedCommand=cls_out["confirmedCommand"],
            holdProgress=cls_out["holdProgress"],
            hasMask=include_debug_mask,
        )


_PIPELINE: VisionPipeline | None = None


def init_pipeline(width: int = 160, height: int = 120) -> str:
    global _PIPELINE
    _PIPELINE = VisionPipeline(width=width, height=height)
    return json.dumps({"ok": True, "width": width, "height": height})


def start_calibration(frames: int = 24) -> None:
    if _PIPELINE is not None:
        _PIPELINE.start_calibration(frames=frames)


def set_sensitivity(value: float) -> None:
    if _PIPELINE is not None:
        _PIPELINE.set_sensitivity(value)


def process_frame(raw_bytes, include_debug_mask: bool = False) -> str:
    if _PIPELINE is None:
        raise RuntimeError("VisionPipeline is not initialized")
    return _PIPELINE.process_rgba(raw_bytes, include_debug_mask=include_debug_mask)


def get_last_mask_bytes() -> bytes:
    if _PIPELINE is None or _PIPELINE.last_mask_bytes is None:
        return b""
    return _PIPELINE.last_mask_bytes
