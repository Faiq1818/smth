/**
 * Manages webcam MediaStream and offscreen downscaling to a Transferable RGBA buffer.
 */
export class CameraCapture {
  constructor(videoEl, { width = 160, height = 120, fps = 12 } = {}) {
    this.videoEl = videoEl;
    this.width = width;
    this.height = height;
    this.intervalMs = Math.round(1000 / fps);

    this.stream = null;
    this.timerId = null;
    this.onFrame = null;

    this.offscreen = document.createElement('canvas');
    this.offscreen.width = width;
    this.offscreen.height = height;
    this.ctx = this.offscreen.getContext('2d', { willReadFrequently: true });
  }

  async start(onFrame) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error('Browser tidak mendukung akses kamera (getUserMedia). Pastikan menggunakan HTTPS atau localhost.');
    }

    this.onFrame = onFrame;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        facingMode: 'user',
      },
      audio: false,
    });

    this.videoEl.srcObject = this.stream;
    await this.videoEl.play();

    this.timerId = window.setInterval(() => {
      this._captureTick();
    }, this.intervalMs);
  }

  _captureTick() {
    if (!this.onFrame || this.videoEl.readyState < 2) return;
    this.ctx.drawImage(this.videoEl, 0, 0, this.width, this.height);
    const imageData = this.ctx.getImageData(0, 0, this.width, this.height);
    // Transfer underlying ArrayBuffer zero-copy to the CV worker
    this.onFrame(imageData.data.buffer);
  }

  stop() {
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.videoEl.srcObject = null;
  }
}
