"""Pure-CPU noise-adaptive CIELAB background model with global exposure compensation."""

from __future__ import annotations

import cv2
import numpy as np


class NeutralBackgroundModel:
    """
    1. Warm-up frames are discarded (webcam auto-exposure is still settling).
    2. Reference = median of exposure-compensated frames; per-pixel noise is measured.
    3. Every frame is compensated by the GLOBAL median shift (L, a, b) over the whole
       image, so auto-exposure / auto-white-balance never floods the mask.
    4. Thresholds adapt to measured per-pixel noise.
    5. If too much of the frame changes at once (lamp, curtain, camera bump) the model
       re-learns itself automatically instead of staying stuck.
    6. Stray blobs not attached to the body ("orphans") are absorbed into the background.
    """

    WARMUP_FRAMES = 8
    GLOBAL_CHANGE_RATIO = 0.28
    RELEARN_FRAMES = 8
    RELEARN_RATE = 0.35

    def __init__(
        self,
        width: int = 160,
        height: int = 120,
        calibration_frames: int = 24,
        min_component_area: int = 24,
    ) -> None:
        self.width = int(width)
        self.height = int(height)
        self.calibration_frames = max(6, int(calibration_frames))
        self.min_component_area = int(min_component_area)
        self.sensitivity = 1.0

        self._kernel_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        self._kernel_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        self._kernel_protect = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))

        yy, xx = np.mgrid[0:self.height, 0:self.width]
        # Face search window (wide, so off-center players are still calibrated)
        self._face_roi_mask = (
            (xx >= int(self.width * 0.30))
            & (xx <= int(self.width * 0.70))
            & (yy >= int(self.height * 0.10))
            & (yy <= int(self.height * 0.50))
        )
        self._xx = xx.astype(np.float32)
        self._yy = yy.astype(np.float32)

        self._offs_lo = np.array([-60.0, -14.0, -14.0], dtype=np.float32)
        self._offs_hi = np.array([60.0, 14.0, 14.0], dtype=np.float32)

        self.face_center: tuple[float, float] | None = None
        self.fg_ratio = 0.0
        self.global_change = False
        self.reset()

    # ------------------------------------------------------------------ state
    @property
    def is_calibrated(self) -> bool:
        return self._calibrated

    @property
    def calibration_progress(self) -> float:
        total = self.WARMUP_FRAMES + self.calibration_frames
        return min(1.0, self._frames_seen / float(total))

    def set_sensitivity(self, value: float) -> None:
        self.sensitivity = float(np.clip(value, 0.5, 1.8))

    def reset(self, calibration_frames: int | None = None) -> None:
        if calibration_frames is not None:
            self.calibration_frames = max(6, int(calibration_frames))
        self._lab_buffer: list[np.ndarray] = []
        self._ycrcb_buffer: list[np.ndarray] = []
        self._ref_lab: np.ndarray | None = None
        self._noise_l: np.ndarray | None = None
        self._noise_ab: np.ndarray | None = None
        self._static_skin: np.ndarray | None = None
        self._last_lab_comp: np.ndarray | None = None

        self._cr_mean = 152.0
        self._cb_mean = 106.0
        self._cr_std = 14.0
        self._cb_std = 13.0
        self.skin_calibrated = False
        self.face_center = None

        self._frames_seen = 0
        self._calibrated = False
        self._bad_frames = 0
        self._relearn_left = 0
        self.fg_ratio = 0.0
        self.global_change = False

    # ------------------------------------------------------------ preprocessing
    def _preprocess(self, bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        blurred = cv2.GaussianBlur(bgr, (5, 5), 0)
        lab = cv2.cvtColor(blurred, cv2.COLOR_BGR2Lab).astype(np.float32)
        ycrcb = cv2.cvtColor(blurred, cv2.COLOR_BGR2YCrCb).astype(np.float32)
        return lab, ycrcb

    # -------------------------------------------------------------- calibration
    def update_calibration(self, bgr: np.ndarray) -> float:
        self._frames_seen += 1
        if self._frames_seen <= self.WARMUP_FRAMES:
            return self.calibration_progress

        lab, ycrcb = self._preprocess(bgr)
        self._lab_buffer.append(lab)
        self._ycrcb_buffer.append(ycrcb)

        if len(self._lab_buffer) >= self.calibration_frames:
            self._finalize_calibration()
        return self.calibration_progress

    def _finalize_calibration(self) -> None:
        lab_stack = np.stack(self._lab_buffer, axis=0)  # N,H,W,3
        ycrcb_stack = np.stack(self._ycrcb_buffer, axis=0)
        n = lab_stack.shape[0]

        ref = np.median(lab_stack, axis=0)
        # Remove per-frame global shifts (auto-exposure drift) before measuring noise
        offsets = np.median((lab_stack - ref).reshape(n, -1, 3), axis=1)  # N,3
        comp = lab_stack - offsets[:, None, None, :]
        self._ref_lab = np.median(comp, axis=0).astype(np.float32)

        std = comp.std(axis=0)
        self._noise_l = np.clip(std[:, :, 0], 1.5, 10.0).astype(np.float32)
        self._noise_ab = np.clip(0.5 * (std[:, :, 1] + std[:, :, 2]), 1.0, 8.0).astype(np.float32)

        ref_ycrcb = np.median(ycrcb_stack, axis=0).astype(np.float32)
        self._calibrate_skin_from_face(ref_ycrcb)

        # Every skin-colored pixel present at calibration (walls, wood, the player's own
        # resting arms, neck...) is static; it only counts again if it becomes foreground.
        skin_ref = self._compute_raw_skin_mask(ref_ycrcb) > 0
        self._static_skin = skin_ref & (~self._face_roi_mask)

        self._lab_buffer.clear()
        self._ycrcb_buffer.clear()
        self._calibrated = True

    def _calibrate_skin_from_face(self, ref_ycrcb: np.ndarray) -> None:
        y = ref_ycrcb[:, :, 0]
        cr = ref_ycrcb[:, :, 1]
        cb = ref_ycrcb[:, :, 2]

        candidate = (
            self._face_roi_mask
            & (y >= 45.0)
            & (y <= 240.0)
            & (cr >= 133.0)
            & (cr <= 178.0)
            & (cb >= 77.0)
            & (cb <= 128.0)
        )
        if int(candidate.sum()) >= 35:
            cr_vals = cr[candidate]
            cb_vals = cb[candidate]
            self._cr_mean = float(np.median(cr_vals))
            self._cb_mean = float(np.median(cb_vals))
            self._cr_std = float(np.clip(np.std(cr_vals), 7.5, 16.0))
            self._cb_std = float(np.clip(np.std(cb_vals), 7.5, 16.0))
            self.skin_calibrated = True
            self.face_center = (
                float(self._xx[candidate].mean()),
                float(self._yy[candidate].mean()),
            )
        else:
            self._cr_mean, self._cb_mean = 152.0, 106.0
            self._cr_std, self._cb_std = 14.0, 13.0
            self.skin_calibrated = False
            self.face_center = None

    def _compute_raw_skin_mask(self, ycrcb: np.ndarray) -> np.ndarray:
        y = ycrcb[:, :, 0]
        cr = ycrcb[:, :, 1]
        cb = ycrcb[:, :, 2]

        scale = 2.45 * (0.85 + 0.15 * self.sensitivity)
        cr_r = max(12.0, self._cr_std * scale)
        cb_r = max(12.0, self._cb_std * scale)

        ellip = (((cr - self._cr_mean) / cr_r) ** 2 + ((cb - self._cb_mean) / cb_r) ** 2) <= 1.0
        bounds = (y >= 38.0) & (y <= 245.0) & (cr >= 130.0) & (cr <= 180.0) & (cb >= 74.0) & (cb <= 130.0)

        mask = (ellip & bounds).astype(np.uint8) * 255
        mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, self._kernel_open)
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, self._kernel_open)
        return mask

    # --------------------------------------------------------------- helpers
    def _filter_small_components(self, mask: np.ndarray, min_area: int) -> np.ndarray:
        num_labels, labels, stats, _ = cv2.connectedComponentsWithStats(mask, connectivity=8)
        if num_labels <= 1:
            return mask
        keep = np.zeros(num_labels, dtype=bool)
        keep[1:] = stats[1:, cv2.CC_STAT_AREA] >= min_area
        return (keep[labels].astype(np.uint8)) * 255

    def _empty(self) -> np.ndarray:
        return np.zeros((self.height, self.width), dtype=np.uint8)

    # ------------------------------------------------------------- per frame
    def extract_cues(self, bgr: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        """Return (fg_mask, hand_skin_mask, raw_skin_mask); all uint8 (0/255)."""
        if self._ref_lab is None:
            self.global_change = False
            return self._empty(), self._empty(), self._empty()

        lab, ycrcb = self._preprocess(bgr)
        diff = lab - self._ref_lab
        offs = np.median(diff.reshape(-1, 3), axis=0)
        offs = np.clip(offs, self._offs_lo, self._offs_hi).astype(np.float32)
        diff -= offs
        lab_comp = lab - offs
        self._last_lab_comp = lab_comp

        # Active re-learning window after a global scene change
        if self._relearn_left > 0:
            self._ref_lab += self.RELEARN_RATE * (lab_comp - self._ref_lab)
            self._relearn_left -= 1
            self.global_change = True
            self.fg_ratio = 0.0
            return self._empty(), self._empty(), self._empty()

        d_l = diff[:, :, 0]
        d_ab = np.hypot(diff[:, :, 1], diff[:, :, 2])
        ref_l = self._ref_lab[:, :, 0]
        sens = self.sensitivity

        t_l = (13.0 + 3.5 * self._noise_l) / sens
        t_ab = (7.0 + 3.5 * self._noise_ab) / sens

        # Soft shadows: moderately darker, chroma unchanged (black sleeves are NOT shadows)
        shadow_like = (d_l < -3.0) & (d_l > -0.40 * ref_l) & (d_ab < t_ab * 0.55)
        raw_fg = ((np.abs(d_l) > t_l) | (d_ab > t_ab)) & (~shadow_like)

        self.fg_ratio = float(raw_fg.mean())
        if self.fg_ratio > self.GLOBAL_CHANGE_RATIO:
            self._bad_frames += 1
            self.global_change = True
            if self._bad_frames >= 2:
                self._relearn_left = self.RELEARN_FRAMES
                self._bad_frames = 0
                self._ref_lab += self.RELEARN_RATE * (lab_comp - self._ref_lab)
            return self._empty(), self._empty(), self._empty()

        self._bad_frames = 0
        self.global_change = False

        fg_mask = raw_fg.astype(np.uint8) * 255
        fg_mask = cv2.morphologyEx(fg_mask, cv2.MORPH_OPEN, self._kernel_open)
        fg_mask = cv2.morphologyEx(fg_mask, cv2.MORPH_CLOSE, self._kernel_close)
        fg_mask = self._filter_small_components(fg_mask, self.min_component_area)

        raw_skin_mask = self._compute_raw_skin_mask(ycrcb)
        if self._static_skin is not None:
            valid = (raw_skin_mask > 0) & ((~self._static_skin) | (fg_mask > 0))
            hand_skin_mask = valid.astype(np.uint8) * 255
        else:
            hand_skin_mask = raw_skin_mask.copy()
        hand_skin_mask = self._filter_small_components(hand_skin_mask, max(16, self.min_component_area))

        # Slow exposure-compensated drift, only on quiet pixels (held arms never fade)
        protected = cv2.dilate(cv2.bitwise_or(fg_mask, hand_skin_mask), self._kernel_protect) > 0
        quiet = ~protected
        if np.any(quiet):
            self._ref_lab[quiet] += 0.01 * (lab_comp[quiet] - self._ref_lab[quiet])

        return fg_mask, hand_skin_mask, raw_skin_mask

    def adapt_orphans(self, orphan_mask: np.ndarray | None) -> None:
        """Absorb stray foreground blobs that are not attached to the body."""
        if orphan_mask is None or self._ref_lab is None or self._last_lab_comp is None:
            return
        if not np.any(orphan_mask):
            return
        region = cv2.dilate(orphan_mask, self._kernel_protect) > 0
        self._ref_lab[region] += 0.12 * (self._last_lab_comp[region] - self._ref_lab[region])
