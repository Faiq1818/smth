import * as THREE from 'three';

/**
 * Manages Three.js scene, camera, lighting, environment props, and resize loop.
 */
export class SceneManager {
  constructor(container) {
    this.container = container;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0f172a);
    this.scene.fog = new THREE.FogExp2(0x0f172a, 0.011);

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(46, width / height, 0.1, 200);
    this.camera.position.set(0, 31, 30);
    this.camera.lookAt(0, 0, -2);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this._setupLighting();
    this._setupEnvironment();

    this._onResize = this._handleResize.bind(this);
    window.addEventListener('resize', this._onResize);
  }

  _setupLighting() {
    const hemi = new THREE.HemisphereLight(0xbae6fd, 0x1e293b, 0.85);
    this.scene.add(hemi);

    const dir = new THREE.DirectionalLight(0xfffbeb, 1.35);
    dir.position.set(18, 36, 16);
    dir.castShadow = true;
    dir.shadow.mapSize.set(1024, 1024);
    dir.shadow.camera.near = 5;
    dir.shadow.camera.far = 90;
    const d = 34;
    dir.shadow.camera.left = -d;
    dir.shadow.camera.right = d;
    dir.shadow.camera.top = d;
    dir.shadow.camera.bottom = -d;
    this.scene.add(dir);
  }

  _setupEnvironment() {
    // Stylized meadow ground
    const groundGeo = new THREE.PlaneGeometry(140, 140);
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0x1e3a2f,
      roughness: 0.95,
    });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.scene.add(ground);

    // Station platforms on Left (Blue) and Right (Amber) branches
    this._addStation(-15.2, 18, 0x38bdf8, 'KIRI');
    this._addStation(15.2, 18, 0xf59e0b, 'KANAN');

    // Decorative low-poly pine trees away from tracks
    const treeCoords = [
      [-18, -22], [-22, -14], [-14, -26], [-24, 12], [-22, 24],
      [18, -22], [23, -15], [15, -27], [24, 10], [21, 25],
      [0, 14], [-2, 19], [2.5, 22],
    ];
    for (const [x, z] of treeCoords) {
      this._addTree(x, z);
    }
  }

  _addStation(x, z, accentHex) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const platform = new THREE.Mesh(
      new THREE.BoxGeometry(3.2, 0.55, 9),
      new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85 }),
    );
    platform.position.y = 0.275;
    platform.receiveShadow = true;
    platform.castShadow = true;
    group.add(platform);

    const roof = new THREE.Mesh(
      new THREE.BoxGeometry(3.4, 0.25, 7.6),
      new THREE.MeshStandardMaterial({ color: accentHex, roughness: 0.45 }),
    );
    roof.position.y = 2.4;
    roof.castShadow = true;
    group.add(roof);

    const pillarGeo = new THREE.CylinderGeometry(0.12, 0.12, 2.0, 8);
    const pillarMat = new THREE.MeshStandardMaterial({ color: 0xcbd5e1 });
    for (const dz of [-2.8, 0, 2.8]) {
      const p = new THREE.Mesh(pillarGeo, pillarMat);
      p.position.set(0, 1.4, dz);
      p.castShadow = true;
      group.add(p);
    }

    this.scene.add(group);
  }

  _addTree(x, z) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const trunk = new THREE.Mesh(
      new THREE.CylinderGeometry(0.25, 0.35, 1.4, 6),
      new THREE.MeshStandardMaterial({ color: 0x78350f }),
    );
    trunk.position.y = 0.7;
    trunk.castShadow = true;
    group.add(trunk);

    const foliage = new THREE.Mesh(
      new THREE.ConeGeometry(1.35, 3.2, 7),
      new THREE.MeshStandardMaterial({ color: 0x166534, roughness: 0.9 }),
    );
    foliage.position.y = 2.6;
    foliage.castShadow = true;
    group.add(foliage);

    this.scene.add(group);
  }

  _handleResize() {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    this.renderer.dispose();
  }
}
