import { TrackNetwork } from './track-network.js';
import { TrainEntity } from './train-entity.js';
import { detectTrainCollision } from './collision-system.js';

/**
 * Core 3D train game state machine decoupled from webcam/CV details.
 */
export class GameController {
  constructor(sceneManager, { onStateChange } = {}) {
    this.sceneManager = sceneManager;
    this.trackNetwork = new TrackNetwork(sceneManager.scene);
    this.onStateChange = onStateChange || (() => {});

    this.state = 'IDLE'; // 'IDLE' | 'CALIBRATING' | 'PLAYING' | 'GAME_OVER'
    this.trains = [];
    this.score = 0;
    this.clearedCount = 0;
    this.elapsed = 0;

    this._expressCooldown = 1.6;
    this._hazardCooldown = 4.2;
    this._lastTime = performance.now();
    this._rafId = null;
  }

  startRenderLoop() {
    const tick = (now) => {
      const dt = Math.min(0.05, (now - this._lastTime) / 1000);
      this._lastTime = now;
      this.update(dt);
      this.sceneManager.render();
      this._rafId = window.requestAnimationFrame(tick);
    };
    this._lastTime = performance.now();
    this._rafId = window.requestAnimationFrame(tick);
  }

  setState(nextState) {
    this.state = nextState;
    this._emitState();
  }

  startNewGame() {
    this._clearTrains();
    this.score = 0;
    this.clearedCount = 0;
    this.elapsed = 0;
    this._expressCooldown = 1.2;
    this._hazardCooldown = 3.8;

    this.trackNetwork.setSwitchDirection('LEFT');
    this.trackNetwork.setSignalState('GO');
    this.state = 'PLAYING';
    this._emitState();
  }

  applyCommand(command) {
    if (this.state !== 'PLAYING') return;

    switch (command) {
      case 'LEFT':
        this.trackNetwork.setSwitchDirection('LEFT');
        break;
      case 'RIGHT':
        this.trackNetwork.setSwitchDirection('RIGHT');
        break;
      case 'STOP':
        this.trackNetwork.setSignalState('STOP');
        break;
      case 'GO':
        this.trackNetwork.setSignalState('GO');
        break;
      default:
        return;
    }
    this._emitState(command);
  }

  update(dt) {
    this.elapsed += dt;

    const hasCrossingTrain = this.trains.some((t) => t.kind === 'CROSS' && !t.finished);
    this.trackNetwork.updateEffects(this.elapsed, hasCrossingTrain);

    if (this.state !== 'PLAYING') return;

    // Progressive difficulty scaling
    const speedBonus = Math.min(4.0, this.clearedCount * 0.22);

    this._expressCooldown -= dt;
    if (this._expressCooldown <= 0) {
      const mainBusyAtEntry = this.trains.some(
        (t) => t.segment === 'MAIN' && t.distance < 11,
      );
      if (!mainBusyAtEntry) {
        this.trains.push(
          new TrainEntity(this.sceneManager.scene, this.trackNetwork, {
            kind: 'EXPRESS',
            initialSegment: 'MAIN',
            speed: 8.6 + speedBonus,
          }),
        );
        this._expressCooldown = Math.max(3.6, 6.2 - this.clearedCount * 0.14);
      } else {
        this._expressCooldown = 1.0;
      }
    }

    this._hazardCooldown -= dt;
    if (this._hazardCooldown <= 0) {
      this._spawnHazard(speedBonus);
      this._hazardCooldown = Math.max(4.4, 7.2 - this.clearedCount * 0.12);
    }

    // Update all trains & collect completed ones
    for (let i = this.trains.length - 1; i >= 0; i -= 1) {
      const train = this.trains[i];
      train.update(dt);
      if (train.finished) {
        if (train.kind === 'EXPRESS') {
          this.clearedCount += 1;
          this.score += 100;
          this._emitState();
        }
        train.dispose();
        this.trains.splice(i, 1);
      }
    }

    // Check collision
    const hit = detectTrainCollision(this.trains, 3.15);
    if (hit) {
      hit[0].markCrashed();
      hit[1].markCrashed();
      this.state = 'GAME_OVER';
      this._emitState('COLLISION');
    }
  }

  _spawnHazard(speedBonus) {
    const roll = Math.random();
    if (roll < 0.45) {
      // Cross-track train (requires STOP then GO!)
      const segment = Math.random() < 0.5 ? 'CROSS_EW' : 'CROSS_WE';
      const crossBusy = this.trains.some((t) => t.kind === 'CROSS');
      if (!crossBusy) {
        this.trains.push(
          new TrainEntity(this.sceneManager.scene, this.trackNetwork, {
            kind: 'CROSS',
            initialSegment: segment,
            speed: 10.2 + speedBonus * 0.6,
          }),
        );
      }
    } else {
      // Slow cargo train occupying either LEFT or RIGHT branch (requires switching!)
      const branch = Math.random() < 0.5 ? 'LEFT' : 'RIGHT';
      const branchEntryBusy = this.trains.some(
        (t) => t.segment === branch && t.distance < 10,
      );
      if (!branchEntryBusy) {
        const cargo = new TrainEntity(this.sceneManager.scene, this.trackNetwork, {
          kind: 'CARGO',
          initialSegment: branch,
          speed: 4.3,
        });
        cargo.distance = 3.5;
        cargo.update(0);
        this.trains.push(cargo);
      }
    }
  }

  _clearTrains() {
    for (const train of this.trains) {
      train.dispose();
    }
    this.trains = [];
  }

  _emitState(lastEvent = null) {
    this.onStateChange({
      state: this.state,
      score: this.score,
      clearedCount: this.clearedCount,
      switchDirection: this.trackNetwork.switchDirection,
      signalState: this.trackNetwork.signalState,
      lastEvent,
    });
  }

  dispose() {
    if (this._rafId !== null) {
      window.cancelAnimationFrame(this._rafId);
    }
    this._clearTrains();
  }
}
