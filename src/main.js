import { SceneManager } from './game/scene-manager.js';
import { GameController } from './game/game-controller.js';
import { PoseTracker } from './vision/pose-tracker.js';
import { HudOverlay } from './ui/hud-overlay.js';

const sceneContainer = document.getElementById('scene-container');
const videoEl = document.getElementById('webcam-video');

const hud = new HudOverlay();
const sceneManager = new SceneManager(sceneContainer);
const tracker = new PoseTracker(videoEl);

let trackerReady = false;
let cameraOn = false;
let skeletonDebugOn = false;
let keyboardOnlyMode = false;

const game = new GameController(sceneManager, {
  onStateChange(snapshot) {
    hud.updateGameState(snapshot);

    if (snapshot.state === 'GAME_OVER') {
      hud.showModal({
        title: 'Tabrakan Kereta!',
        message: `Skor akhir: ${snapshot.score} (${snapshot.clearedCount} kereta melintas aman).`,
        primaryText: 'Main Lagi',
        onPrimary: () => {
          hud.hideModal();
          game.startNewGame();
        },
      });
    }
  },
});

game.startRenderLoop();

async function enableCameraAndStart() {
  try {
    if (!cameraOn) {
      await tracker.startCamera();
      tracker.start((payload) => {
        hud.renderVisionFeedback(payload);
        if (payload.confirmedCommand) {
          game.applyCommand(payload.confirmedCommand);
        }
      });
      cameraOn = true;
    }
    hud.setCameraControlsEnabled(true);
    hud.hideModal();
    game.startNewGame();
  } catch (err) {
    hud.showModal({
      title: 'Kamera Tidak Tersedia',
      message: `${err.message} Kamu tetap bisa mencoba game 3D menggunakan keyboard (A/D/W/S).`,
      showKeyboardOption: true,
    });
  }
}

async function initTracker() {
  hud.showModal({
    title: 'Memuat MediaPipe Pose',
    message: 'Menyiapkan deteksi pose tubuh (CPU)...',
    progress: 5,
    showKeyboardOption: true,
  });
  try {
    await tracker.init((progress, message) => {
      hud.setCvStatus(message);
      hud.showModal({
        title: 'Memuat MediaPipe Pose',
        message,
        progress,
        showKeyboardOption: true,
      });
    });
    trackerReady = true;
    hud.setCvStatus('MediaPipe siap');
    hud.showModal({
      title: 'Semafor Express Siap!',
      message:
        'Berdiri/duduk sehingga kedua bahu dan lengan terlihat di kamera. Tidak perlu kalibrasi — angkat tangan untuk memberi semafor.',
      progress: 100,
      primaryText: 'Aktifkan Kamera & Mulai',
      onPrimary: () => enableCameraAndStart(),
      showKeyboardOption: true,
    });
  } catch (err) {
    hud.setCvStatus('Error MediaPipe');
    hud.showModal({
      title: 'Gagal Memuat MediaPipe',
      message: `Detail: ${err instanceof Error ? err.message : String(err)}. Kamu tetap bisa memainkan mode keyboard.`,
      showKeyboardOption: true,
    });
  }
}

// UI button bindings
hud.btnKeyboardOnly.addEventListener('click', () => {
  keyboardOnlyMode = true;
  hud.hideModal();
  hud.setCvStatus('Mode Keyboard (A/D/W/S)', 'CPU 0 ms');
  hud.setCameraControlsEnabled(true);
  game.startNewGame();
});

hud.btnRecalibrate.addEventListener('click', () => {
  if (trackerReady || keyboardOnlyMode) game.startNewGame();
});

hud.btnToggleMask.addEventListener('click', () => {
  skeletonDebugOn = !skeletonDebugOn;
  hud.btnToggleMask.textContent = `Skeleton Debug: ${skeletonDebugOn ? 'ON' : 'OFF'}`;
  tracker.setDebugSkeleton(skeletonDebugOn);
});

hud.sensitivitySlider.addEventListener('input', (e) => {
  const val = Number(e.target.value);
  hud.sensitivityValue.textContent = `${val.toFixed(2)}x`;
  tracker.setSensitivity(val);
});

// Keyboard fallback
window.addEventListener('keydown', (e) => {
  const key = e.key.toLowerCase();
  if (key === 'a' || key === 'arrowleft') game.applyCommand('LEFT');
  if (key === 'd' || key === 'arrowright') game.applyCommand('RIGHT');
  if (key === 's' || key === 'arrowdown') game.applyCommand('STOP');
  if (key === 'w' || key === 'arrowup') game.applyCommand('GO');
  if (key === 'r' && (cameraOn || keyboardOnlyMode)) game.startNewGame();
});

initTracker();
