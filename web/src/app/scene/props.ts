import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry } from './paint';

/** A box whose texture coordinates are in metres, so a tiled texture keeps its scale on any size. */
export function meterBox(w: number, h: number, d: number, tile: number): THREE.BoxGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  const uv = g.getAttribute('uv') as THREE.BufferAttribute;
  // faces: +x, -x, +y, -y, +z, -z; four vertices each
  const sizes: [number, number][] = [
    [d, h],
    [d, h],
    [w, d],
    [w, d],
    [w, h],
    [w, h],
  ];
  for (let f = 0; f < 6; f++) {
    for (let v = 0; v < 4; v++) {
      const i = f * 4 + v;
      uv.setXY(i, (uv.getX(i) * sizes[f][0]) / tile, (uv.getY(i) * sizes[f][1]) / tile);
    }
  }
  return g;
}

export function placed(
  geo: THREE.BufferGeometry,
  x: number,
  y: number,
  z: number,
  ry = 0,
): THREE.BufferGeometry {
  return geo.applyMatrix4(new THREE.Matrix4().makeRotationY(ry).setPosition(x, y, z));
}

const PAINTS = [0xe9e9e6, 0xe9e9e6, 0xb9bcc0, 0x2c2f33, 0x111215, 0x6b1d22, 0xe9e9e6];

/** A parked hatchback or sedan, built from two extruded side profiles. */
export function car(seed: number, env: THREE.Texture | null): THREE.Group {
  const rnd = mulberry(seed);
  const sedan = rnd() > 0.5;
  const L = sedan ? 4.5 : 4.1;
  const W = 1.62;
  const body = new THREE.Shape();
  body.moveTo(0, 0.32);
  body.lineTo(0, 0.88);
  body.lineTo(sedan ? 0.75 : 0.12, sedan ? 0.98 : 1.05);
  body.lineTo(sedan ? 1.25 : 0.45, 1.42);
  body.lineTo(sedan ? 2.75 : 2.45, 1.45);
  body.lineTo(sedan ? 3.3 : 2.95, 1.0);
  body.lineTo(L - 0.1, 0.86);
  body.quadraticCurveTo(L + 0.02, 0.8, L, 0.55);
  body.lineTo(L - 0.05, 0.32);
  body.lineTo(0, 0.32);
  const glass = new THREE.Shape();
  glass.moveTo(sedan ? 0.86 : 0.2, 1.0);
  glass.lineTo(sedan ? 1.3 : 0.5, 1.38);
  glass.lineTo(sedan ? 2.72 : 2.42, 1.4);
  glass.lineTo(sedan ? 3.22 : 2.88, 1.02);
  glass.closePath();

  const extrude = (s: THREE.Shape, depth: number, bevel: number) => {
    const g = new THREE.ExtrudeGeometry(s, {
      depth,
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 3,
      curveSegments: 8,
    });
    g.translate(-L / 2, 0, -depth / 2);
    return g;
  };

  const paint = new THREE.MeshPhysicalMaterial({
    color: PAINTS[Math.floor(rnd() * PAINTS.length)],
    metalness: 0.35,
    roughness: 0.32,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
    envMap: env,
    envMapIntensity: 1.2,
  });
  const dark = new THREE.MeshStandardMaterial({
    color: 0x0b0d10,
    metalness: 0.6,
    roughness: 0.08,
    envMap: env,
  });
  const group = new THREE.Group();
  group.add(new THREE.Mesh(extrude(body, W, 0.09), paint));
  group.add(new THREE.Mesh(extrude(glass, W + 0.2, 0.02), dark));

  const tyre = new THREE.MeshStandardMaterial({ color: 0x111111, roughness: 0.9 });
  const rim = new THREE.MeshStandardMaterial({
    color: 0x9aa0a6,
    metalness: 0.9,
    roughness: 0.3,
    envMap: env,
  });
  const wheel = new THREE.CylinderGeometry(0.33, 0.33, 0.22, 20).rotateX(Math.PI / 2);
  const hub = new THREE.CylinderGeometry(0.21, 0.21, 0.24, 14).rotateX(Math.PI / 2);
  for (const x of [L * 0.2, L * 0.78]) {
    for (const z of [-(W / 2 + 0.02), W / 2 + 0.02]) {
      const t = new THREE.Mesh(wheel, tyre);
      t.position.set(x - L / 2, 0.33, z);
      const h = new THREE.Mesh(hub, rim);
      h.position.copy(t.position);
      group.add(t, h);
    }
  }
  const tail = new THREE.MeshStandardMaterial({
    color: 0x400606,
    emissive: 0xff1a1a,
    emissiveIntensity: 0.25,
  });
  const head = new THREE.MeshStandardMaterial({
    color: 0xbfc5cc,
    metalness: 0.5,
    roughness: 0.1,
    envMap: env,
  });
  for (const z of [-0.6, 0.6]) {
    const t = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.12, 0.32), tail);
    t.position.set(-L / 2 - 0.08, 0.8, z);
    const h = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.1, 0.3), head);
    h.position.set(L / 2 + 0.03, 0.72, z);
    group.add(t, h);
  }
  return group;
}

/** Curved street light. Returns the group and the point under its lamp head. */
export function streetLight(
  metal: THREE.Material,
  bulb: THREE.Material,
): { group: THREE.Group; head: THREE.Vector3 } {
  const group = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, 6.4, 12), metal);
  pole.position.y = 3.2;
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.5, 12), metal);
  base.position.y = 0.25;
  const arm = new THREE.Mesh(
    new THREE.TubeGeometry(
      new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(0, 6.3, 0),
        new THREE.Vector3(0, 7.1, 0),
        new THREE.Vector3(0, 7.0, 1.3),
      ),
      16,
      0.05,
      8,
    ),
    metal,
  );
  const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.34, 0.22, 16), metal);
  housing.position.set(0, 6.95, 1.4);
  const lamp = new THREE.Mesh(new THREE.CircleGeometry(0.3, 16).rotateX(Math.PI / 2), bulb);
  lamp.position.set(0, 6.83, 1.4);
  group.add(pole, base, arm, housing, lamp);
  return { group, head: new THREE.Vector3(0, 6.8, 1.4) };
}

export function bollardGeometry(): THREE.BufferGeometry {
  const pts = [
    [0, 0],
    [0.1, 0],
    [0.1, 0.75],
    [0.12, 0.8],
    [0.08, 0.9],
    [0.1, 0.95],
    [0.06, 1.05],
    [0, 1.08],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  return new THREE.LatheGeometry(pts, 16);
}

/** One wire shopping cart, as a single geometry. */
export function cartGeometry(): THREE.BufferGeometry {
  const parts = [
    placed(new THREE.BoxGeometry(0.9, 0.5, 0.55), 0, 0.75, 0),
    placed(new THREE.BoxGeometry(0.04, 0.04, 0.6), -0.5, 1.05, 0),
    placed(new THREE.BoxGeometry(0.75, 0.03, 0.03), 0, 0.2, -0.24),
    placed(new THREE.BoxGeometry(0.75, 0.03, 0.03), 0, 0.2, 0.24),
  ];
  return mergeGeometries(parts.map((p) => p.toNonIndexed()));
}

/** Leaf cards around one crown, for an instanced canopy. */
export function crownCards(
  center: THREE.Vector3,
  radius: number,
  count: number,
  seed: number,
): THREE.Matrix4[] {
  const rnd = mulberry(seed);
  const out: THREE.Matrix4[] = [];
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (let i = 0; i < count; i++) {
    const u = rnd() * Math.PI * 2;
    const v = Math.acos(2 * rnd() - 1);
    const r = radius * Math.cbrt(0.35 + 0.65 * rnd());
    const p = new THREE.Vector3(
      center.x + r * Math.sin(v) * Math.cos(u),
      center.y + r * 0.72 * Math.cos(v),
      center.z + r * Math.sin(v) * Math.sin(u),
    );
    e.set(rnd() * Math.PI, rnd() * Math.PI, rnd() * Math.PI);
    q.setFromEuler(e);
    const s = 0.9 + rnd() * 0.7;
    out.push(new THREE.Matrix4().compose(p, q, new THREE.Vector3(s, s, s)));
  }
  return out;
}
