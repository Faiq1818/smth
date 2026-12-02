import * as THREE from 'three';

/**
 * Defines rail curves (main, left branch, right branch, and horizontal crossing),
 * plus animated 3D junction switch indicator and semaphore signal tower.
 */
export class TrackNetwork {
  constructor(scene) {
    this.scene = scene;
    this.switchDirection = 'LEFT'; // 'LEFT' | 'RIGHT'
    this.signalState = 'GO'; // 'GO' | 'STOP'
    this.crossingWarning = false;

    this.curves = this._buildCurves();
    this._renderAllTracks();
    this._buildSignalTower();
    this._buildSwitchIndicator();
    this._buildCrossingLights();
  }

  _buildCurves() {
    const main = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.22, -36),
      new THREE.Vector3(0, 0.22, -22),
      new THREE.Vector3(0, 0.22, -12),
      new THREE.Vector3(0, 0.22, -5),
    ]);

    const left = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.22, -5),
      new THREE.Vector3(-2.6, 0.22, 0.5),
      new THREE.Vector3(-8.4, 0.22, 7.5),
      new THREE.Vector3(-11.2, 0.22, 16),
      new THREE.Vector3(-11.2, 0.22, 30),
    ]);

    const right = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.22, -5),
      new THREE.Vector3(2.6, 0.22, 0.5),
      new THREE.Vector3(8.4, 0.22, 7.5),
      new THREE.Vector3(11.2, 0.22, 16),
      new THREE.Vector3(11.2, 0.22, 30),
    ]);

    // Horizontal cross-track cutting across both branches at z = 6.5
    const crossEastToWest = new THREE.CatmullRomCurve3([
      new THREE.Vector3(34, 0.22, 6.5),
      new THREE.Vector3(12, 0.22, 6.5),
      new THREE.Vector3(0, 0.22, 6.5),
      new THREE.Vector3(-12, 0.22, 6.5),
      new THREE.Vector3(-34, 0.22, 6.5),
    ]);

    const crossWestToEast = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-34, 0.22, 6.5),
      new THREE.Vector3(-12, 0.22, 6.5),
      new THREE.Vector3(0, 0.22, 6.5),
      new THREE.Vector3(12, 0.22, 6.5),
      new THREE.Vector3(34, 0.22, 6.5),
    ]);

    return {
      MAIN: main,
      LEFT: left,
      RIGHT: right,
      CROSS_EW: crossEastToWest,
      CROSS_WE: crossWestToEast,
    };
  }

  _renderAllTracks() {
    this._renderCurveTrack(this.curves.MAIN, 32);
    this._renderCurveTrack(this.curves.LEFT, 42);
    this._renderCurveTrack(this.curves.RIGHT, 42);
    this._renderCurveTrack(this.curves.CROSS_EW, 54);
  }

  _renderCurveTrack(curve, sleeperCount) {
    const gaugeHalf = 0.62;
    const leftPoints = [];
    const rightPoints = [];
    const up = new THREE.Vector3(0, 1, 0);

    const sleeperGeo = new THREE.BoxGeometry(1.9, 0.14, 0.3);
    const sleeperMat = new THREE.MeshStandardMaterial({ color: 0x573b26, roughness: 0.95 });

    for (let i = 0; i <= sleeperCount; i += 1) {
      const t = i / sleeperCount;
      const pt = curve.getPointAt(t);
      const tangent = curve.getTangentAt(t).normalize();
      const side = new THREE.Vector3().crossVectors(up, tangent).normalize();

      leftPoints.push(pt.clone().addScaledVector(side, -gaugeHalf));
      rightPoints.push(pt.clone().addScaledVector(side, gaugeHalf));

      const sleeper = new THREE.Mesh(sleeperGeo, sleeperMat);
      sleeper.position.set(pt.x, 0.08, pt.z);
      sleeper.rotation.y = Math.atan2(tangent.x, tangent.z);
      sleeper.receiveShadow = true;
      this.scene.add(sleeper);
    }

    const railMat = new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      metalness: 0.65,
      roughness: 0.35,
    });

    for (const pts of [leftPoints, rightPoints]) {
      const railCurve = new THREE.CatmullRomCurve3(pts);
      const railGeo = new THREE.TubeGeometry(railCurve, sleeperCount * 2, 0.085, 6, false);
      const railMesh = new THREE.Mesh(railGeo, railMat);
      railMesh.castShadow = true;
      this.scene.add(railMesh);
    }
  }

  _buildSignalTower() {
    const group = new THREE.Group();
    group.position.set(3.2, 0, -10.5);

    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.22, 5.2, 10),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5 }),
    );
    pole.position.y = 2.6;
    pole.castShadow = true;
    group.add(pole);

    const housing = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 2.0, 0.8),
      new THREE.MeshStandardMaterial({ color: 0x0f172a }),
    );
    housing.position.y = 4.6;
    housing.castShadow = true;
    group.add(housing);

    this.redLampMat = new THREE.MeshStandardMaterial({
      color: 0x450a0a,
      emissive: 0xef4444,
      emissiveIntensity: 0.05,
    });
    this.greenLampMat = new THREE.MeshStandardMaterial({
      color: 0x052e16,
      emissive: 0x22c55e,
      emissiveIntensity: 1.6,
    });

    const redLamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 12), this.redLampMat);
    redLamp.position.set(0, 5.05, 0.38);
    group.add(redLamp);

    const greenLamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 12, 12), this.greenLampMat);
    greenLamp.position.set(0, 4.18, 0.38);
    group.add(greenLamp);

    // Physical semaphore arm on the signal post
    this.semaphoreArmPivot = new THREE.Group();
    this.semaphoreArmPivot.position.set(-0.2, 4.7, 0);
    const arm = new THREE.Mesh(
      new THREE.BoxGeometry(2.1, 0.32, 0.14),
      new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.4 }),
    );
    arm.position.x = -1.05;
    this.semaphoreArmPivot.add(arm);
    this.semaphoreArmPivot.rotation.z = -0.65; // Up = GO
    group.add(this.semaphoreArmPivot);

    // Stop line painted across MAIN track at z = -11
    const stopLine = new THREE.Mesh(
      new THREE.BoxGeometry(2.8, 0.06, 0.45),
      new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xca8a04, emissiveIntensity: 0.3 }),
    );
    stopLine.position.set(-3.2, 0.16, -0.5);
    group.add(stopLine);

    this.scene.add(group);
  }

  _buildSwitchIndicator() {
    this.switchGroup = new THREE.Group();
    this.switchGroup.position.set(0, 0.45, -5.0);

    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(1.1, 1.25, 0.25, 16),
      new THREE.MeshStandardMaterial({ color: 0x1e293b }),
    );
    this.switchGroup.add(base);

    this.switchArrowMat = new THREE.MeshStandardMaterial({
      color: 0x38bdf8,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.85,
    });

    const arrowShaft = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.2, 1.5), this.switchArrowMat);
    arrowShaft.position.z = 0.5;
    const arrowTip = new THREE.Mesh(new THREE.ConeGeometry(0.55, 0.9, 4), this.switchArrowMat);
    arrowTip.rotation.x = Math.PI / 2;
    arrowTip.position.z = 1.45;

    this.switchArrow = new THREE.Group();
    this.switchArrow.position.y = 0.22;
    this.switchArrow.add(arrowShaft, arrowTip);
    this.switchGroup.add(this.switchArrow);

    this.scene.add(this.switchGroup);
    this.setSwitchDirection('LEFT');
  }

  _buildCrossingLights() {
    this.crossingBeaconMats = [];
    for (const x of [-11.5, 11.5]) {
      const post = new THREE.Mesh(
        new THREE.CylinderGeometry(0.12, 0.14, 3.2, 8),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc }),
      );
      post.position.set(x, 1.6, 4.2);
      this.scene.add(post);

      const mat = new THREE.MeshStandardMaterial({
        color: 0x450a0a,
        emissive: 0xef4444,
        emissiveIntensity: 0.05,
      });
      this.crossingBeaconMats.push(mat);

      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 12), mat);
      bulb.position.set(x, 3.35, 4.2);
      this.scene.add(bulb);
    }
  }

  setSwitchDirection(dir) {
    this.switchDirection = dir === 'RIGHT' ? 'RIGHT' : 'LEFT';
    const isLeft = this.switchDirection === 'LEFT';
    this.switchArrow.rotation.y = isLeft ? -0.52 : 0.52;
    const hex = isLeft ? 0x38bdf8 : 0xf59e0b;
    this.switchArrowMat.color.setHex(hex);
    this.switchArrowMat.emissive.setHex(hex);
  }

  setSignalState(state) {
    this.signalState = state === 'STOP' ? 'STOP' : 'GO';
    const isStop = this.signalState === 'STOP';
    this.redLampMat.emissiveIntensity = isStop ? 2.0 : 0.05;
    this.greenLampMat.emissiveIntensity = isStop ? 0.05 : 1.8;
    // Horizontal arm = STOP, raised arm = GO
    this.semaphoreArmPivot.rotation.z = isStop ? 0.0 : -0.7;
  }

  updateEffects(timeSec, hasCrossingTrain) {
    this.crossingWarning = hasCrossingTrain;
    const pulse = hasCrossingTrain ? (Math.sin(timeSec * 14) > 0 ? 2.2 : 0.15) : 0.05;
    for (const mat of this.crossingBeaconMats) {
      mat.emissiveIntensity = pulse;
    }
  }
}
