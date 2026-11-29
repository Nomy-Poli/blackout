import * as THREE from 'three';

/**
 * Cartoon people built in code: toon shading with an ink outline, jointed limbs, and a handful of poses.
 * They only act out events from the log; they never decide anything.
 */

export interface Look {
  skin: number;
  hair: number;
  hairStyle: 'long' | 'short';
  top: number;
  sleeves: number;
  /** A dress (with an optional bow) or trousers. */
  bottom: { kind: 'dress'; color: number; bow?: number } | { kind: 'trousers'; color: number };
  shoes: number;
  apron?: number;
  cap?: number;
  height: number;
}

export type Pose = 'idle' | 'walk' | 'reach' | 'happy' | 'helpless' | 'sad' | 'collapsed';
export type Hold = 'none' | 'product' | 'bag' | 'money' | 'letter';

export const LOOKS = {
  /** Inspired by Naomi's illustration: blue pinafore dress with a bow, cream sleeves, long honey hair. */
  naomi: {
    skin: 0xf3c9a8,
    hair: 0xc98d52,
    hairStyle: 'long',
    top: 0x86a6d6,
    sleeves: 0xeedfca,
    bottom: { kind: 'dress', color: 0x86a6d6, bow: 0x86a6d6 },
    shoes: 0xeedcc4,
    height: 1.68,
  },
  second: {
    skin: 0xc68e63,
    hair: 0x2b1d14,
    hairStyle: 'short',
    top: 0x3f7a55,
    sleeves: 0x3f7a55,
    bottom: { kind: 'trousers', color: 0x2c3442 },
    shoes: 0x1d1d1f,
    height: 1.76,
  },
  courier: {
    skin: 0xd9a27c,
    hair: 0x1f1712,
    hairStyle: 'short',
    top: 0x2f5fb3,
    sleeves: 0x2f5fb3,
    bottom: { kind: 'trousers', color: 0x1f2a3d },
    shoes: 0x151517,
    cap: 0x2f5fb3,
    height: 1.74,
  },
  /** After a restart a different person is on duty, so nobody thinks the first one got up again. */
  cashier2: {
    skin: 0x9c6b48,
    hair: 0xd9b26a,
    hairStyle: 'short',
    top: 0xdfe8f2,
    sleeves: 0xdfe8f2,
    bottom: { kind: 'trousers', color: 0x4a3b2e },
    shoes: 0x2a1d14,
    apron: 0x2f9e5b,
    cap: 0x2f9e5b,
    height: 1.72,
  },
  courier2: {
    skin: 0xf0c6a0,
    hair: 0x8a3b1e,
    hairStyle: 'short',
    top: 0xb8322e,
    sleeves: 0xb8322e,
    bottom: { kind: 'trousers', color: 0x2a2a2e },
    shoes: 0xe9e4da,
    cap: 0xb8322e,
    height: 1.8,
  },
  cashier: {
    skin: 0xe6b48e,
    hair: 0x3a2a1e,
    hairStyle: 'short',
    top: 0xf4f2ee,
    sleeves: 0xf4f2ee,
    bottom: { kind: 'trousers', color: 0x22252b },
    shoes: 0x151517,
    apron: 0xff6a1a,
    cap: 0xff6a1a,
    height: 1.78,
  },
} satisfies Record<string, Look>;

const gradient = (() => {
  const t = new THREE.DataTexture(new Uint8Array([90, 170, 255]), 3, 1, THREE.RedFormat);
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.needsUpdate = true;
  return t;
})();

export class Person {
  readonly root = new THREE.Group();
  pose: Pose = 'idle';
  private hold: Hold = 'none';
  private readonly materials: THREE.Material[] = [];
  private readonly body = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly kneeL = new THREE.Group();
  private readonly kneeR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly elbowL = new THREE.Group();
  private readonly elbowR = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly props: Record<Exclude<Hold, 'none'>, THREE.Object3D>;
  private fall = 0;
  /** Advances with distance walked, so feet never slide: one stride per 0.7 m. */
  private stride = 0;
  private phase = Math.random() * 10;

  constructor(readonly look: Look) {
    const s = look.height / 1.7;
    this.root.add(this.body);
    this.body.scale.setScalar(s);
    const skin = this.toon(look.skin);
    const hair = this.toon(look.hair);
    const top = this.toon(look.top);
    const sleeves = this.toon(look.sleeves);
    const lower = this.toon(look.bottom.color);
    const shoes = this.toon(look.shoes);
    const dark = this.toon(0x1c1a1a);

    // Legs: hip pivot, then knee pivot.
    for (const [leg, knee, x] of [
      [this.legL, this.kneeL, -0.085],
      [this.legR, this.kneeR, 0.085],
    ] as const) {
      leg.position.set(x, 0.9, 0);
      const thighMat = look.bottom.kind === 'trousers' ? lower : skin;
      leg.add(this.part(new THREE.CapsuleGeometry(0.062, 0.36, 4, 10), thighMat, 0, -0.22, 0));
      knee.position.y = -0.44;
      leg.add(knee);
      knee.add(
        this.part(
          new THREE.CapsuleGeometry(0.052, 0.34, 4, 10),
          look.bottom.kind === 'trousers' ? lower : skin,
          0,
          -0.2,
          0,
        ),
      );
      const shoe = this.part(new THREE.BoxGeometry(0.1, 0.07, 0.2), shoes, 0, -0.43, 0.04);
      knee.add(shoe);
      this.body.add(leg);
    }

    // Torso, and either a flared skirt or a belt line.
    this.body.add(
      this.part(new THREE.CapsuleGeometry(0.14, 0.36, 4, 14), top, 0, 1.2, 0, [1, 1, 0.78]),
    );
    if (look.bottom.kind === 'dress') {
      const skirt = new THREE.LatheGeometry(
        // Bottom to top, so the faces point outwards.
        [
          new THREE.Vector2(0.34, 0.5),
          new THREE.Vector2(0.3, 0.62),
          new THREE.Vector2(0.2, 0.86),
          new THREE.Vector2(0.15, 0.98),
        ],
        24,
      );
      const skirtMat = this.toon(look.bottom.color);
      skirtMat.side = THREE.DoubleSide;
      this.body.add(this.part(skirt, skirtMat, 0, 0, 0, [1, 1, 0.85]));
      if (look.bottom.bow) {
        const bow = this.toon(look.bottom.bow);
        this.body.add(
          this.part(
            new THREE.TorusGeometry(0.155, 0.03, 8, 24).rotateX(Math.PI / 2),
            bow,
            0,
            0.98,
            0,
            [1, 1, 0.85],
          ),
        );
        for (const side of [-1, 1]) {
          this.body.add(
            this.part(
              new THREE.TorusGeometry(0.045, 0.02, 6, 12),
              bow,
              0.12 + side * 0.05,
              0.98,
              0.1,
              [1, 0.7, 0.6],
            ),
          );
        }
        this.body.add(this.part(new THREE.BoxGeometry(0.03, 0.14, 0.02), bow, 0.14, 0.9, 0.12));
      }
      // Pinafore straps over cream sleeves.
      for (const side of [-1, 1])
        this.body.add(this.part(new THREE.BoxGeometry(0.05, 0.3, 0.24), top, side * 0.09, 1.3, 0));
    } else {
      this.body.add(
        this.part(new THREE.CylinderGeometry(0.15, 0.15, 0.2, 14), lower, 0, 0.95, 0, [1, 1, 0.8]),
      );
    }
    if (look.apron) {
      this.body.add(
        this.part(new THREE.BoxGeometry(0.28, 0.6, 0.02), this.toon(look.apron), 0, 1.0, 0.12),
      );
    }

    // Arms: shoulder pivot, then elbow pivot, with a hand.
    for (const [arm, elbow, x] of [
      [this.armL, this.elbowL, -0.2],
      [this.armR, this.elbowR, 0.2],
    ] as const) {
      arm.position.set(x, 1.4, 0);
      arm.add(this.part(new THREE.CapsuleGeometry(0.05, 0.22, 4, 10), sleeves, 0, -0.14, 0));
      elbow.position.y = -0.29;
      arm.add(elbow);
      elbow.add(this.part(new THREE.CapsuleGeometry(0.045, 0.2, 4, 10), sleeves, 0, -0.12, 0));
      elbow.add(this.part(new THREE.SphereGeometry(0.05, 12, 10), skin, 0, -0.27, 0));
      this.body.add(arm);
    }

    // Head with simple cartoon features and hair.
    this.head.position.y = 1.6;
    this.body.add(this.head);
    this.body.add(this.part(new THREE.CylinderGeometry(0.045, 0.05, 0.1, 10), skin, 0, 1.5, 0));
    this.head.add(this.part(new THREE.SphereGeometry(0.13, 20, 16), skin, 0, 0.02, 0, [1, 1.1, 1]));
    for (const side of [-1, 1]) {
      this.head.add(
        this.part(
          new THREE.SphereGeometry(0.02, 8, 8),
          dark,
          side * 0.045,
          0.04,
          0.115,
          [1, 1.2, 0.6],
          false,
        ),
      );
    }
    this.head.add(
      this.part(
        new THREE.TorusGeometry(0.035, 0.009, 6, 12, Math.PI),
        this.toon(0xb5525f),
        0,
        -0.035,
        0.118,
        [1, 1, 1],
        false,
      ).rotateZ(Math.PI),
    );
    this.head.add(
      this.part(
        new THREE.SphereGeometry(0.138, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55),
        hair,
        0,
        0.04,
        -0.005,
        [1, 1.1, 1.02],
      ),
    );
    if (look.hairStyle === 'long') {
      // Long wavy hair falling past the shoulders.
      const back = new THREE.LatheGeometry(
        // Points go bottom to top so the faces point outwards.
        [0.13, 0.14, 0.15, 0.155, 0.16, 0.15]
          .map((r, i) => new THREE.Vector2(r + Math.sin(i * 1.7) * 0.012, 0.05 - i * 0.09))
          .reverse(),
        20,
        Math.PI * 0.62,
        Math.PI * 1.76,
      );
      // An open shell: drawn from both sides and without an ink outline, which would show from inside.
      const hairBack = this.toon(look.hair);
      hairBack.side = THREE.DoubleSide;
      this.head.add(this.part(back, hairBack, 0, 0, -0.01, [1, 1, 1], false));
      for (const side of [-1, 1]) {
        this.head.add(
          this.part(
            new THREE.CapsuleGeometry(0.035, 0.32, 4, 8),
            hair,
            side * 0.12,
            -0.17,
            0.04,
          ).rotateZ(side * 0.12),
        );
      }
    }
    if (look.cap) {
      const cap = this.toon(look.cap);
      this.head.add(
        this.part(
          new THREE.SphereGeometry(0.142, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.42),
          cap,
          0,
          0.05,
          0,
        ),
      );
      this.head.add(
        this.part(
          new THREE.CylinderGeometry(0.1, 0.1, 0.015, 16, 1, false, -Math.PI / 2, Math.PI),
          cap,
          0,
          0.09,
          0.1,
        ),
      );
    }

    // Things to hold, all in the right hand.
    const hand = new THREE.Vector3(0, -0.3, 0.04);
    const box = new THREE.Group();
    box.add(this.part(new THREE.BoxGeometry(0.2, 0.24, 0.14), this.toon(0xf2ead8), 0, 0, 0));
    box.add(
      this.part(
        new THREE.CylinderGeometry(0.05, 0.08, 0.08, 12),
        this.toon(0xffc86b, 0.8),
        0,
        0.16,
        0,
      ),
    );
    const bag = new THREE.Group();
    bag.add(this.part(new THREE.BoxGeometry(0.26, 0.3, 0.12), this.toon(0xff6a1a), 0, -0.12, 0));
    bag.add(
      this.part(
        new THREE.CylinderGeometry(0.06, 0.06, 0.18, 10),
        this.toon(0x58b84a),
        0.05,
        0.05,
        0,
      ),
    );
    const money = this.part(
      new THREE.SphereGeometry(0.11, 12, 10),
      this.toon(0xe0b84a),
      0,
      -0.08,
      0,
      [1, 1.2, 1],
    );
    const letter = this.part(
      new THREE.BoxGeometry(0.2, 0.13, 0.01),
      this.toon(0xffffff),
      0,
      0,
      0.02,
    );
    this.props = { product: box, bag, money, letter };
    for (const p of Object.values(this.props)) {
      p.position.add(hand);
      p.visible = false;
      this.elbowR.add(p);
    }
  }

  setHold(hold: Hold): void {
    this.hold = hold;
    for (const [k, p] of Object.entries(this.props)) p.visible = k === hold;
  }

  setOpacity(o: number): void {
    this.root.visible = o > 0.01;
    for (const m of this.materials) {
      m.transparent = o < 1;
      m.opacity = o;
    }
  }

  /** Poses are drawn from scratch each frame; `t` is seconds, `moving` says whether the feet are travelling. */
  update(t: number, dt: number, moving: boolean, speed = 0): void {
    if (moving) this.stride += (speed * dt * Math.PI) / 0.7;
    const p = moving ? 'walk' : this.pose;
    const r =
      (v: number, k = 10) =>
      (cur: number) =>
        cur + (v - cur) * Math.min(1, dt * k);
    const set = (o: THREE.Object3D, axis: 'x' | 'y' | 'z', v: number, k?: number) =>
      (o.rotation[axis] = r(v, k)(o.rotation[axis]));
    const w = this.stride;
    let legs = 0;
    let arms = 0;
    let bob = 0;
    this.fall = Math.max(0, Math.min(1, this.fall + (p === 'collapsed' ? dt * 0.85 : -dt * 3)));
    if (p === 'walk') {
      legs = Math.sin(w) * 0.55;
      arms = -Math.sin(w) * 0.45;
      bob = Math.abs(Math.cos(w)) * 0.03;
    }
    set(this.legL, 'x', legs + (p === 'collapsed' ? -1.2 * this.fall : 0));
    set(this.legR, 'x', -legs + (p === 'collapsed' ? -1.2 * this.fall : 0));
    set(
      this.kneeL,
      'x',
      p === 'walk' ? Math.max(0, -Math.sin(w)) * 0.7 : p === 'collapsed' ? 1.6 * this.fall : 0,
    );
    set(
      this.kneeR,
      'x',
      p === 'walk' ? Math.max(0, Math.sin(w)) * 0.7 : p === 'collapsed' ? 1.6 * this.fall : 0,
    );

    const holding = this.hold !== 'none';
    let shoulderL = arms;
    let shoulderR = holding ? -0.35 : -arms;
    let spreadL = 0.08;
    let spreadR = -0.08;
    let elbowL = -0.15;
    let elbowR = holding ? -1.0 : -0.15;
    if (p === 'reach') {
      shoulderR = -1.45;
      elbowR = -0.2;
    } else if (p === 'happy') {
      shoulderL = -2.6 + Math.sin(t * 6) * 0.15;
      spreadL = 0.3;
      if (!holding) {
        shoulderR = -2.6 + Math.sin(t * 6 + 1) * 0.15;
        spreadR = -0.3;
      }
      bob = Math.max(0, Math.sin(t * 6)) * 0.06;
    } else if (p === 'helpless') {
      shoulderL = -0.3;
      shoulderR = holding ? shoulderR : -0.3;
      spreadL = 1.0;
      spreadR = holding ? spreadR : -1.0;
      elbowL = -1.3;
      elbowR = holding ? elbowR : -1.3;
    } else if (p === 'sad') {
      spreadL = 0.02;
      spreadR = -0.02;
    } else if (p === 'collapsed') {
      shoulderL = shoulderR = -0.6 * this.fall;
      spreadL = 0.6 * this.fall;
      spreadR = -0.6 * this.fall;
    }
    set(this.armL, 'x', shoulderL);
    set(this.armR, 'x', shoulderR);
    set(this.armL, 'z', -spreadL);
    set(this.armR, 'z', -spreadR);
    set(this.elbowL, 'x', elbowL);
    set(this.elbowR, 'x', elbowR);

    // Head: looks around when helpless, down when sad.
    set(this.head, 'y', p === 'helpless' ? Math.sin(t * 2.2) * 0.6 : 0, 4);
    set(this.head, 'x', p === 'sad' ? 0.45 : 0, 6);

    // A collapse folds at the knees, then tips over sideways onto the floor.
    const f = this.fall;
    const kneel = Math.min(1, f * 2);
    const tip = Math.max(0, f * 2 - 1);
    this.body.position.y = bob - kneel * 0.42 * (1 - tip) - tip * 0.32;
    this.body.rotation.z = (tip * Math.PI) / 2.1;
    this.body.position.x = tip * 0.35;
    // Idle breathing.
    if (p === 'idle') this.body.position.y += Math.sin(t * 2 + this.phase) * 0.004;
  }

  /** Still moving by itself: falling, or getting up. */
  get settling(): boolean {
    return this.pose === 'collapsed' ? this.fall < 1 : this.fall > 0;
  }

  dispose(): void {
    this.root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    for (const m of this.materials) m.dispose();
  }

  private toon(color: number, emissive = 0): THREE.MeshToonMaterial {
    const m = new THREE.MeshToonMaterial({
      color,
      gradientMap: gradient,
      emissive: new THREE.Color(color),
      emissiveIntensity: 0.12 + emissive,
    });
    this.materials.push(m);
    return m;
  }

  /** A mesh with an ink outline (an inverted shell), placed and scaled. */
  private part(
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    scale: [number, number, number] = [1, 1, 1],
    outline = true,
  ): THREE.Mesh {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    m.scale.set(...scale);
    if (outline) {
      const ink = new THREE.MeshBasicMaterial({ color: 0x15110f, side: THREE.BackSide });
      this.materials.push(ink);
      const shell = new THREE.Mesh(geo, ink);
      shell.scale.setScalar(1.06);
      m.add(shell);
    }
    return m;
  }
}
