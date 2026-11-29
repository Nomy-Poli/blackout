import * as THREE from 'three';

/**
 * Turns the event log into things that move on the street. Nothing here decides an outcome:
 * every actor is spawned by a real event, and every lasting object is drawn from the folded state.
 */

export interface RowRef {
  table: string;
  key: string;
  row?: Record<string, unknown> | null;
}

export interface StoryEvent {
  type: string;
  /** Tables touched, for row events. */
  rows?: string[];
  actor: string;
  correlationId?: string;
  payload?: Record<string, unknown>;
}

export interface StoryFrame {
  seq: number;
  /** Every event up to and including the playhead, for the people on the street. */
  history?: StoryEvent[];
  event?: StoryEvent;
  durable: RowRef[];
  uncommitted: RowRef[];
  memory: RowRef[];
  charges: number;
  verdict?: { name: 'Green' | 'Orange' | 'Red' | 'Inconclusive'; message: string };
}

// Places on the street, in the scene's metres.
const DOOR = new THREE.Vector3(-10.5, 1.3, -9.1);
const ATM = new THREE.Vector3(10.1, 1.5, -9.3);
const CLIENT: Record<string, THREE.Vector3> = {
  A: new THREE.Vector3(-19, 1.1, 5.4),
  B: new THREE.Vector3(1.5, 1.1, 5.4),
};
const VAULT = new THREE.Vector3(-11, 10.5, -3.2);
const SPACING = 2.0;
const STEP = 0.75;
const CUBE = 0.6;
const MEMORY = new THREE.Vector3(-12.6, 2.6, -8.2);
const ROOF = new THREE.Vector3(-10.5, 14.4, -11);
const TABLES = ['Products', 'Orders', 'OutboxMessages', 'IdempotencyRecords'];
const TABLE_LABEL: Record<string, string> = {
  Products: 'Stock',
  Orders: 'Orders',
  OutboxMessages: 'Outbox',
  IdempotencyRecords: 'Keys',
};

const COLORS = {
  durable: 0x54e0c7,
  pending: 0x8b7cff,
  memory: 0xffc86b,
  gold: 0xffc23d,
  red: 0xff4d5e,
  green: 0x45e08a,
  orange: 0xffa24b,
  grey: 0x8fa0bc,
};

interface Transient {
  /** The story waits for this one to finish. */
  blocking?: boolean;
  update(t: number): boolean; // false when finished
  dispose(): void;
}

export class Story {
  private readonly root = new THREE.Group();
  private readonly cubes = new THREE.Group();
  private readonly coinStack = new THREE.Group();
  private readonly marker = new THREE.Group();
  private readonly transients: Transient[] = [];
  private readonly cubeGeo = new THREE.BoxGeometry(CUBE, CUBE, CUBE);
  private readonly coinGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.05, 24);
  private readonly mats = {
    durable: new THREE.MeshStandardMaterial({
      color: 0x0b3b35,
      emissive: COLORS.durable,
      emissiveIntensity: 1.6,
    }),
    pending: new THREE.MeshStandardMaterial({
      color: 0x241d5a,
      emissive: COLORS.pending,
      emissiveIntensity: 1.8,
      transparent: true,
      opacity: 0.55,
    }),
    memory: new THREE.MeshBasicMaterial({
      color: new THREE.Color(COLORS.memory).multiplyScalar(2),
      wireframe: true,
    }),
    gold: new THREE.MeshStandardMaterial({
      color: 0x6b4b10,
      emissive: COLORS.gold,
      emissiveIntensity: 1.4,
      metalness: 0.8,
      roughness: 0.3,
    }),
  };
  private verdictText: THREE.Object3D | undefined;
  private lastSeq = -2;
  private lastCubes = '';
  private lastPositions: THREE.Vector3[] = [];
  private lastVerdict = '';
  private now = 0;

  constructor(
    scene: THREE.Scene,
    private readonly reducedMotion: boolean,
  ) {
    this.cubeGeo.userData['shared'] = true;
    this.coinGeo.userData['shared'] = true;
    Object.values(this.mats).forEach((m) => (m.userData['shared'] = true));
    const frame = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry((TABLES.length - 1) * SPACING + 2, 2.8, 1.4)),
      new THREE.LineBasicMaterial({ color: new THREE.Color(COLORS.durable).multiplyScalar(1.5) }),
    );
    frame.position.copy(VAULT).add(new THREE.Vector3(((TABLES.length - 1) * SPACING) / 2, 1.0, 0));
    frame.userData['pick'] = 'vault';
    this.cubes.userData['pick'] = 'vault';
    this.coinStack.userData['pick'] = 'bank';
    this.root.add(frame, this.cubes, this.coinStack, this.marker);
    scene.add(this.root);
  }

  /** Hidden while the camera looks at the universes, so street labels never cover the grid. */
  set visible(v: boolean) {
    this.root.visible = v;
  }

  set(frame: StoryFrame): void {
    const stepped = frame.seq === this.lastSeq + 1;
    if (!stepped) this.clearTransients();

    const signature = JSON.stringify([
      frame.durable.map((r) => [r.table, r.key, r.row?.['Stock']]),
      frame.uncommitted,
      frame.memory,
    ]);
    if (stepped && frame.event?.type === 'app.crash') this.shatter(this.lastPositions);
    if (signature !== this.lastCubes) {
      this.lastCubes = signature;
      this.drawCubes(frame);
    }
    if (stepped && frame.event && !this.reducedMotion) this.animate(frame.event);
    this.drawCoins(frame.charges);
    this.drawVerdict(frame.verdict);
    this.lastSeq = frame.seq;
  }

  tick(t: number): void {
    this.now = t;
    for (let i = this.transients.length - 1; i >= 0; i--) {
      if (!this.transients[i].update(t)) {
        this.transients[i].dispose();
        this.transients.splice(i, 1);
      }
    }
    if (!this.reducedMotion) {
      this.marker.rotation.y = t * 0.8;
      this.cubes.children.forEach((c, i) => {
        if (c.userData['float'])
          c.position.y = (c.userData['y'] as number) + Math.sin(t * 2 + i) * 0.06;
      });
    }
  }

  busy(): boolean {
    return this.transients.some((t) => t.blocking);
  }

  dispose(): void {
    this.clearTransients();
    this.root.removeFromParent();
    this.root.traverse((o) => disposeObject(o));
    this.cubeGeo.dispose();
    this.coinGeo.dispose();
    Object.values(this.mats).forEach((m) => m.dispose());
  }

  // ---- lasting objects, drawn from state ----

  private drawCubes(frame: StoryFrame): void {
    clear(this.cubes);
    const positions: THREE.Vector3[] = [];
    const summary: string[] = [];
    TABLES.forEach((table, ti) => {
      const x = VAULT.x + ti * SPACING;
      const rows = frame.durable.filter((r) => r.table === table);
      rows.forEach((_, i) => {
        const cube = new THREE.Mesh(this.cubeGeo, this.mats.durable);
        cube.position.set(x + ((i % 2) - 0.5) * STEP, VAULT.y + Math.floor(i / 2) * STEP, VAULT.z);
        this.cubes.add(cube);
      });
      const stock = table === 'Products' ? rows[0]?.row?.['Stock'] : undefined;
      summary.push(stock === undefined ? `${TABLE_LABEL[table]} ${rows.length}` : `Stock ${stock}`);

      frame.uncommitted
        .filter((r) => r.table === table)
        .forEach((_, i) => {
          const cube = new THREE.Mesh(this.cubeGeo, this.mats.pending);
          const y = VAULT.y + 3.4 + Math.floor(i / 2) * STEP;
          cube.position.set(x + ((i % 2) - 0.5) * STEP, y, VAULT.z);
          cube.userData = { float: true, y };
          this.cubes.add(cube);
          positions.push(cube.position.clone());
        });
    });
    const title = label(
      `DATABASE · saved for good · ${summary.join(' · ')}`,
      COLORS.durable,
      0.034,
    );
    title.position.set(VAULT.x + ((TABLES.length - 1) * SPACING) / 2, VAULT.y - 0.9, VAULT.z + 0.8);
    this.cubes.add(title);
    if (frame.uncommitted.length > 0) {
      const l = label('open transaction · not saved yet', COLORS.pending, 0.034);
      l.position.set(VAULT.x + ((TABLES.length - 1) * SPACING) / 2, VAULT.y + 4.6, VAULT.z);
      this.cubes.add(l);
    }

    frame.memory.forEach((_, i) => {
      const cube = new THREE.Mesh(this.cubeGeo, this.mats.memory);
      const y = MEMORY.y;
      cube.position.set(MEMORY.x + i * 0.55, y, MEMORY.z);
      cube.userData = { float: true, y };
      this.cubes.add(cube);
      positions.push(cube.position.clone());
    });
    if (frame.memory.length > 0) {
      const l = label('App memory only', COLORS.memory, 0.03);
      l.position.set(MEMORY.x + 0.5, MEMORY.y + 0.6, MEMORY.z);
      this.cubes.add(l);
    }
    this.lastPositions = positions;
  }

  private drawCoins(count: number): void {
    if (this.coinStack.children.length === count) return;
    clear(this.coinStack, false);
    for (let i = 0; i < count; i++) {
      const coin = new THREE.Mesh(this.coinGeo, this.mats.gold);
      coin.position.set(ATM.x + 0.95, 0.2 + i * 0.07, ATM.z + 0.35);
      this.coinStack.add(coin);
    }
  }

  private drawVerdict(verdict: StoryFrame['verdict']): void {
    const key = verdict ? `${verdict.name}|${verdict.message}` : '';
    if (key === this.lastVerdict) return;
    this.lastVerdict = key;
    clear(this.marker);
    if (this.verdictText) {
      this.verdictText.removeFromParent();
      disposeObject(this.verdictText);
      this.verdictText = undefined;
    }
    if (!verdict) return;
    const color =
      verdict.name === 'Red'
        ? COLORS.red
        : verdict.name === 'Orange'
          ? COLORS.orange
          : verdict.name === 'Green'
            ? COLORS.green
            : COLORS.grey;
    // Just above the bank sign, so it is in view from the street and from the bank camera.
    const at = new THREE.Vector3(0.4, 5.5, -8.6);
    if (verdict.name === 'Red') {
      this.marker.add(
        new THREE.Mesh(
          new THREE.CylinderGeometry(0.4, 0.4, 0.08, 32).rotateX(Math.PI / 2),
          new THREE.MeshStandardMaterial({
            color: 0x400a10,
            emissive: color,
            emissiveIntensity: 1.1,
            metalness: 0.7,
            roughness: 0.3,
          }),
        ),
      );
      this.marker.position.copy(at);
    }
    // The caption stays still while the coin turns.
    // The verdict text is said by the customer at the cash machine (cast.ts).
    this.verdictText = new THREE.Group();
    void color;
    this.verdictText.position.copy(at).add(new THREE.Vector3(0, 1.1, 0));
    this.root.add(this.verdictText);
  }

  // ---- short animations, one per event ----

  private animate(e: StoryEvent): void {
    switch (e.type) {
      case 'payment.deduplicated':
        this.pulse(ATM, COLORS.durable, 'same key: not charged again');
        break;
      case 'payment.declined':
        this.pulse(ATM, COLORS.grey, 'card declined');
        break;
      case 'payment.replylost':
        this.pulse(ATM, COLORS.red, 'answer lost on the way');
        break;
      case 'payment.charged':
        // Charged from the till: the coin flies to the bank. The outbox courier walks instead (cast.ts).
        if (e.correlationId !== 'worker') {
          this.fly(
            new THREE.Mesh(
              unshared(this.coinGeo.clone().rotateX(Math.PI / 2)),
              unshared(this.mats.gold.clone()),
            ),
            new THREE.Vector3(-6.4, 1.4, -11.9),
            ATM.clone().setZ(-8.9),
            3.0,
            0,
            false,
            // Out through the shop window, along the pavement in plain view, into the cash machine.
            [
              new THREE.Vector3(-6.4, 2.4, -8.6),
              new THREE.Vector3(-2, 3.4, -6.4),
              new THREE.Vector3(6, 3.4, -6.4),
            ],
          );
        }
        break;
      case 'tx.committed':
        this.pulse(VAULT.clone().add(new THREE.Vector3(2.2, 2.4, 0)), COLORS.durable, 'committed');
        break;
      case 'tx.rolledback':
        this.pulse(VAULT.clone().add(new THREE.Vector3(2.2, 3.2, 0)), COLORS.grey, 'rolled back');
        break;
      default:
        break;
    }
  }

  /** Moves an object along an arc, optionally leaving a trail. */
  private fly(
    obj: THREE.Object3D,
    from: THREE.Vector3,
    to: THREE.Vector3,
    seconds: number,
    height: number,
    trail: boolean,
    via: THREE.Vector3[] = [],
  ): void {
    const start = this.now;
    const ghosts: THREE.Mesh[] = [];
    this.root.add(obj);
    // Through waypoints when given (so the path stays in front of the buildings), else a simple arc.
    const curve = via.length
      ? new THREE.CatmullRomCurve3([from, ...via, to], false, 'centripetal')
      : null;
    const at = (k: number) =>
      curve
        ? curve.getPoint(k * k * (3 - 2 * k))
        : new THREE.Vector3()
            .lerpVectors(from, to, k)
            .setY(from.y + (to.y - from.y) * k + Math.sin(Math.PI * k) * height);
    this.transients.push({
      blocking: true,
      update: (t) => {
        const k = Math.min(1, (t - start) / seconds);
        obj.position.copy(at(k));
        obj.rotation.y += 0.15;
        if (trail && k < 1 && obj instanceof THREE.Mesh) {
          const g = new THREE.Mesh(obj.geometry, (obj.material as THREE.Material).clone());
          (g.material as THREE.MeshBasicMaterial).transparent = true;
          g.position.copy(obj.position);
          g.scale.setScalar(0.6);
          g.userData['born'] = t;
          this.root.add(g);
          ghosts.push(g);
        }
        for (const g of ghosts) {
          const age = t - (g.userData['born'] as number);
          (g.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.6 - age * 1.5);
        }
        return k < 1 || ghosts.some((g) => t - (g.userData['born'] as number) < 0.4);
      },
      dispose: () => {
        obj.removeFromParent();
        disposeObject(obj);
        for (const g of ghosts) {
          g.removeFromParent();
          (g.material as THREE.Material).dispose();
        }
      },
    });
  }

  /** A ring that grows and fades, with a short caption. */
  private pulse(at: THREE.Vector3, color: number, text: string): void {
    const start = this.now;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.35, 0.45, 32),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(color).multiplyScalar(2),
        transparent: true,
        side: THREE.DoubleSide,
      }),
    );
    ring.position.copy(at);
    const caption = label(text, color, 0.032);
    caption.position.copy(at).add(new THREE.Vector3(0, 0.8, 0));
    this.root.add(ring, caption);
    this.transients.push({
      update: (t) => {
        const k = (t - start) / 1.6;
        ring.scale.setScalar(1 + k * 2.5);
        ring.lookAt(at.clone().add(new THREE.Vector3(0, 0, 1)));
        (ring.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - k);
        (caption.material as THREE.SpriteMaterial).opacity = Math.max(
          0,
          Math.min(1, 2.2 - k * 1.4),
        );
        return k < 1.6;
      },
      dispose: () => {
        ring.removeFromParent();
        caption.removeFromParent();
        disposeObject(ring);
        disposeObject(caption);
      },
    });
  }

  /** Unsaved rows break apart when the power goes. */
  private shatter(points: THREE.Vector3[]): void {
    if (this.reducedMotion || points.length === 0) return;
    const start = this.now;
    const n = points.length * 14;
    const shards = new THREE.InstancedMesh(
      new THREE.TetrahedronGeometry(0.09),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(COLORS.pending).multiplyScalar(2),
        transparent: true,
      }),
      n,
    );
    const velocity = Array.from({ length: n }, (_, i) => {
      const a = i * 2.399;
      return new THREE.Vector3(
        Math.cos(a) * (1 + (i % 5) * 0.4),
        1.5 + (i % 7) * 0.4,
        Math.sin(a) * (1 + (i % 3) * 0.5),
      );
    });
    const m = new THREE.Matrix4();
    this.root.add(shards);
    this.transients.push({
      update: (t) => {
        const s = t - start;
        for (let i = 0; i < n; i++) {
          const p = points[Math.floor(i / 14)]
            .clone()
            .addScaledVector(velocity[i], s)
            .add(new THREE.Vector3(0, -4.9 * s * s, 0));
          m.makeRotationX(s * 6 + i).setPosition(p);
          shards.setMatrixAt(i, m);
        }
        shards.instanceMatrix.needsUpdate = true;
        (shards.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - s / 1.4);
        return s < 1.4;
      },
      dispose: () => {
        shards.removeFromParent();
        disposeObject(shards);
      },
    });
  }

  private clearTransients(): void {
    for (const t of this.transients) t.dispose();
    this.transients.length = 0;
  }
}

// ---- small builders ----

function unshared<T extends { userData: Record<string, unknown> }>(x: T): T {
  x.userData = {};
  return x;
}

function orb(color: number): THREE.Mesh {
  return new THREE.Mesh(
    new THREE.SphereGeometry(0.22, 20, 14),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(3) }),
  );
}

export function drone(): THREE.Group {
  const g = new THREE.Group();
  const dark = new THREE.MeshStandardMaterial({ color: 0x1a1c20, metalness: 0.6, roughness: 0.4 });
  g.add(new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, 0.5), dark));
  const envelope = new THREE.Mesh(
    new THREE.BoxGeometry(0.36, 0.04, 0.24),
    new THREE.MeshBasicMaterial({ color: 0xf4f1ea }),
  );
  envelope.position.y = -0.12;
  g.add(envelope);
  const rotor = new THREE.MeshBasicMaterial({ color: 0x9aa4b2, transparent: true, opacity: 0.5 });
  for (const [x, z] of [
    [-0.32, -0.32],
    [0.32, -0.32],
    [-0.32, 0.32],
    [0.32, 0.32],
  ]) {
    const r = new THREE.Mesh(new THREE.CircleGeometry(0.2, 16).rotateX(-Math.PI / 2), rotor);
    r.position.set(x, 0.1, z);
    g.add(r);
  }
  const blink = new THREE.Mesh(
    new THREE.SphereGeometry(0.05),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(COLORS.green).multiplyScalar(3) }),
  );
  blink.position.set(0, 0.1, 0.27);
  g.add(blink);
  return g;
}

/** A text sprite that keeps its size on screen, like a game label. Height is a fraction of the view. */
export function label(text: string, color: number, height: number): THREE.Sprite {
  const c = document.createElement('canvas');
  const g = c.getContext('2d')!;
  const font = '600 44px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  g.font = font;
  const w = Math.ceil(g.measureText(text).width) + 40;
  c.width = w;
  c.height = 72;
  g.font = font;
  g.fillStyle = 'rgba(7,10,18,0.78)';
  g.beginPath();
  g.roundRect(0, 0, w, 72, 16);
  g.fill();
  g.fillStyle = `#${new THREE.Color(color).getHexString()}`;
  g.textBaseline = 'middle';
  g.fillText(text, 20, 38);
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map,
      transparent: true,
      depthTest: false,
      fog: false,
      sizeAttenuation: false,
    }),
  );
  sprite.renderOrder = 10;
  sprite.scale.set((height * w) / 72, height, 1);
  return sprite;
}

function clear(group: THREE.Group, deep = true): void {
  for (const child of [...group.children]) {
    child.removeFromParent();
    if (deep || child instanceof THREE.Sprite) disposeObject(child);
  }
}

export function disposeObject(o: THREE.Object3D): void {
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (m.geometry && !m.geometry.userData['shared']) m.geometry.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) {
      if (mat.userData['shared']) continue;
      for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
      mat.dispose();
    }
  });
}
