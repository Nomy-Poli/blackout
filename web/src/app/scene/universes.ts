import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export type TileVerdict = 'Pending' | 'Green' | 'Orange' | 'Red' | 'Inconclusive';

const COLOR: Record<TileVerdict, THREE.Color> = {
  Pending: new THREE.Color(0x1c2436),
  Green: new THREE.Color(0x45e08a).multiplyScalar(1.6),
  Orange: new THREE.Color(0xffa24b).multiplyScalar(1.6),
  Red: new THREE.Color(0xff4d5e).multiplyScalar(1.8),
  Inconclusive: new THREE.Color(0x8fa0bc),
};

export const GRID_Y = 42;
const GAP = 1.7;

/** One mini city: a base and a few towers, merged so a thousand of them are one draw call. */
function tileGeometry(): THREE.BufferGeometry {
  const parts = [
    new THREE.BoxGeometry(1.3, 0.12, 1.3).translate(0, 0.06, 0),
    new THREE.BoxGeometry(0.34, 0.9, 0.34).translate(-0.33, 0.57, -0.3),
    new THREE.BoxGeometry(0.4, 0.55, 0.4).translate(0.3, 0.4, -0.28),
    new THREE.BoxGeometry(0.3, 0.7, 0.5).translate(-0.3, 0.47, 0.32),
    new THREE.BoxGeometry(0.36, 0.38, 0.36).translate(0.32, 0.31, 0.32),
  ];
  return mergeGeometries(parts.map((p) => p.toNonIndexed()));
}

/** Every universe of an exploration, as a grid of mini cities floating above the street. */
export class UniverseGrid {
  private mesh: THREE.InstancedMesh | undefined;
  private readonly geometry = tileGeometry();
  private readonly material = new THREE.MeshBasicMaterial({ fog: false });
  private readonly group = new THREE.Group();
  private grow: Float32Array = new Float32Array(0);
  private verdicts: TileVerdict[] = [];
  private selected = -1;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();

  constructor(
    scene: THREE.Scene,
    private readonly reducedMotion: boolean,
  ) {
    this.group.visible = false;
    scene.add(this.group);
  }

  get visible(): boolean {
    return this.group.visible;
  }

  set visible(v: boolean) {
    this.group.visible = v;
  }

  get count(): number {
    return this.verdicts.length;
  }

  /** Width and depth of the grid, for framing the camera. */
  get size(): { cols: number; rows: number; width: number; depth: number } {
    const cols = Math.max(1, Math.ceil(Math.sqrt(this.count * 1.7)));
    const rows = Math.max(1, Math.ceil(this.count / cols));
    return { cols, rows, width: cols * GAP, depth: rows * GAP };
  }

  /** Shows these verdicts; tiles that just got one grow into place. */
  set(verdicts: readonly TileVerdict[], selected: number): void {
    if (!this.mesh || this.mesh.count < verdicts.length || verdicts.length < this.verdicts.length) {
      this.rebuild(Math.max(64, verdicts.length * 2));
    }
    const mesh = this.mesh!;
    const previous = this.verdicts;
    const grow = new Float32Array(Math.max(this.grow.length, verdicts.length));
    grow.set(this.grow.subarray(0, Math.min(this.grow.length, grow.length)));
    verdicts.forEach((v, i) => {
      if (previous[i] !== v) {
        mesh.setColorAt(i, COLOR[v]);
        grow[i] = v === 'Pending' ? 0.25 : this.reducedMotion ? 1 : Math.min(grow[i] || 0.25, 0.25);
      }
    });
    this.grow = grow;
    this.verdicts = [...verdicts];
    this.selected = selected;
    mesh.count = verdicts.length;
    mesh.instanceColor!.needsUpdate = true;
    this.layout();
  }

  /** Index of the mini city under a screen point, if any. */
  pick(raycaster: THREE.Raycaster): number | undefined {
    if (!this.mesh || !this.group.visible) return undefined;
    const hit = raycaster.intersectObject(this.mesh, false)[0];
    return hit?.instanceId;
  }

  tick(dt: number): void {
    if (!this.mesh || !this.group.visible) return;
    let changed = false;
    for (let i = 0; i < this.verdicts.length; i++) {
      const target = this.verdicts[i] === 'Pending' ? 0.25 : 1;
      if (this.grow[i] < target) {
        this.grow[i] = Math.min(target, this.grow[i] + dt * 3);
        changed = true;
      }
    }
    if (changed) this.layout();
  }

  dispose(): void {
    this.group.removeFromParent();
    this.mesh?.dispose();
    this.geometry.dispose();
    this.material.dispose();
  }

  private rebuild(capacity: number): void {
    if (this.mesh) {
      this.group.remove(this.mesh);
      this.mesh.dispose();
    }
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, capacity);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < capacity; i++) this.mesh.setColorAt(i, COLOR.Pending);
    this.group.add(this.mesh);
    this.verdicts = [];
  }

  private layout(): void {
    const mesh = this.mesh!;
    const { cols, width, depth } = this.size;
    for (let i = 0; i < this.verdicts.length; i++) {
      const x = (i % cols) * GAP - width / 2 + GAP / 2;
      const z = Math.floor(i / cols) * GAP - depth / 2 + GAP / 2 - 10;
      const lift = i === this.selected ? 1.2 : 0;
      this.p.set(x, GRID_Y + lift, z);
      const k = this.grow[i] ?? 1;
      this.s.set(
        i === this.selected ? 1.25 : 1,
        k * (i === this.selected ? 1.6 : 1),
        i === this.selected ? 1.25 : 1,
      );
      mesh.setMatrixAt(i, this.m.compose(this.p, this.q, this.s));
    }
    mesh.instanceMatrix.needsUpdate = true;
  }
}
