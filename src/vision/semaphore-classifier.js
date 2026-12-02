/**
 * Rule-based semaphore pose classifier with temporal debounce.
 * Input: per-arm state computed from MediaPipe pose landmarks (mirrored view).
 */
export class SemaphoreClassifier {
  constructor({ holdFrames = 4, graceFrames = 1 } = {}) {
    this.holdFrames = Math.max(1, holdFrames);
    this.graceFrames = Math.max(0, graceFrames);
    this.reset();
  }

  reset() {
    this.currentPose = 'NEUTRAL';
    this.streak = 0;
    this.graceUsed = 0;
    this.emitted = false;
  }

  /** @param {{active:boolean, elev:number}|null} left @param {{active:boolean, elev:number}|null} right */
  classifyInstant(left, right) {
    const leftActive = Boolean(left && left.active);
    const rightActive = Boolean(right && right.active);

    if (leftActive && rightActive) {
      // Both arms clearly above the shoulder line -> GO (V-up); otherwise horizontal T -> STOP
      return left.elev >= 0.45 && right.elev >= 0.45 ? 'GO' : 'STOP';
    }
    if (leftActive) return 'LEFT';
    if (rightActive) return 'RIGHT';
    return 'NEUTRAL';
  }

  update(left, right) {
    let pose = this.classifyInstant(left, right);

    if (pose === this.currentPose) {
      this.graceUsed = 0;
      if (pose !== 'NEUTRAL') this.streak += 1;
    } else if (
      this.currentPose !== 'NEUTRAL' &&
      pose === 'NEUTRAL' &&
      this.graceUsed < this.graceFrames
    ) {
      // Tolerate a single dropped frame without losing hold progress
      this.graceUsed += 1;
      pose = this.currentPose;
    } else {
      this.currentPose = pose;
      this.streak = pose !== 'NEUTRAL' ? 1 : 0;
      this.graceUsed = 0;
      this.emitted = false;
    }

    let confirmedCommand = null;
    if (this.currentPose !== 'NEUTRAL' && this.streak >= this.holdFrames && !this.emitted) {
      confirmedCommand = this.currentPose;
      this.emitted = true;
    }

    const holdProgress =
      this.currentPose !== 'NEUTRAL' ? Math.min(1, this.streak / this.holdFrames) : 0;

    return { activePose: this.currentPose, confirmedCommand, holdProgress };
  }
}
