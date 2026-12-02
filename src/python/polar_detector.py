"""Pure-CPU 2D hand tracker: body-attached arm blobs, distal-tip centroid, adaptive smoothing."""

from __future__ import annotations

import math
import cv2
import numpy as np


class PolarArmDetector:
    """
    - Dynamic shoulder anchor (follows the calibrated face).
    - Only blobs physically attached to the body count as arms; detached blobs are
      "orphans" (handed back to the background model for absorption).
    - Hand position = centroid of the most distal 15% of the arm blob (works for bare
      hands, sleeves, gloves).
    - Smoothing is adaptive: fast motion snaps, jitter is damped.
    """

    def __init__(self, width: int = 160, height: int = 120) -> None:
        self.width = int(width)
        self.height = int(height)

        self.base_cx = width * 0.5
        self.base_cy = height * 0.58
        self.cx = self.base_cx
        self.cy = self.base_cy

        self._yy, self._xx = np.mgrid[0:self.height, 0:self.width].astype(np.float32)
        self._kernel_touch = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))

        self.min_reach_px = width * 0.32
        self.min_blob_pixels = 30
        self._max_miss_frames = 1
        self.last_orphan_mask: np.ndarray | None = None
        self._tracks = self._fresh_tracks()

    @staticmethod
    def _fresh_tracks() -> dict:
        return {
            "left": {"pos": None, "miss": 0, "skin": False},
            "right": {"pos": None, "miss": 0, "skin": False},
        }

    def reset_tracks(self) -> None:
        self._tracks = self._fresh_tracks()

    def reset(self) -> None:
        self.cx = self.base_cx
        self.cy = self.base_cy
        self.reset_tracks()

    def set_base_anchor(self, face_center: tuple[float, float] | None) -> None:
        if face_center is None:
            return
        fx, fy = face_center
        self.base_cx = float(np.clip(fx, self.width * 0.30, self.width * 0.70))
        self.base_cy = float(np.clip(fy + self.height * 0.24, self.height * 0.45, self.height * 0.70))
        self.cx = self.base_cx
        self.cy = self.base_cy

    # ------------------------------------------------------------------ anchor
    def _update_dynamic_anchor(self, raw_skin_mask: np.ndarray) -> None:
        x0 = max(0, int(self.cx - self.width * 0.16))
        x1 = min(self.width, int(self.cx + self.width * 0.16))
        y0 = max(0, int(self.cy - self.height * 0.44))
        y1 = min(self.height, int(self.cy - self.height * 0.04))
        if x1 <= x0 or y1 <= y0:
            return

        face = raw_skin_mask[y0:y1, x0:x1] > 0
        if int(face.sum()) < 30:
            self.cx = 0.95 * self.cx + 0.05 * self.base_cx
            self.cy = 0.95 * self.cy + 0.05 * self.base_cy
            return

        fx = float(self._xx[y0:y1, x0:x1][face].mean())
        fy = float(self._yy[y0:y1, x0:x1][face].mean())
        target_cx = float(np.clip(fx, self.base_cx - self.width * 0.10, self.base_cx + self.width * 0.10))
        target_cy = float(np.clip(fy + self.height * 0.24, self.base_cy - self.height * 0.10, self.base_cy + self.height * 0.10))
        self.cx = 0.6 * self.cx + 0.4 * target_cx
        self.cy = 0.7 * self.cy + 0.3 * target_cy

    def _build_body_exclusion_mask(self) -> np.ndarray:
        head_cy = self.cy - self.height * 0.23
        head_rx = self.width * 0.14
        head_ry = self.height * 0.21
        head = (((self._xx - self.cx) / head_rx) ** 2 + ((self._yy - head_cy) / head_ry) ** 2) <= 1.0
        torso = (np.abs(self._xx - self.cx) <= self.width * 0.19) & (self._yy >= self.cy - self.height * 0.16)
        return head | torso

    # --------------------------------------------------------------- detection
    def _detect_side_hand(
        self,
        combined: np.ndarray,
        skin_b: np.ndarray,
        touch_zone: np.ndarray,
        orphan_mask: np.ndarray,
    ) -> tuple[tuple[float, float] | None, bool]:
        contours, _ = cv2.findContours(combined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        best = None
        best_score = 0.0

        for cnt in contours:
            x, y, w, h = cv2.boundingRect(cnt)
            roi = np.zeros((h, w), dtype=np.uint8)
            cv2.drawContours(roi, [cnt], -1, 255, thickness=-1, offset=(-x, -y))
            roi_b = roi > 0
            pix = int(roi_b.sum())
            if pix < self.min_blob_pixels:
                continue

            if not bool((roi_b & touch_zone[y : y + h, x : x + w]).any()):
                # A hand can look detached when the forearm blends into the background.
                # Accept it only if it is a solid, mostly calibrated-skin blob.
                skin_ratio = float(skin_b[y : y + h, x : x + w][roi_b].mean())
                if not (pix >= 60 and skin_ratio >= 0.5):
                    orphan_mask[y : y + h, x : x + w][roi_b] = 255
                    continue

            xx_roi = self._xx[y : y + h, x : x + w]
            yy_roi = self._yy[y : y + h, x : x + w]
            dist = np.hypot(xx_roi - self.cx, yy_roi - self.cy)
            d_roi = dist[roi_b]
            max_d = float(d_roi.max())
            if max_d < self.min_reach_px:
                continue

            # Hand tip = centroid of the most distal 15% of the blob
            n = d_roi.size
            k = max(6, int(n * 0.15))
            if k >= n:
                sel = roi_b.copy()
            else:
                thr = float(np.partition(d_roi, n - k)[n - k])
                sel = roi_b & (dist >= thr)
            hx = float(xx_roi[sel].mean())
            hy = float(yy_roi[sel].mean())

            # A real semaphore hand is clearly sideways of the head/shoulder line;
            # head/hair ghosting right above the neck is not.
            if abs(hx - self.cx) < self.width * 0.18:
                continue

            score = max_d * 3.0 + pix * 0.4
            if score > best_score:
                best_score = score
                skin_frac = float(skin_b[y : y + h, x : x + w][sel].mean())
                best = ((hx, hy), skin_frac >= 0.4)

        if best is None:
            return None, False
        return best

    def _smooth_track(self, side: str, raw_pos: tuple[float, float] | None, is_skin: bool) -> dict | None:
        st = self._tracks[side]
        if raw_pos is not None:
            if st["pos"] is None:
                st["pos"] = raw_pos
            else:
                jump = math.hypot(raw_pos[0] - st["pos"][0], raw_pos[1] - st["pos"][1])
                a = float(np.clip(0.45 + jump / 28.0, 0.45, 1.0))
                st["pos"] = (
                    a * raw_pos[0] + (1.0 - a) * st["pos"][0],
                    a * raw_pos[1] + (1.0 - a) * st["pos"][1],
                )
            st["miss"] = 0
            st["skin"] = is_skin
        else:
            st["miss"] += 1
            if st["miss"] > self._max_miss_frames:
                st["pos"] = None
                st["skin"] = False

        if st["pos"] is None:
            return None

        hx, hy = st["pos"]
        dx = hx - self.cx
        dy = self.cy - hy
        dist = math.hypot(dx, dy)
        return {
            "x": round(hx / self.width, 4),
            "y": round(hy / self.height, 4),
            "angle": round(math.degrees(math.atan2(dy, dx)), 1),
            "reach": round(min(1.0, dist / (self.width * 0.40)), 3),
            "isSkin": st["skin"],
        }

    @staticmethod
    def _compute_zone_scores(left_hand: dict | None, right_hand: dict | None) -> dict[str, float]:
        scores = {"left": 0.0, "upLeft": 0.0, "upRight": 0.0, "right": 0.0}

        if left_hand is not None:
            ang, reach = left_hand["angle"], left_hand["reach"]
            if 85.0 <= ang <= 148.0:
                scores["upLeft"] = round(reach, 3)
            elif ang > 148.0 or ang <= -145.0:
                scores["left"] = round(reach, 3)
            else:
                scores["left"] = round(reach * 0.5, 3)

        if right_hand is not None:
            ang, reach = right_hand["angle"], right_hand["reach"]
            if 32.0 <= ang <= 95.0:
                scores["upRight"] = round(reach, 3)
            elif -35.0 <= ang < 32.0:
                scores["right"] = round(reach, 3)
            else:
                scores["right"] = round(reach * 0.5, 3)

        return scores

    def analyze(self, fg_mask: np.ndarray, hand_skin_mask: np.ndarray, raw_skin_mask: np.ndarray) -> dict:
        self._update_dynamic_anchor(raw_skin_mask)
        body = self._build_body_exclusion_mask()
        touch_zone = cv2.dilate(body.astype(np.uint8), self._kernel_touch) > 0

        # Commanded poses keep hands at/above shoulder level, so anything much lower is
        # sway ghosting or resting arms and is ignored.
        valid_space = (~body) & (self._yy <= self.cy + self.height * 0.10)
        left_allowed = valid_space & (self._xx < self.cx - self.width * 0.03)
        right_allowed = valid_space & (self._xx > self.cx + self.width * 0.03)

        fg_b = fg_mask > 0
        skin_b = hand_skin_mask > 0
        # Skin only extends a real change; isolated skin-colored areas (resting arms,
        # wood, lighting-shifted pixels) can never become a hand on their own.
        near_fg = cv2.dilate(fg_mask, self._kernel_touch) > 0
        union = fg_b | (skin_b & near_fg)

        orphan = np.zeros((self.height, self.width), dtype=np.uint8)
        raw_left, left_skin = self._detect_side_hand(
            (union & left_allowed).astype(np.uint8) * 255, skin_b, touch_zone, orphan
        )
        raw_right, right_skin = self._detect_side_hand(
            (union & right_allowed).astype(np.uint8) * 255, skin_b, touch_zone, orphan
        )
        self.last_orphan_mask = orphan

        left_hand = self._smooth_track("left", raw_left, left_skin)
        right_hand = self._smooth_track("right", raw_right, right_skin)

        return {
            "anchor": {
                "x": round(self.cx / self.width, 4),
                "y": round(self.cy / self.height, 4),
            },
            "hands": {"left": left_hand, "right": right_hand},
            "zoneScores": self._compute_zone_scores(left_hand, right_hand),
            "angles": {
                "left": left_hand["angle"] if left_hand else None,
                "right": right_hand["angle"] if right_hand else None,
            },
        }
