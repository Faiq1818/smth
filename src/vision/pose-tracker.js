import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { SemaphoreClassifier } from './semaphore-classifier.js';

// Keep the WASM runtime version identical to the installed npm package.
const TASKS_VISION_VERSION = '1.2.3';
const WASM_BASE_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${TASKS_VISION_VERSION}/wasm`;
const MODEL_URL = `${import.meta.env?.BASE_URL ?? './'}models/pose_landmarker_lite.task`;

// BlazePose landmark indices
const LM = {
  L_SHOULDER: 11,
  R_SHOULDER: 12,
  L_ELBOW: 13,
  R_ELBOW: 14,
  L_WRIST: 15,
  R_WRIST: 16,
};

const MIN_VISIBILITY = 0.4;
const BASE_MIN_EXTENSION = 1.1; // wrist distance from shoulder / shoulder width
const MIN_ELEVATION = -0.3; // sin(angle above horizontal); allows ~17° below horizontal
const TARGET_FPS = 20;

/**
 * MediaPipe Pose Landmarker (CPU delegate) -> semaphore pose.
 * Emits the same result payload shape the HUD already understands.
 * Coordinates are expressed in the MIRRORED view (what the player sees):
 * screen-left == the player's left hand.
 */
export class PoseTracker {
  constructor(videoEl) {
    this.videoEl = videoEl;
    this.landmarker = null;
    this.stream = null;
    this.timerId = null;
    this.onResult = null;
    this.lastVideoTime = -1;
    this.lastTimestamp = 0;
    this.frameCount = 0;
    this.sensitivity = 1.0;
    this.debugSkeleton = false;
    this.classifier = new SemaphoreClassifier({ holdFrames: 4, graceFrames: 1 });
  }

  async init(onStatus = () => {}) {
    onStatus(20, 'Memuat runtime MediaPipe WASM...');
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE_URL);

    onStatus(60, 'Memuat model Pose Landmarker (lite)...');
    this.landmarker = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    onStatus(100, 'MediaPipe Pose siap (CPU).');
  }

  setSensitivity(value) {
    this.sensitivity = Math.min(1.8, Math.max(0.5, Number(value) || 1));
  }

  setDebugSkeleton(enabled) {
    this.debugSkeleton = Boolean(enabled);
  }

  async startCamera() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Browser tidak mendukung akses kamera. Gunakan HTTPS atau localhost.');
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
      audio: false,
    });
    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();
  }

  start(onResult) {
    this.onResult = onResult;
    this.classifier.reset();
    this.stop(false);
    this.timerId = window.setInterval(() => this._tick(), Math.round(1000 / TARGET_FPS));
  }

  stop(releaseCamera = true) {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (releaseCamera && this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
      this.videoEl.srcObject = null;
    }
  }

  _tick() {
    const video = this.videoEl;
    if (!this.landmarker || !this.onResult || video.readyState < 2 || video.videoWidth === 0) return;
    if (video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = video.currentTime;

    const t0 = performance.now();
    // Timestamps must be strictly increasing for VIDEO mode
    const timestamp = Math.max(this.lastTimestamp + 1, Math.round(t0));
    this.lastTimestamp = timestamp;

    let payload;
    try {
      const result = this.landmarker.detectForVideo(video, timestamp);
      const aspect = video.videoWidth / video.videoHeight;
      payload = this._buildPayload(result, aspect);
      this.frameCount += 1;
    } catch (err) {
      console.error('[PoseTracker] detectForVideo failed:', err);
      payload = {
        ...this._emptyPayload(),
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      };
    }
    payload.frameCount = this.frameCount;
    payload.videoAspect = video.videoWidth / video.videoHeight;
    payload.processingMs = Math.round((performance.now() - t0) * 100) / 100;
    this.onResult(payload);
  }

  _mirror(lm) {
    return { x: 1 - lm.x, y: lm.y, v: lm.visibility ?? 1 };
  }

  _arm(side, landmarks, shoulderWidth, aspect) {
    const isLeft = side === 'left';
    const sh = this._mirror(landmarks[isLeft ? LM.L_SHOULDER : LM.R_SHOULDER]);
    const el = this._mirror(landmarks[isLeft ? LM.L_ELBOW : LM.R_ELBOW]);
    const wr = this._mirror(landmarks[isLeft ? LM.L_WRIST : LM.R_WRIST]);

    const visible = sh.v >= MIN_VISIBILITY && wr.v >= MIN_VISIBILITY;
    const vx = (wr.x - sh.x) * aspect;
    const vy = sh.y - wr.y; // positive = hand above shoulder
    const dist = Math.hypot(vx, vy) || 1e-6;
    const ext = dist / shoulderWidth;
    const elev = vy / dist;
    const outward = isLeft ? vx < -0.5 * shoulderWidth : vx > 0.5 * shoulderWidth;

    const active =
      visible && outward && ext >= BASE_MIN_EXTENSION / this.sensitivity && elev >= MIN_ELEVATION;

    const angle = (Math.atan2(vy, vx) * 180) / Math.PI;
    const normExt = Math.min(1, ext / 1.9);
    const reach = active ? Math.max(0.62, normExt) : Math.min(0.5, normExt * 0.5);

    return {
      visible,
      active,
      elev,
      hand: visible
        ? {
            x: Math.round(wr.x * 10000) / 10000,
            y: Math.round(wr.y * 10000) / 10000,
            angle: Math.round(angle * 10) / 10,
            reach: Math.round(reach * 1000) / 1000,
            isSkin: true,
          }
        : null,
      chain: [sh, el, wr],
    };
  }

  static zoneScores(leftHand, rightHand) {
    const scores = { left: 0, upLeft: 0, upRight: 0, right: 0 };
    if (leftHand && leftHand.reach >= 0.6) {
      const { angle, reach } = leftHand;
      if (angle >= 85 && angle <= 148) scores.upLeft = reach;
      else scores.left = reach;
    }
    if (rightHand && rightHand.reach >= 0.6) {
      const { angle, reach } = rightHand;
      if (angle >= 32 && angle <= 95) scores.upRight = reach;
      else scores.right = reach;
    }
    return scores;
  }

  _emptyPayload() {
    return {
      calibrated: true,
      calibrationProgress: 1,
      status: 'ok',
      anchor: { x: 0.5, y: 0.5 },
      hands: { left: null, right: null },
      zoneScores: { left: 0, upLeft: 0, upRight: 0, right: 0 },
      angles: { left: null, right: null },
      activePose: 'NEUTRAL',
      confirmedCommand: null,
      holdProgress: 0,
    };
  }

  _buildPayload(result, aspect) {
    const base = this._emptyPayload();

    const landmarks = result && result.landmarks && result.landmarks[0];
    if (!landmarks) {
      this.classifier.reset();
      return { ...base, status: 'no-person', debug: this.debugSkeleton ? { person: false } : undefined };
    }

    // Raw arm chains for the debug skeleton, independent of any threshold
    const chainOf = (a, b, c) => [a, b, c].map((i) => this._mirror(landmarks[i]));
    const rawSkeleton = this.debugSkeleton
      ? {
          left: chainOf(LM.L_SHOULDER, LM.L_ELBOW, LM.L_WRIST),
          right: chainOf(LM.R_SHOULDER, LM.R_ELBOW, LM.R_WRIST),
        }
      : undefined;
    const debug = this.debugSkeleton
      ? {
          person: true,
          shoulderVis: [landmarks[LM.L_SHOULDER].visibility, landmarks[LM.R_SHOULDER].visibility],
          wristVis: [landmarks[LM.L_WRIST].visibility, landmarks[LM.R_WRIST].visibility],
        }
      : undefined;

    const lSh = this._mirror(landmarks[LM.L_SHOULDER]);
    const rSh = this._mirror(landmarks[LM.R_SHOULDER]);
    const shoulderWidth = Math.hypot((lSh.x - rSh.x) * aspect, lSh.y - rSh.y);
    if (shoulderWidth < 0.05 || lSh.v < MIN_VISIBILITY || rSh.v < MIN_VISIBILITY) {
      this.classifier.reset();
      return { ...base, status: 'no-person', skeleton: rawSkeleton, debug };
    }

    const left = this._arm('left', landmarks, shoulderWidth, aspect);
    const right = this._arm('right', landmarks, shoulderWidth, aspect);
    const cls = this.classifier.update(left, right);

    return {
      ...base,
      anchor: { x: (lSh.x + rSh.x) / 2, y: (lSh.y + rSh.y) / 2 },
      hands: { left: left.hand, right: right.hand },
      zoneScores: PoseTracker.zoneScores(left.hand, right.hand),
      angles: {
        left: left.hand ? left.hand.angle : null,
        right: right.hand ? right.hand.angle : null,
      },
      skeleton: rawSkeleton,
      debug,
      ...cls,
    };
  }
}
