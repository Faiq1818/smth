/**
 * Renders HUD metrics, modal flows, and real-time polar semaphore guide over webcam preview.
 */
export class HudOverlay {
  constructor() {
    this.canvas = document.getElementById('hud-overlay-canvas');
    this.ctx = this.canvas.getContext('2d');

    this.scoreEl = document.getElementById('hud-score');
    this.clearedEl = document.getElementById('hud-cleared');
    this.switchEl = document.getElementById('hud-switch');
    this.signalEl = document.getElementById('hud-signal');

    this.cvStatusEl = document.getElementById('cv-status-text');
    this.cvFpsEl = document.getElementById('cv-fps-text');

    this.meters = {
      left: document.getElementById('meter-left'),
      upLeft: document.getElementById('meter-up-left'),
      upRight: document.getElementById('meter-up-right'),
      right: document.getElementById('meter-right'),
    };

    this.legendItems = Array.from(document.querySelectorAll('.hud-legend li'));

    this.modalEl = document.getElementById('modal-overlay');
    this.modalTitle = document.getElementById('modal-title');
    this.modalMessage = document.getElementById('modal-message');
    this.modalProgressWrap = document.getElementById('modal-progress-wrap');
    this.modalProgressBar = document.getElementById('modal-progress-bar');
    this.btnPrimary = document.getElementById('btn-primary-action');
    this.btnKeyboardOnly = document.getElementById('btn-keyboard-only');

    this.btnRecalibrate = document.getElementById('btn-recalibrate');
    this.btnToggleMask = document.getElementById('btn-toggle-mask');
    this.sensitivitySlider = document.getElementById('sensitivity-slider');
    this.sensitivityValue = document.getElementById('sensitivity-value');

    this.stageEl = document.querySelector('.camera-stage');
    this.videoAspect = null;

    this._maskCanvas = document.createElement('canvas');
    this._maskCanvas.width = 160;
    this._maskCanvas.height = 120;
    this._maskCtx = this._maskCanvas.getContext('2d');
  }

  updateGameState({ score, clearedCount, switchDirection, signalState }) {
    this.scoreEl.textContent = String(score);
    this.clearedEl.textContent = String(clearedCount);
    this.switchEl.textContent = switchDirection === 'LEFT' ? 'KIRI' : 'KANAN';

    const isStop = signalState === 'STOP';
    this.signalEl.textContent = isStop ? 'STOP' : 'JALAN';
    this.signalEl.classList.toggle('signal-stop', isStop);
    this.signalEl.classList.toggle('signal-go', !isStop);
  }

  showModal({
    title,
    message,
    progress = null,
    primaryText = null,
    onPrimary = null,
    showKeyboardOption = false,
  }) {
    this.modalEl.classList.remove('hidden');
    this.modalTitle.textContent = title;
    this.modalMessage.textContent = message;

    if (progress === null) {
      this.modalProgressWrap.style.display = 'none';
    } else {
      this.modalProgressWrap.style.display = 'block';
      this.modalProgressBar.style.width = `${Math.max(4, Math.min(100, progress))}%`;
    }

    if (primaryText) {
      this.btnPrimary.hidden = false;
      this.btnPrimary.textContent = primaryText;
      this.btnPrimary.onclick = onPrimary;
    } else {
      this.btnPrimary.hidden = true;
      this.btnPrimary.onclick = null;
    }

    this.btnKeyboardOnly.hidden = !showKeyboardOption;
  }

  hideModal() {
    this.modalEl.classList.add('hidden');
  }

  setCvStatus(text, msText = null) {
    this.cvStatusEl.textContent = text;
    if (msText !== null) {
      this.cvFpsEl.textContent = msText;
    }
  }

  setCameraControlsEnabled(enabled) {
    this.btnRecalibrate.disabled = !enabled;
    this.btnToggleMask.disabled = !enabled;
  }

  /**
   * Make the preview stage and overlay canvas match the real camera aspect ratio, so
   * normalized landmark coordinates land exactly on the body (no object-fit cropping).
   */
  applyVideoAspect(aspect) {
    if (!aspect || !Number.isFinite(aspect)) return;
    if (this.videoAspect && Math.abs(this.videoAspect - aspect) < 0.001) return;
    this.videoAspect = aspect;

    const width = this.stageEl.clientWidth || 320;
    const height = Math.round(width / aspect);
    this.stageEl.style.height = `${height}px`;
    this.canvas.width = width;
    this.canvas.height = height;
  }

  renderVisionFeedback(result) {
    this.applyVideoAspect(result.videoAspect);

    const {
      calibrated,
      calibrationProgress,
      status,
      fgRatio,
      skeleton,
      debug,
      error,
      frameCount,
      anchor,
      hands,
      zoneScores,
      activePose,
      holdProgress,
      processingMs,
      maskBuffer,
    } = result;

    this.cvFpsEl.textContent =
      fgRatio === undefined
        ? `${processingMs.toFixed(1)} ms`
        : `${processingMs.toFixed(1)} ms · FG ${Math.round(fgRatio * 100)}%`;

    if (!calibrated) {
      this.cvStatusEl.textContent = `Kalibrasi (diam, tangan turun): ${Math.round(calibrationProgress * 100)}%`;
    } else if (status === 'error') {
      this.cvStatusEl.textContent = `Error deteksi: ${error}`;
    } else if (status === 'no-person') {
      this.cvStatusEl.textContent = 'Badan tidak terlihat (tampilkan kedua bahu)';
    } else if (status === 'relearning') {
      this.cvStatusEl.textContent = 'Latar berubah, menyesuaikan... (diam sebentar)';
    } else {
      this.cvStatusEl.textContent = activePose === 'NEUTRAL' ? 'Siap (Pose Netral)' : `Pose: ${activePose}`;
    }

    // Update 4 zone meters
    for (const key of ['left', 'upLeft', 'upRight', 'right']) {
      const pct = Math.round((zoneScores[key] || 0) * 100);
      const el = this.meters[key];
      el.style.width = `${pct}%`;
      el.classList.toggle('hot', pct >= 60);
    }

    // Highlight active legend command
    for (const li of this.legendItems) {
      li.classList.toggle('active', li.dataset.cmd === activePose);
    }

    // Draw overlay on 320x240 canvas
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Optional dual-cue debug mask (Cyan = Foreground arm, Magenta = Calibrated hand skin)
    if (maskBuffer) {
      const raw = new Uint8Array(maskBuffer);
      const imgData = this._maskCtx.createImageData(160, 120);
      const dst = imgData.data;
      for (let i = 0; i < raw.length; i += 1) {
        const v = raw[i];
        const j = i * 4;
        if (v >= 200) {
          dst[j] = 236;
          dst[j + 1] = 72;
          dst[j + 2] = 153;
          dst[j + 3] = 165;
        } else if (v >= 100) {
          dst[j] = 34;
          dst[j + 1] = 211;
          dst[j + 2] = 238;
          dst[j + 3] = 125;
        } else {
          dst[j + 3] = 0;
        }
      }
      this._maskCtx.putImageData(imgData, 0, 0);
      ctx.drawImage(this._maskCanvas, 0, 0, w, h);
    }

    const cx = (anchor ? anchor.x : 0.5) * w;
    const cy = (anchor ? anchor.y : 0.58) * h;

    // Polar sector arcs anchored dynamically to tracked shoulder center
    const sectors = [
      { key: 'right', startDeg: -35, endDeg: 32 },
      { key: 'upRight', startDeg: 32, endDeg: 90 },
      { key: 'upLeft', startDeg: 90, endDeg: 148 },
      { key: 'left', startDeg: 148, endDeg: 215 },
    ];

    for (const s of sectors) {
      const score = zoneScores[s.key] || 0;
      const startRad = (-s.endDeg * Math.PI) / 180;
      const endRad = (-s.startDeg * Math.PI) / 180;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, w * 0.44, startRad, endRad);
      ctx.closePath();
      ctx.fillStyle = score >= 0.60
        ? `rgba(34, 197, 94, ${0.14 + score * 0.28})`
        : 'rgba(148, 163, 184, 0.06)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Optional MediaPipe arm skeleton (shoulder -> elbow -> wrist)
    if (skeleton) {
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#22d3ee';
      for (const chain of [skeleton.left, skeleton.right]) {
        ctx.beginPath();
        chain.forEach((p, i) => {
          if (i === 0) ctx.moveTo(p.x * w, p.y * h);
          else ctx.lineTo(p.x * w, p.y * h);
        });
        ctx.stroke();
        ctx.fillStyle = '#22d3ee';
        for (const p of chain) {
          ctx.beginPath();
          ctx.arc(p.x * w, p.y * h, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // Draw shoulder anchor dot
    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();

    // Draw tracked 2D hand skeleton lines & glowing hand targets (L / R)
    const handEntries = [
      { label: 'L', data: hands?.left },
      { label: 'R', data: hands?.right },
    ];
    for (const { label, data } of handEntries) {
      if (!data) continue;
      const hx = data.x * w;
      const hy = data.y * h;
      const isStrong = data.reach >= 0.60;
      const color = isStrong ? (data.isSkin ? '#22c55e' : '#facc15') : '#94a3b8';

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(hx, hy);
      ctx.strokeStyle = color;
      ctx.lineWidth = isStrong ? 3.5 : 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(hx, hy, isStrong ? 10 : 7, 0, Math.PI * 2);
      ctx.fillStyle = isStrong ? 'rgba(34, 197, 94, 0.28)' : 'rgba(148, 163, 184, 0.2)';
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = '#f8fafc';
      ctx.font = 'bold 10px Inter, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, hx, hy);
    }

    // Hold progress ring when locking a command
    if (activePose !== 'NEUTRAL' && holdProgress > 0) {
      ctx.beginPath();
      ctx.arc(cx, h * 0.14, 16, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * holdProgress);
      ctx.strokeStyle = holdProgress >= 1 ? '#22c55e' : '#38bdf8';
      ctx.lineWidth = 4;
      ctx.stroke();
    }

    // Skeleton Debug text readout (only sent while Skeleton Debug is ON)
    if (debug || status === 'error') {
      ctx.font = '10px monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      const fmt = (v) => (typeof v === 'number' ? v.toFixed(2) : '-');
      const lines = [`frame ${frameCount ?? 0} | ${status}`];
      if (debug) {
        lines.push(
          debug.person
            ? `shoulder vis ${fmt(debug.shoulderVis[0])}/${fmt(debug.shoulderVis[1])}`
            : 'MediaPipe: tidak ada orang terdeteksi',
        );
        if (debug.person) {
          lines.push(`wrist vis ${fmt(debug.wristVis[0])}/${fmt(debug.wristVis[1])}`);
        }
      }
      if (error) lines.push(String(error).slice(0, 44));
      ctx.fillStyle = 'rgba(2, 6, 23, 0.72)';
      ctx.fillRect(2, 2, 238, 12 * lines.length + 4);
      ctx.fillStyle = '#fde047';
      lines.forEach((line, i) => ctx.fillText(line, 5, 4 + i * 12));
    }
  }
}
