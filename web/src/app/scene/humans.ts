import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import type { Hold, Pose } from './people';

/**
 * Realistic game characters: CC0 bodies and animations by Quaternius (docs/ASSETS.md), dressed here in modern,
 * modest clothes that cover the whole body. Clothes are built from the body's own skinned surface, so they move
 * with every animation. Nothing here decides anything: the cast tells each person where to be and what to do.
 */

export interface HumanLook {
  body: 'female' | 'male';
  skin: 'light' | 'dark';
  hair: 'long' | 'parted' | 'buzzed';
  beard?: boolean;
  hairColor: number;
  /** Long-sleeved top; for a pinafore dress, the cream shirt underneath. */
  top: number;
  pinafore?: number;
  skirt?: number;
  trousers?: number;
  shoes: number;
  apron?: number;
  height: number;
}

export const HUMAN_LOOKS = {
  /** After Naomi's illustration: light blue pinafore dress with a bow, cream long sleeves, honey hair, beige shoes. */
  naomi: {
    body: 'female',
    skin: 'light',
    hair: 'long',
    hairColor: 0xd29a5c,
    top: 0xf0e2cc,
    pinafore: 0x8eb0de,
    skirt: 0x8eb0de,
    shoes: 0xe8d6bc,
    height: 1.68,
  },
  second: {
    body: 'male',
    skin: 'dark',
    hair: 'buzzed',
    hairColor: 0x1e1712,
    top: 0x3f7a55,
    trousers: 0x2c3442,
    shoes: 0x1d1d1f,
    height: 1.78,
  },
  cashier: {
    body: 'male',
    skin: 'light',
    hair: 'parted',
    hairColor: 0x3a2a1e,
    top: 0xf4f2ee,
    trousers: 0x22252b,
    shoes: 0x151517,
    apron: 0xff6a1a,
    height: 1.78,
  },
  cashier2: {
    body: 'male',
    skin: 'dark',
    hair: 'buzzed',
    beard: true,
    hairColor: 0x2a1f18,
    top: 0xdfe8f2,
    trousers: 0x4a3b2e,
    shoes: 0x2a1d14,
    apron: 0x2f9e5b,
    height: 1.74,
  },
  courier: {
    body: 'male',
    skin: 'light',
    hair: 'buzzed',
    hairColor: 0x2b1d14,
    top: 0x2f5fb3,
    trousers: 0x1f2a3d,
    shoes: 0x151517,
    height: 1.76,
  },
  courier2: {
    body: 'male',
    skin: 'light',
    hair: 'parted',
    hairColor: 0x8a3b1e,
    top: 0xb8322e,
    trousers: 0x2a2a2e,
    shoes: 0xe9e4da,
    height: 1.8,
  },
} satisfies Record<string, HumanLook>;

const CLIP: Record<Pose | 'walk', string> = {
  idle: 'Idle_Loop',
  walk: 'Walk_Loop',
  reach: 'PickUp_Table',
  happy: 'Idle_Talking_Loop',
  helpless: 'Idle_Talking_Loop',
  sad: 'Idle_Loop',
  collapsed: 'Death01',
};
/** Natural speed of the walk clip in metres per second, so feet do not slide. */
const WALK_CLIP_SPEED = 1.35;
/** Above this speed people jog instead of walking faster. */
const JOG_FROM = 2.4;
const JOG_CLIP_SPEED = 3.0;

const TORSO = ['spine_01', 'spine_02', 'spine_03', 'clavicle_l', 'clavicle_r'];
const ARMS = ['upperarm_l', 'upperarm_r', 'lowerarm_l', 'lowerarm_r'];
const HIPS = ['pelvis'];
const LEGS = ['thigh_l', 'thigh_r', 'calf_l', 'calf_r'];
const FEET = ['foot_l', 'foot_r', 'ball_l', 'ball_r', 'ball_leaf_l', 'ball_leaf_r'];

export class PeopleKit {
  private constructor(
    private readonly bodies: Record<'female' | 'male', GLTF>,
    private readonly hair: Record<string, GLTF>,
    private readonly skins: Record<string, THREE.Texture>,
    private readonly clips: THREE.AnimationClip[],
  ) {}

  static async load(baseUrl: string): Promise<PeopleKit> {
    const loader = new GLTFLoader();
    const at = (f: string) => new URL(`people/${f}`, baseUrl).href;
    const tex = new THREE.TextureLoader();
    const skin = (f: string) => {
      const t = tex.load(at(f));
      t.flipY = false;
      t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    const [female, male, long, parted, buzzed, beard, anims] = await Promise.all(
      [
        'Superhero_Female_FullBody.gltf',
        'Superhero_Male_FullBody.gltf',
        'Hair_Long.gltf',
        'Hair_SimpleParted.gltf',
        'Hair_Buzzed.gltf',
        'Hair_Beard.gltf',
        'animations.glb',
      ].map((f) => loader.loadAsync(at(f))),
    );
    // Walk in place: the cast moves people; the clip must not carry them away.
    const clips = anims.animations.map((c) => {
      c.tracks = c.tracks.filter(
        (t) => !(t.name.startsWith('root.') && t.name.endsWith('.position')),
      );
      return c;
    });
    return new PeopleKit(
      { female, male },
      { long, parted, buzzed, beard },
      {
        'female-light': skin('T_Superhero_Female_Light_BaseColor.webp'),
        'male-light': skin('T_Superhero_Male_Light.webp'),
      },
      clips,
    );
  }

  create(look: HumanLook): Human {
    return new Human(look, this);
  }

  /** @internal */
  build(look: HumanLook): {
    root: THREE.Group;
    mixer: THREE.AnimationMixer;
    actions: Map<string, THREE.AnimationAction>;
    hand: THREE.Object3D;
    materials: THREE.Material[];
  } {
    const scene = SkeletonUtils.clone(this.bodies[look.body].scene) as THREE.Group;
    const materials: THREE.Material[] = [];
    let body!: THREE.SkinnedMesh;
    scene.traverse((o) => {
      // The body is the largest skinned mesh (the others are eyes and eyebrows).
      const sm = o as THREE.SkinnedMesh;
      if (
        sm.isSkinnedMesh &&
        (!body ||
          sm.geometry.getAttribute('position').count > body.geometry.getAttribute('position').count)
      )
        body = sm;
      if ((o as THREE.Mesh).isMesh) {
        const m = o as THREE.Mesh;
        m.material = (m.material as THREE.Material).clone();
        materials.push(m.material as THREE.Material);
        m.frustumCulled = false;
        if (o.name === 'Eyebrows')
          (m.material as THREE.MeshStandardMaterial).color
            .setHex(look.hairColor)
            .multiplyScalar(0.7);
      }
    });
    const skinMat = body.material as THREE.MeshStandardMaterial;
    if (look.skin === 'light') skinMat.map = this.skins[`${look.body}-light`];

    const bones = new Map(body.skeleton.bones.map((b) => [b.name, b]));
    const wear = (
      names: string[],
      color: number,
      offset: number,
      range?: [number, number],
      reach = true,
    ) => {
      const g = garment(body, new Set(names), offset, range, reach);
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0 });
      materials.push(m);
      const mesh = new THREE.SkinnedMesh(g, m);
      mesh.userData['own'] = true;
      mesh.frustumCulled = false;
      mesh.bind(body.skeleton, body.bindMatrix);
      body.parent!.add(mesh);
      return mesh;
    };

    // Everything below the neck is covered: long sleeves to the wrist, then skirt or trousers, then shoes.
    wear([...TORSO, ...ARMS], look.top, 0.014);
    if (look.pinafore) wear(TORSO, look.pinafore, 0.024, [0.95, 1.42], false);
    if (look.skirt) {
      wear([...HIPS, 'spine_01'], look.skirt, 0.02);
      body.parent!.add(skirt(body, bones, look.skirt, materials));
      wear(LEGS, 0xd9b99a, 0.006, [0, 0.6]); // opaque tights below the skirt
    } else {
      // Trousers reach up under the shirt hem, so no skin shows at the waist.
      wear([...HIPS, 'spine_01', ...LEGS], look.trousers ?? 0x333333, 0.012);
    }
    wear(FEET, look.shoes, 0.018);
    if (look.apron) body.parent!.add(apron(body, bones, look.apron, materials));

    // Hair, bound to this body's skeleton by bone name.
    const addHair = (g: GLTF, color: number) => {
      const copy = SkeletonUtils.clone(g.scene);
      // Collect first: moving meshes while traversing would skip some.
      const found: THREE.SkinnedMesh[] = [];
      copy.traverse(
        (o) => (o as THREE.SkinnedMesh).isSkinnedMesh && found.push(o as THREE.SkinnedMesh),
      );
      found.forEach((h) => {
        const mat = (h.material as THREE.MeshStandardMaterial).clone();
        mat.color.setHex(color);
        materials.push(mat);
        h.material = mat;
        h.frustumCulled = false;
        h.bind(
          new THREE.Skeleton(
            h.skeleton.bones.map((b) => bones.get(b.name) ?? b),
            h.skeleton.boneInverses,
          ),
          h.bindMatrix,
        );
        body.parent!.add(h);
      });
    };
    addHair(this.hair[look.hair], look.hairColor);
    if (look.beard) addHair(this.hair['beard'], look.hairColor);

    const root = new THREE.Group();
    scene.scale.setScalar(look.height / 1.77);
    root.add(scene);
    const mixer = new THREE.AnimationMixer(scene);
    const actions = new Map(this.clips.map((c) => [c.name, mixer.clipAction(c)]));
    for (const name of ['PickUp_Table', 'Death01', 'Hit_Chest']) {
      const a = actions.get(name);
      if (a) {
        a.setLoop(THREE.LoopOnce, 1);
        a.clampWhenFinished = true;
      }
    }
    return { root, mixer, actions, hand: bones.get('hand_r')!, materials };
  }
}

export class Human {
  readonly root: THREE.Group;
  pose: Pose = 'idle';
  private readonly mixer: THREE.AnimationMixer;
  private readonly actions: Map<string, THREE.AnimationAction>;
  private readonly materials: THREE.Material[];
  private readonly props: Record<Exclude<Hold, 'none'>, THREE.Object3D>;
  private current?: THREE.AnimationAction;
  private currentName = '';

  constructor(
    readonly look: HumanLook,
    kit: PeopleKit,
  ) {
    const b = kit.build(look);
    this.root = b.root;
    this.mixer = b.mixer;
    this.actions = b.actions;
    this.materials = b.materials;
    this.props = makeProps(this.materials);
    for (const p of Object.values(this.props)) {
      p.visible = false;
      b.hand.add(p);
    }
    this.play('Idle_Loop', 0);
  }

  setHold(hold: Hold): void {
    for (const [k, p] of Object.entries(this.props)) p.visible = k === hold;
  }

  setOpacity(o: number): void {
    this.root.visible = o > 0.01;
    for (const m of this.materials) {
      m.transparent = o < 1;
      m.opacity = o;
    }
  }

  get settling(): boolean {
    const a = this.current;
    return !!a && a.loop === THREE.LoopOnce && a.isRunning();
  }

  update(_t: number, dt: number, moving: boolean, speed = 0): void {
    const name = moving
      ? CLIP.walk
      : this.pose === 'collapsed'
        ? this.collapseClip()
        : CLIP[this.pose];
    if (name !== this.currentName) this.play(name, 0.25);
    if (this.current && name === CLIP.walk)
      this.current.timeScale = Math.max(0.6, speed / WALK_CLIP_SPEED);
    this.mixer.update(dt);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.root.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      // Body and hair geometry is shared with the kit; only garments made for this person are disposed.
      if (m.isMesh && m.userData['own']) m.geometry.dispose();
    });
    for (const m of this.materials) m.dispose();
  }

  /** Clutches the chest, then falls. */
  private collapseClip(): string {
    if (this.currentName === 'Hit_Chest') {
      const a = this.actions.get('Hit_Chest')!;
      return a.isRunning() ? 'Hit_Chest' : 'Death01';
    }
    return this.currentName === 'Death01' ? 'Death01' : 'Hit_Chest';
  }

  private play(name: string, fade: number): void {
    const next = this.actions.get(name);
    if (!next) return;
    next.reset();
    next.enabled = true;
    next.setEffectiveWeight(1);
    if (this.current && fade > 0) next.crossFadeFrom(this.current, fade, false);
    else this.current?.stop();
    next.play();
    this.current = next;
    this.currentName = name;
  }
}

/**
 * A copy of the body surface where the given bones dominate, smoothed so it reads as cloth rather than skin,
 * then pushed out along the normals. `reach` grows the piece by one ring of triangles so neighbouring
 * garments overlap and no skin shows at the seams.
 */
function garment(
  body: THREE.SkinnedMesh,
  bones: Set<string>,
  offset: number,
  range?: [number, number],
  reach = true,
  smooth = 8,
): THREE.BufferGeometry {
  const src = body.geometry;
  const pos = src.getAttribute('position');
  const nor = src.getAttribute('normal');
  const idx = src.getAttribute('skinIndex');
  const wgt = src.getAttribute('skinWeight');
  const names = body.skeleton.bones.map((b) => b.name);
  const chosen = new Uint8Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    let best = 0;
    let bone = 0;
    for (let k = 0; k < 4; k++) {
      const w = wgt.getComponent(i, k);
      if (w > best) {
        best = w;
        bone = idx.getComponent(i, k);
      }
    }
    const y = pos.getY(i);
    if (bones.has(names[bone]) && (!range || (y >= range[0] && y <= range[1]))) chosen[i] = 1;
  }
  const index = src.getIndex()!;
  const take = new Int32Array(pos.count).fill(-1);
  const keep: number[] = [];
  const tris: number[] = [];
  for (let t = 0; t < index.count; t += 3) {
    const v = [index.getX(t), index.getX(t + 1), index.getX(t + 2)];
    const n = chosen[v[0]] + chosen[v[1]] + chosen[v[2]];
    if (n === 3 || (reach && n >= 1)) {
      for (const x of v) {
        if (take[x] < 0) {
          take[x] = keep.length;
          keep.push(x);
        }
        tris.push(take[x]);
      }
    }
  }
  // Positions, then a few rounds of neighbour averaging: muscles and seams melt into fabric.
  const p = new Float32Array(keep.length * 3);
  keep.forEach((v, i) => {
    for (let k = 0; k < 3; k++) p[i * 3 + k] = pos.getComponent(v, k);
  });
  // Vertices at the same place (UV seams) must move together, or the cloth would tear.
  const key = (i: number) =>
    `${p[i * 3].toFixed(4)},${p[i * 3 + 1].toFixed(4)},${p[i * 3 + 2].toFixed(4)}`;
  const weld = new Map<string, number>();
  const group = keep.map((_, i) => {
    const k = key(i);
    if (!weld.has(k)) weld.set(k, weld.size);
    return weld.get(k)!;
  });
  const neighbours: Set<number>[] = Array.from({ length: weld.size }, () => new Set());
  for (let t = 0; t < tris.length; t += 3) {
    for (let e = 0; e < 3; e++) {
      const a = group[tris[t + e]];
      const b = group[tris[t + ((e + 1) % 3)]];
      neighbours[a].add(b);
      neighbours[b].add(a);
    }
  }
  const gp = new Float32Array(weld.size * 3);
  const count = new Float32Array(weld.size);
  keep.forEach((_, i) => {
    const g = group[i];
    if (count[g]++ === 0) for (let k = 0; k < 3; k++) gp[g * 3 + k] = p[i * 3 + k];
  });
  for (let it = 0; it < smooth; it++) {
    const next = gp.slice();
    for (let g = 0; g < weld.size; g++) {
      const ns = neighbours[g];
      if (!ns.size) continue;
      for (let k = 0; k < 3; k++) {
        let s = 0;
        for (const o of ns) s += gp[o * 3 + k];
        next[g * 3 + k] = gp[g * 3 + k] * 0.4 + (s / ns.size) * 0.6;
      }
    }
    gp.set(next);
  }
  const n = new Float32Array(keep.length * 3);
  const si = new Uint16Array(keep.length * 4);
  const sw = new Float32Array(keep.length * 4);
  keep.forEach((v, i) => {
    const g = group[i];
    for (let k = 0; k < 3; k++) {
      n[i * 3 + k] = nor.getComponent(v, k);
    }
    // Smoothed cloth may sink into muscles: lift it until it clears the skin by `offset` along the normal.
    let lift = offset;
    let d = 0;
    for (let k = 0; k < 3; k++) d += (pos.getComponent(v, k) - gp[g * 3 + k]) * n[i * 3 + k];
    lift = Math.max(offset, d + offset);
    for (let k = 0; k < 3; k++) p[i * 3 + k] = gp[g * 3 + k] + n[i * 3 + k] * lift;
    for (let k = 0; k < 4; k++) {
      si[i * 4 + k] = idx.getComponent(v, k);
      sw[i * 4 + k] = wgt.getComponent(v, k);
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(p, 3));
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  g.setIndex(tris);
  g.computeVertexNormals();
  return g;
}

/** Body half-width (x) and half-depth (z) at a height, measured from the bind-pose surface near the centre line. */
function girth(body: THREE.SkinnedMesh, y: number): { x: number; z: number; cz: number } {
  const pos = body.geometry.getAttribute('position');
  let x = 0;
  let zMin = Infinity;
  let zMax = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    if (Math.abs(pos.getY(i) - y) > 0.03 || Math.abs(pos.getX(i)) > 0.3) continue;
    x = Math.max(x, Math.abs(pos.getX(i)));
    zMin = Math.min(zMin, pos.getZ(i));
    zMax = Math.max(zMax, pos.getZ(i));
  }
  return { x, z: (zMax - zMin) / 2, cz: (zMax + zMin) / 2 };
}

/** A flared, mid-calf skirt skinned to the hips and thighs, so it swings with the walk. */
function skirt(
  body: THREE.SkinnedMesh,
  bones: Map<string, THREE.Bone>,
  color: number,
  materials: THREE.Material[],
): THREE.SkinnedMesh {
  const names = body.skeleton.bones.map((b) => b.name);
  const pelvis = names.indexOf('pelvis');
  const thighL = names.indexOf('thigh_l');
  const thighR = names.indexOf('thigh_r');
  const top = 1.0;
  const bottom = 0.33;
  const rings = 10;
  const seg = 40;
  const waist = girth(body, top);
  const hip = girth(body, 0.88);
  const p: number[] = [];
  const si: number[] = [];
  const sw: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const k = r / rings;
    const y = top + (bottom - top) * k;
    const flare = 1 + k * 0.55;
    const rx = (Math.max(waist.x, hip.x * Math.min(1, k * 3)) + 0.06) * flare;
    const rz = (Math.max(waist.z, hip.z * Math.min(1, k * 3)) + 0.06) * flare;
    for (let s = 0; s <= seg; s++) {
      // Start at the back, so the seam of the ring is never seen from the front.
      const a = Math.PI + (s / seg) * Math.PI * 2;
      const x = Math.sin(a) * rx;
      p.push(x, y, Math.cos(a) * rz + hip.cz);
      // Upper skirt follows the pelvis; lower skirt leans on the thigh on its side.
      const leg = Math.min(0.65, k * 0.9) * Math.min(1, Math.abs(x) / (rx * 0.5) + 0.25);
      si.push(pelvis, x < 0 ? thighR : thighL, 0, 0);
      sw.push(1 - leg, leg, 0, 0);
    }
  }
  const index: number[] = [];
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < seg; s++) {
      const a = r * (seg + 1) + s;
      const b = a + seg + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.85, side: THREE.DoubleSide });
  materials.push(m);
  const mesh = new THREE.SkinnedMesh(g, m);
  mesh.userData['own'] = true;
  mesh.frustumCulled = false;
  mesh.bind(body.skeleton, body.bindMatrix);
  void bones;
  return mesh;
}

/** A shop apron: a panel in front of the chest and legs, skinned to the spine and pelvis. */
function apron(
  body: THREE.SkinnedMesh,
  _bones: Map<string, THREE.Bone>,
  color: number,
  materials: THREE.Material[],
): THREE.SkinnedMesh {
  const names = body.skeleton.bones.map((b) => b.name);
  const spine = names.indexOf('spine_03');
  const pelvis = names.indexOf('pelvis');
  const p: number[] = [];
  const si: number[] = [];
  const sw: number[] = [];
  const rows = 8;
  // Hang straight down from the chest: the front-most point of the torso, not each slice.
  let front = -Infinity;
  for (let y = 0.9; y <= 1.45; y += 0.05) {
    const g = girth(body, y);
    front = Math.max(front, g.cz + g.z);
  }
  for (let r = 0; r <= rows; r++) {
    const y = 1.42 - (r / rows) * 0.82;
    const w = y > 1.15 ? 0.13 : 0.19;
    for (const x of [-w, 0, w]) {
      // Lower rows stand further out, so walking knees stay behind the apron.
      p.push(x, y, front + 0.04 + (x === 0 ? 0.008 : 0) + Math.max(0, 0.95 - y) * 0.25);
      const up = Math.min(1, Math.max(0, (y - 0.95) / 0.4));
      si.push(spine, pelvis, 0, 0);
      sw.push(up, 1 - up, 0, 0);
    }
  }
  const index: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < 2; c++) {
      const a = r * 3 + c;
      index.push(a, a + 3, a + 1, a + 1, a + 3, a + 4);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  g.setIndex(index);
  g.computeVertexNormals();
  const m = new THREE.MeshStandardMaterial({ color, roughness: 0.8, side: THREE.DoubleSide });
  materials.push(m);
  const mesh = new THREE.SkinnedMesh(g, m);
  mesh.userData['own'] = true;
  mesh.frustumCulled = false;
  mesh.bind(body.skeleton, body.bindMatrix);
  return mesh;
}

function makeProps(materials: THREE.Material[]): Record<Exclude<Hold, 'none'>, THREE.Object3D> {
  const mat = (color: number, emissive = 0) => {
    const m = new THREE.MeshStandardMaterial({
      color,
      roughness: 0.6,
      emissive: new THREE.Color(color),
      emissiveIntensity: emissive,
    });
    materials.push(m);
    return m;
  };
  const box = new THREE.Group();
  box.add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.22, 0.12), mat(0xf2ead8)));
  const shade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.04, 0.07, 0.07, 12),
    mat(0xffc86b, 0.6),
  );
  shade.position.y = 0.14;
  box.add(shade);
  const bag = new THREE.Group();
  const paper = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.28, 0.12), mat(0xff6a1a));
  paper.position.y = -0.16;
  bag.add(paper);
  const money = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 10), mat(0xe0b84a));
  money.position.y = -0.1;
  const letter = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.13, 0.01), mat(0xffffff, 0.2));
  const props = { product: box, bag, money, letter };
  for (const p of Object.values(props)) p.position.add(new THREE.Vector3(0, 0.08, 0.03));
  return props;
}
