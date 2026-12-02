"""Geometric rule-based semaphore pose classifier with glitch-tolerant debounce."""

from __future__ import annotations


class SemaphoreClassifier:
    """Classifies 4 minimal bare-hand poses (LEFT, RIGHT, STOP, GO) from tracked 2D hands."""

    def __init__(
        self,
        min_reach: float = 0.60,
        hold_frames: int = 3,
        grace_frames: int = 1,
    ) -> None:
        self.min_reach = float(min_reach)
        self.hold_frames = max(1, int(hold_frames))
        self.grace_frames = max(0, int(grace_frames))

        self._current_pose = "NEUTRAL"
        self._streak = 0
        self._grace_used = 0
        self._emitted_for_streak = False

    def reset(self) -> None:
        self._current_pose = "NEUTRAL"
        self._streak = 0
        self._grace_used = 0
        self._emitted_for_streak = False

    def classify_instant(self, hands: dict, anchor: dict) -> str:
        left = hands.get("left")
        right = hands.get("right")

        left_active = left is not None and float(left.get("reach", 0.0)) >= self.min_reach
        right_active = right is not None and float(right.get("reach", 0.0)) >= self.min_reach

        if left_active and right_active:
            anchor_y = float(anchor.get("y", 0.58))
            left_ang = float(left["angle"])
            right_ang = float(right["angle"])

            # High V-Up: both hands raised well above shoulder line / angled upward
            left_high = 85.0 <= left_ang <= 148.0
            right_high = 32.0 <= right_ang <= 95.0
            avg_elevation = (anchor_y - float(left["y"])) + (anchor_y - float(right["y"]))

            if (left_high and right_high) or avg_elevation >= 0.34:
                return "GO"
            return "STOP"

        if left_active and not right_active:
            return "LEFT"

        if right_active and not left_active:
            return "RIGHT"

        return "NEUTRAL"

    def update(self, hands: dict, anchor: dict) -> dict:
        pose = self.classify_instant(hands, anchor)

        if pose == self._current_pose:
            self._grace_used = 0
            if pose != "NEUTRAL":
                self._streak += 1
        elif (
            self._current_pose != "NEUTRAL"
            and pose == "NEUTRAL"
            and self._grace_used < self.grace_frames
        ):
            # Tolerate a single transient drop without resetting hold progress
            self._grace_used += 1
            pose = self._current_pose
        else:
            self._current_pose = pose
            self._streak = 1 if pose != "NEUTRAL" else 0
            self._grace_used = 0
            self._emitted_for_streak = False

        confirmed_command: str | None = None
        if (
            self._current_pose != "NEUTRAL"
            and self._streak >= self.hold_frames
            and not self._emitted_for_streak
        ):
            confirmed_command = self._current_pose
            self._emitted_for_streak = True

        hold_progress = (
            min(1.0, self._streak / float(self.hold_frames))
            if self._current_pose != "NEUTRAL"
            else 0.0
        )

        return {
            "activePose": self._current_pose,
            "confirmedCommand": confirmed_command,
            "holdProgress": round(hold_progress, 3),
        }
