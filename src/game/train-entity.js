import * as THREE from 'three';

let nextTrainId = 1;

/**
 * Procedural 3D train entity that follows TrackNetwork spline segments smoothly.
 */
export class TrainEntity {
  constructor(scene, trackNetwork, { kind = 'EXPRESS', initialSegment = 'MAIN', speed = 9.5 } = {}) {
    this.id = nextTrainId++;
    this.scene = scene;
    this.trackNetwork = trackNetwork;
    this.kind = kind; // 'EXPRESS' | 'CARGO' | 'CROSS'
    this.segment = initialSegment;
    this.maxSpeed = speed;
    this.currentSpeed = speed;
    this.distance = 0;
    this.finished = false;
    this.crashed = false;

    this.curve = this.trackNetwork.curves[this.segment];
    this.segmentLength = this.curve.getLength();

    this.mesh = this._createTrainMesh(kind);
    this.scene.add(this.mesh);
    this.position = new THREE.Vector3();
    this._syncTransform();
  }

  _createTrainMesh(kind) {
    const group = new THREE.Group();

    const palette = {
      EXPRESS: { body: 0x0ea5e9, roof: 0xe2e8f0, stripe: 0x38bdf8 },
      CARGO: { body: 0xd97706, roof: 0x78350f, stripe: 0xfde047 },
      CROSS: { body: 0xdc2626, roof: 0x450a0a, stripe: 0xfca5a5 },
    }[kind] || { body: 0x38bdf8, roof: 0xf8fafc, stripe: 0xbae6fd };

    // Locomotive
    const loco = new THREE.Mesh(
      new THREE.BoxGeometry(1.55, 1.45, 3.6),
      new THREE.MeshStandardMaterial({ color: palette.body, roughness: 0.45, metalness: 0.25 }),
    );
    loco.position.y = 1.0;
    loco.castShadow = true;
    group.add(loco);

    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(1.42, 0.25, 3.4),
      new THREE.MeshStandardMaterial({ color: palette.roof, roughness: 0.6 }),
    );
    roof.position.y = 1.82;
    group.add(roof);

    // Glowing front headlight
    const headlight = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 0.26, 0.12),
      new THREE.MeshStandardMaterial({
        color: 0xfef9c3,
        emissive: 0xfef08a,
        emissiveIntensity: 1.5,
      }),
    );
    headlight.position.set(0, 0.85, 1.82);
    group.add(headlight);

    // Trailing carriage
    const car = new THREE.Mesh(
      new THREE.BoxGeometry(1.48, 1.32, 3.2),
      new THREE.MeshStandardMaterial({ color: palette.stripe, roughness: 0.55 }),
    );
    car.position.set(0, 0.94, -3.7);
    car.castShadow = true;
    group.add(car);

    return group;
  }

  update(dt) {
    if (this.finished || this.crashed) return;

    // Express trains obey the red signal right before the junction stop line
    let targetSpeed = this.maxSpeed;
    if (this.kind === 'EXPRESS' && this.segment === 'MAIN') {
      const stopStart = this.segmentLength - 9.0;
      const stopEnd = this.segmentLength - 5.2;
      if (
        this.trackNetwork.signalState === 'STOP' &&
        this.distance >= stopStart &&
        this.distance <= stopEnd
      ) {
        targetSpeed = 0;
      }
    }

    const accel = targetSpeed < this.currentSpeed ? 26 : 14;
    if (this.currentSpeed < targetSpeed) {
      this.currentSpeed = Math.min(targetSpeed, this.currentSpeed + accel * dt);
    } else if (this.currentSpeed > targetSpeed) {
      this.currentSpeed = Math.max(targetSpeed, this.currentSpeed - accel * dt);
    }

    this.distance += this.currentSpeed * dt;

    if (this.distance >= this.segmentLength) {
      if (this.segment === 'MAIN') {
        const overflow = this.distance - this.segmentLength;
        this.segment = this.trackNetwork.switchDirection; // 'LEFT' | 'RIGHT'
        this.curve = this.trackNetwork.curves[this.segment];
        this.segmentLength = this.curve.getLength();
        this.distance = overflow;
      } else {
        this.finished = true;
        return;
      }
    }

    this._syncTransform();
  }

  _syncTransform() {
    const t = THREE.MathUtils.clamp(this.distance / this.segmentLength, 0, 1);
    const pt = this.curve.getPointAt(t);
    const tangent = this.curve.getTangentAt(t).normalize();

    this.position.copy(pt);
    this.mesh.position.copy(pt);
    this.mesh.rotation.y = Math.atan2(tangent.x, tangent.z);
  }

  markCrashed() {
    this.crashed = true;
    this.mesh.rotation.z = 0.28;
    this.mesh.position.y += 0.35;
  }

  dispose() {
    this.scene.remove(this.mesh);
    this.mesh.traverse((obj) => {
      if (obj.isMesh) {
        obj.geometry.dispose();
        obj.material.dispose();
      }
    });
  }
}
