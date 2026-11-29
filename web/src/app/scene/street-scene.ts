import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  atmScreen,
  bakerySign,
  bankSign,
  leafTexture,
  marketSign,
  moonTexture,
  mulberry,
  windowTexture,
  wireTexture,
} from './paint';
import {
  bollardGeometry,
  car,
  cartGeometry,
  crownCards,
  meterBox,
  placed,
  streetLight,
} from './props';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Story } from './story';
import { Cast } from './cast';
import { PeopleKit } from './humans';
import { GRID_Y, UniverseGrid } from './universes';
import type { TileVerdict } from './universes';
import type { StoryFrame } from './story';

/** Everything the scene shows comes from here. The scene never decides an outcome. */
export type { TileVerdict } from './universes';

export interface SceneState {
  /** The App has power. */
  power: boolean;
  charges: number;
  emails: number;
  /** Rows, the event at the playhead and the verdict, for the moving parts. */
  story?: StoryFrame;
}

export interface SceneOptions {
  baseUrl: string;
  reducedMotion: boolean;
  /** Called with the index of a mini city the visitor clicked. */
  onPick?: (index: number) => void;
  /** Called with 'bank', 'market' or 'vault' when the visitor clicks that place. */
  onPickPlace?: (place: string) => void;
}

export type ViewName = 'shop' | 'street' | 'drone' | 'bank' | 'universes';

const VIEWS: Record<ViewName, { position: THREE.Vector3; target: THREE.Vector3 }> = {
  /** Close enough to watch the people: crossing, shelf, till, and the way to the bank. */
  shop: {
    position: new THREE.Vector3(-18.5, 2.3, 0.8),
    target: new THREE.Vector3(-8.5, 1.4, -10.2),
  },
  street: { position: new THREE.Vector3(-24, 1.7, 5.6), target: new THREE.Vector3(-3, 4, -9) },
  drone: { position: new THREE.Vector3(-36, 26, 27), target: new THREE.Vector3(-2, 2, -8) },
  bank: { position: new THREE.Vector3(10.5, 1.8, 2.2), target: new THREE.Vector3(2.7, 3, -10) },
  universes: { position: new THREE.Vector3(0, 90, 40), target: new THREE.Vector3(0, 42, -10) },
};

/** Something that dims with the power. x decides when the darkness reaches it. */
interface Glow {
  x: number;
  apply(level: number): void;
}

// Street layout, in metres. The street runs along x; shops face +z.
const ROAD = 4; // half width
const SHOP_FRONT = -10; // facade line of the shop side
const SOUTH_EDGE = 7.5;
const ORIGIN_X = -9; // the App lives in the supermarket; darkness spreads from here

export class StreetScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 400);
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private readonly glows: Glow[] = [];
  private readonly disposables: { dispose(): void }[] = [];
  private readonly clock = new THREE.Clock();
  private readonly controls: OrbitControls;
  private flight: { from: [THREE.Vector3, THREE.Vector3]; to: ViewName; start: number } | null =
    null;
  private readonly textures: Record<string, THREE.Texture> = {};
  private env: THREE.Texture | null = null;
  private atm!: { material: THREE.MeshStandardMaterial; shown: number };
  private power = 1;
  private target = 1;
  private switchedAt = 0;
  private state: SceneState = { power: true, charges: 0, emails: 0 };
  private story!: Story;
  private cast!: Cast;
  private grid!: UniverseGrid;
  private lastFrame = 0;
  private readonly raycaster = new THREE.Raycaster();
  private down: { x: number; y: number } | null = null;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly options: SceneOptions,
  ) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.85;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.fog = new THREE.FogExp2(0x0b1226, 0.012);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.32, 0.4, 1.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.camera.position.copy(VIEWS.shop.position);
    // A real camera: drag to orbit, wheel or pinch to zoom, right-drag to pan.
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.copy(VIEWS.shop.target);
    this.controls.enableDamping = true;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 80;
    this.controls.maxPolarAngle = 1.5;
    this.controls.screenSpacePanning = false;
    // Stay on the street side of the shops.
    this.controls.minAzimuthAngle = -1.5;
    this.controls.maxAzimuthAngle = 1.5;
    this.controls.update();
    this.build();
    this.story = new Story(this.scene, options.reducedMotion);
    this.cast = new Cast(this.scene, options.reducedMotion);
    // Realistic characters load in the background; drawn stand-ins act until they arrive.
    PeopleKit.load(options.baseUrl).then(
      (kit) => this.cast.useKit(kit),
      () => undefined,
    );
    this.grid = new UniverseGrid(this.scene, options.reducedMotion);
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointerup', this.onUp);
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  setState(state: SceneState): void {
    this.state = state;
    if (state.story) {
      this.story.set(state.story);
      this.cast.set(state.story);
    }
    const t = state.power ? 1 : 0;
    if (t !== this.target) {
      this.target = t;
      this.switchedAt = this.clock.getElapsedTime();
    }
    if (this.atm.shown !== state.charges) {
      this.atm.shown = state.charges;
      this.atm.material.emissiveMap?.dispose();
      const screen = atmScreen(state.charges === 0 ? 'Welcome' : `$${450 * state.charges} paid`);
      this.atm.material.map = screen;
      this.atm.material.emissiveMap = screen;
      this.atm.material.needsUpdate = true;
    }
  }

  /** Shows the universes of an exploration as mini cities; colours follow the verdicts as they arrive. */
  setUniverses(verdicts: readonly TileVerdict[], selected: number): void {
    const before = this.grid.count;
    this.grid.set(verdicts, selected);
    this.grid.visible = verdicts.length > 0;
    // Re-frame while the grid is still growing, so every city stays in view.
    if (this.grid.size.cols !== Math.max(1, Math.ceil(Math.sqrt(before * 1.7))) || before === 0) {
      const { width, depth } = this.grid.size;
      // Narrow screens need more distance to fit the same width.
      const aspect = Math.min(1.6, this.camera.aspect || 1.6) / 1.6;
      const d = (Math.max(width, depth * 1.2, 18) * 1.1) / Math.max(0.55, aspect);
      VIEWS.universes.position.set(0, GRID_Y + d * 1.05, -10 + d * 0.5);
      // Already looking at the universes: follow the grid as it grows.
      if (this.inUniverses && before > 0) this.setView('universes');
    }
  }

  private inUniverses = false;

  /** True while people walk or things fly: playback waits, so every step can be seen. */
  busy(): boolean {
    return this.cast.busy() || this.story.busy();
  }

  /** Flies the camera to a named view. */
  setView(name: ViewName): void {
    this.story.visible = name !== 'universes';
    this.cast.visible = name !== 'universes';
    this.inUniverses = name === 'universes';
    if (this.options.reducedMotion) {
      this.camera.position.copy(VIEWS[name].position);
      this.controls.target.copy(VIEWS[name].target);
      this.flight = null;
      return;
    }
    this.flight = {
      from: [this.camera.position.clone(), this.controls.target.clone()],
      to: name,
      start: this.clock.getElapsedTime(),
    };
  }

  resize(): void {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w, h);
    this.camera.aspect = w / h;
    // Narrow screens see less street; pull back so the shops stay in view.
    this.camera.fov = w / h < 1.2 ? 62 : 42;
    this.camera.updateProjectionMatrix();
  }

  dispose(): void {
    this.renderer.setAnimationLoop(null);
    this.controls.dispose();
    this.canvas.removeEventListener('pointerdown', this.onDown);
    this.canvas.removeEventListener('pointerup', this.onUp);
    this.story.dispose();
    this.cast.dispose();
    this.grid.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
      for (const mat of mats) {
        for (const v of Object.values(mat)) if (v instanceof THREE.Texture) v.dispose();
        mat.dispose();
      }
    });
    for (const d of this.disposables) d.dispose();
    for (const t of Object.values(this.textures)) t.dispose();
    this.env?.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }

  // A click that is not a drag picks a mini city.
  private readonly onDown = (e: PointerEvent) => (this.down = { x: e.clientX, y: e.clientY });

  private readonly onUp = (e: PointerEvent) => {
    const d = this.down;
    this.down = null;
    if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5 || !this.options.onPick) return;
    this.raycaster.params.Points = { threshold: 0 };
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = this.grid.pick(this.raycaster);
    if (hit !== undefined) {
      this.options.onPick(hit);
      return;
    }
    if (this.inUniverses) return;
    for (const h of this.raycaster.intersectObjects(this.scene.children, true)) {
      for (let o: THREE.Object3D | null = h.object; o; o = o.parent) {
        const place = o.userData['pick'] as string | undefined;
        if (place) {
          this.options.onPickPlace?.(place);
          return;
        }
      }
    }
  };

  // ---- frame ----

  private frame(): void {
    const t = this.clock.getElapsedTime();
    const since = t - this.switchedAt;
    this.power = this.target;
    for (const g of this.glows) {
      const delay = this.options.reducedMotion ? 0 : Math.abs(g.x - ORIGIN_X) / 45;
      let level = this.options.reducedMotion ? this.target : this.wave(since - delay);
      // A short, slow stutter as the power goes; well under three flashes a second.
      if (
        !this.options.reducedMotion &&
        this.target === 0 &&
        since - delay > 0 &&
        since - delay < 0.5
      ) {
        level = since - delay < 0.25 ? 0.55 : 0.2;
      }
      g.apply(level);
    }
    if (this.flight) {
      const k = Math.min(1, (t - this.flight.start) / 1.8);
      const e = k * k * (3 - 2 * k);
      const to = VIEWS[this.flight.to];
      this.camera.position.lerpVectors(this.flight.from[0], to.position, e);
      this.controls.target.lerpVectors(this.flight.from[1], to.target, e);
      if (k === 1) this.flight = null;
    }
    this.story.tick(t);
    this.cast.tick(t, Math.min(0.25, t - this.lastFrame));
    this.grid.tick(Math.min(0.1, t - this.lastFrame));
    this.lastFrame = t;
    this.controls.target.y = Math.max(0.5, this.controls.target.y);
    this.controls.update();
    // Below the rooftops the camera may not walk into the houses across the road.
    const cam = this.camera.position;
    if (cam.y < 14 && cam.z > 6.6) cam.z = 6.6;
    this.controls.maxDistance = this.grid.visible ? 220 : 80;
    cam.y = Math.max(0.6, cam.y);
    this.composer.render();
  }

  private wave(s: number): number {
    if (s <= 0) return 1 - this.target;
    const k = Math.min(1, s / 0.6);
    return this.target === 1 ? k : 1 - k;
  }

  // ---- building the street ----

  private build(): void {
    this.environment();
    this.sky();
    const stone = this.stoneMaterial();
    this.ground();
    this.shopBlock(stone);
    this.otherBuildings(stone);
    this.streetFurniture();
    this.trees();
    this.cars();
    this.lighting();
  }

  private texture(name: string, repeat: boolean, color: boolean): THREE.Texture {
    const t = new THREE.TextureLoader().load(
      new URL(`scene/${name}.webp`, this.options.baseUrl).href,
    );
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    this.textures[name] = t;
    return t;
  }

  private stoneMaterial(): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
      map: this.texture('facade-color', true, true),
      normalMap: this.texture('facade-normal', true, false),
      normalScale: new THREE.Vector2(0.9, 0.9),
      color: 0xffffff,
      roughness: 0.9,
    });
  }

  private environment(): void {
    // A dark room with a few warm lamps: gives cars and glass believable night reflections.
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new THREE.Scene();
    room.background = new THREE.Color(0x05070d);
    const lamp = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 4.2, 2.2) });
    const sky = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.08, 0.12, 0.25) });
    const top = new THREE.Mesh(new THREE.PlaneGeometry(40, 40).rotateX(Math.PI / 2), sky);
    top.position.y = 8;
    room.add(top);
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(0.4), lamp);
      m.position.set(Math.cos(i) * 8, 4 + (i % 2), Math.sin(i) * 8);
      room.add(m);
    }
    this.env = pmrem.fromScene(room, 0.04).texture;
    this.scene.environment = this.env;
    this.scene.environmentIntensity = 0.6;
    pmrem.dispose();
  }

  private sky(): void {
    const dome = new THREE.Mesh(
      new THREE.SphereGeometry(300, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: {},
        vertexShader:
          'varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader:
          'varying vec3 p; void main(){ float h = clamp(p.y,0.0,1.0); vec3 c = mix(vec3(0.07,0.10,0.19), vec3(0.012,0.02,0.055), pow(h,0.55)); gl_FragColor = vec4(c,1.0); }',
      }),
    );
    this.scene.add(dome);

    const rnd = mulberry(3);
    const stars = new Float32Array(600 * 3);
    for (let i = 0; i < 600; i++) {
      const u = rnd() * Math.PI * 2;
      const v = 0.15 + rnd() * 1.3;
      stars.set(
        [Math.cos(u) * Math.cos(v) * 280, Math.sin(v) * 280, Math.sin(u) * Math.cos(v) * 280],
        i * 3,
      );
    }
    const sg = new THREE.BufferGeometry().setAttribute(
      'position',
      new THREE.BufferAttribute(stars, 3),
    );
    this.scene.add(
      new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xaab4d0, size: 0.9, fog: false })),
    );

    const moon = new THREE.Sprite(
      new THREE.SpriteMaterial({ map: moonTexture(), fog: false, depthWrite: false }),
    );
    moon.position.set(-60, 95, -190);
    moon.scale.setScalar(34);
    this.scene.add(moon);
  }

  private ground(): void {
    const asphalt = new THREE.MeshStandardMaterial({
      map: this.texture('asphalt-color', true, true),
      normalMap: this.texture('asphalt-normal', true, false),
      color: 0x6c6c70,
      roughness: 0.62,
    });
    const road = new THREE.Mesh(meterBox(320, 0.1, ROAD * 2, 4), asphalt);
    road.position.set(0, -0.05, 0);
    this.scene.add(road);

    const paver = new THREE.MeshStandardMaterial({
      map: this.texture('pavement-color', true, true),
      normalMap: this.texture('pavement-normal', true, false),
      color: 0xf1dcc2,
      roughness: 0.8,
    });
    const north = new THREE.Mesh(meterBox(320, 0.16, -SHOP_FRONT - ROAD + 2, 2.4), paver);
    north.position.set(0, 0.08, (SHOP_FRONT - 2 - ROAD) / 2);
    const south = new THREE.Mesh(meterBox(320, 0.16, SOUTH_EDGE - ROAD, 2.4), paver);
    south.position.set(0, 0.08, (SOUTH_EDGE + ROAD) / 2);
    this.scene.add(north, south);

    // Red and white curbs.
    const curb = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.98, 0.18, 0.22),
      new THREE.MeshStandardMaterial({ roughness: 0.7 }),
      640,
    );
    const m = new THREE.Matrix4();
    let i = 0;
    for (const z of [-ROAD - 0.1, ROAD + 0.1]) {
      for (let x = -160; x < 160; x++) {
        curb.setMatrixAt(i, m.makeTranslation(x + 0.5, 0.09, z));
        curb.setColorAt(i++, new THREE.Color(x % 2 === 0 ? 0xe9e4da : 0xb3262e));
      }
    }
    this.scene.add(curb);

    // Markings: dashed centre line and one zebra crossing.
    const paint = new THREE.MeshStandardMaterial({ color: 0xe8e6df, roughness: 0.5 });
    const dash = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(2.2, 0.14).rotateX(-Math.PI / 2),
      paint,
      60,
    );
    for (let k = 0; k < 60; k++) dash.setMatrixAt(k, m.makeTranslation(-150 + k * 5, 0.006, 0));
    const zebra = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(3, 0.5).rotateX(-Math.PI / 2),
      paint,
      8,
    );
    for (let k = 0; k < 8; k++) zebra.setMatrixAt(k, m.makeTranslation(-17.5, 0.007, -3.5 + k * 1));
    this.scene.add(dash, zebra);
  }

  /** The block with the market, the bank and the bakery. */
  private shopBlock(stone: THREE.MeshStandardMaterial): void {
    const z = SHOP_FRONT;
    const floorH = 3.1;
    const groundH = 4.8;
    const masses = [
      { x0: -34, x1: -17, floors: 3, back: 0 },
      { x0: -17, x1: -2.5, floors: 3, back: 0 },
      { x0: -2.5, x1: 11, floors: 4, back: -0.6 },
      { x0: 11, x1: 30, floors: 3, back: 0 },
    ];

    // Ground floor: stone piers, a stone band above the glass, and three shops behind glass.
    const piers: [number, number][] = [
      [-34, -16.4],
      [-4.6, -3.2],
      [8.6, 11.6],
      [21.6, 30],
    ];
    const geos: THREE.BufferGeometry[] = [];
    for (const [a, b] of piers)
      geos.push(placed(meterBox(b - a, groundH, 1, 3.4), (a + b) / 2, groundH / 2, z - 0.5));
    geos.push(placed(meterBox(64, 1.3, 1.2, 3.4), -2, groundH - 0.65, z - 0.4));
    for (const ms of masses) {
      const h = ms.floors * floorH;
      geos.push(
        placed(
          meterBox(ms.x1 - ms.x0, h, 12, 3.4),
          (ms.x0 + ms.x1) / 2,
          groundH + h / 2,
          z - 6 + ms.back,
        ),
      );
    }
    geos.push(placed(meterBox(64, groundH, 10, 3.4), -2, groundH / 2, z - 12.6));
    this.scene.add(new THREE.Mesh(mergeGeometries(geos.map((g) => g.toNonIndexed())), stone));

    this.shop(-16.4, -4.6, 'market');
    this.shop(-3.2, 8.6, 'bank');
    this.shop(11.6, 21.6, 'bakery');
    this.signs();
    this.balconies(masses, groundH, floorH);
    this.windows(
      masses.map((m) => ({ ...m, z: z + m.back })),
      groundH,
      floorH,
      1,
    );
  }

  private shop(x0: number, x1: number, kind: 'market' | 'bank' | 'bakery'): void {
    const z = SHOP_FRONT;
    const w = x1 - x0;
    const cx = (x0 + x1) / 2;
    const depth = 7;
    const h = 3.5;
    const rnd = mulberry(kind.length * 17);
    const warm = kind === 'bakery';
    const wallColor = kind === 'bank' ? 0xa9b0bb : warm ? 0x9c7a55 : 0xb8b2a6;

    // The room: inside of a box.
    const room = new THREE.Mesh(
      new THREE.BoxGeometry(w, h, depth),
      new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.9, side: THREE.BackSide }),
    );
    room.position.set(cx, h / 2 + 0.16, z - depth / 2 - 0.2);
    // Clicking the shop window inspects what that place did.
    if (kind !== 'bakery') room.userData['pick'] = kind;
    this.scene.add(room);

    // Ceiling lights.
    const panelColor = warm ? new THREE.Color(1, 0.72, 0.4) : new THREE.Color(1, 0.98, 0.95);
    const panel = new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: panelColor,
      emissiveIntensity: 1.1,
    });
    const panels = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1.1, 0.5).rotateX(Math.PI / 2),
      panel,
      12,
    );
    let n = 0;
    for (let i = 0; i < 4; i++) {
      for (let j = 0; j < 3; j++) {
        panels.setMatrixAt(
          n++,
          new THREE.Matrix4().makeTranslation(x0 + (w * (i + 0.5)) / 4, h + 0.1, z - 1.4 - j * 2),
        );
      }
    }
    this.scene.add(panels);

    // A light inside, so the shop spills onto the pavement.
    const spill = new THREE.PointLight(
      warm ? 0xffb66b : kind === 'bank' ? 0xdfe9ff : 0xfff3df,
      18,
      14,
      2,
    );
    spill.position.set(cx, 2.8, z - 1.2);
    if (kind === 'bank') spill.color.setHex(0xcfdcff);
    this.scene.add(spill);

    const dim = (level: number) => {
      panel.emissiveIntensity = 1.1 * level;
      spill.intensity = 18 * level;
      room.material.color.setHex(wallColor).multiplyScalar(0.05 + 0.95 * level);
    };
    if (kind === 'bank') this.generatorBacked(dim);
    else this.glows.push({ x: cx, apply: dim });

    if (kind === 'market') this.marketInterior(x0, w, z, rnd);
    if (kind === 'bank') this.bankInterior(x0, w, z);
    if (kind === 'bakery') this.bakeryInterior(x0, w, z, rnd);

    // Glass and black frames.
    const glass = new THREE.Mesh(
      new THREE.PlaneGeometry(w, groundGlassHeight),
      new THREE.MeshStandardMaterial({
        color: 0x8aa0b0,
        transparent: true,
        opacity: 0.12,
        roughness: 0.04,
        metalness: 0.9,
      }),
    );
    glass.position.set(cx, groundGlassHeight / 2 + 0.16, z + 0.02);
    const frame = new THREE.MeshStandardMaterial({
      color: 0x15171a,
      metalness: 0.6,
      roughness: 0.4,
    });
    const bars: THREE.BufferGeometry[] = [];
    const count = Math.round(w / 1.6);
    for (let i = 0; i <= count; i++)
      bars.push(
        placed(
          new THREE.BoxGeometry(0.08, groundGlassHeight, 0.1),
          x0 + (w * i) / count,
          groundGlassHeight / 2 + 0.16,
          z + 0.03,
        ),
      );
    bars.push(placed(new THREE.BoxGeometry(w, 0.1, 0.12), cx, groundGlassHeight + 0.16, z + 0.03));
    bars.push(placed(new THREE.BoxGeometry(w, 0.1, 0.12), cx, 0.2, z + 0.03));
    this.scene.add(glass, new THREE.Mesh(mergeGeometries(bars), frame));
  }

  private marketInterior(x0: number, w: number, z: number, rnd: () => number): void {
    const shelf = new THREE.MeshStandardMaterial({ color: 0xd8dade, roughness: 0.6 });
    const units: THREE.BufferGeometry[] = [];
    const items = new THREE.InstancedMesh(
      new THREE.BoxGeometry(0.16, 0.24, 0.14),
      new THREE.MeshStandardMaterial({ roughness: 0.55 }),
      1400,
    );
    const palette = [
      0xe63b2e, 0xf2b705, 0x1f7a3d, 0xf27405, 0x2a5caa, 0xf2f2f2, 0xc2185b, 0x7cb342,
    ];
    let n = 0;
    const m = new THREE.Matrix4();
    for (const row of [-2.2, -4.2, -6.4]) {
      for (let x = x0 + 0.8; x < x0 + w - 4.2; x += 2.4) {
        units.push(placed(new THREE.BoxGeometry(2.2, 1.9, 0.5), x + 1.1, 1.11, z + row));
        for (const y of [0.55, 1.05, 1.55, 2.0]) {
          for (let i = 0; i < 12 && n < 1400; i++) {
            const c = palette[Math.floor(rnd() * palette.length)];
            items.setMatrixAt(n, m.makeTranslation(x + 0.12 + i * 0.18, y + 0.16, z + row + 0.3));
            items.setColorAt(n++, new THREE.Color(c));
          }
        }
      }
    }
    items.count = n;
    this.scene.add(new THREE.Mesh(mergeGeometries(units), shelf), items);

    // The checkout: where the cashier stands and the customer pays.
    const counter = new THREE.Mesh(
      new THREE.BoxGeometry(2.2, 0.95, 0.7),
      new THREE.MeshStandardMaterial({ color: 0x3a3634, roughness: 0.6 }),
    );
    counter.position.set(-6.6, 0.63, z - 1.65);
    const till = new THREE.Mesh(
      new THREE.BoxGeometry(0.4, 0.3, 0.3),
      new THREE.MeshStandardMaterial({
        color: 0x1c1d20,
        emissive: 0x2f6bff,
        emissiveIntensity: 0.3,
      }),
    );
    till.position.set(-6.2, 1.25, z - 1.7);
    counter.userData['pick'] = 'market';
    this.scene.add(counter, till);

    // Promotion posters on the glass, produce crates and carts outside.
    const poster = new THREE.MeshStandardMaterial({
      color: 0xd8432b,
      emissive: 0x7a1a0e,
      emissiveIntensity: 0.5,
    });
    this.glows.push({ x: x0, apply: (l) => (poster.emissiveIntensity = 0.5 * l) });
    for (const x of [x0 + 0.9, x0 + w - 1.5]) {
      const p = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 1), poster);
      p.position.set(x, 1.6, z - 0.05);
      this.scene.add(p);
    }
    const crate = new THREE.MeshStandardMaterial({ color: 0xb98a56, roughness: 0.85 });
    const produce = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.075, 10, 8),
      new THREE.MeshStandardMaterial({ roughness: 0.4 }),
      260,
    );
    let p = 0;
    const fruit = [0xd7261e, 0xe9a316, 0x4c9a2a, 0xf0d23a, 0xc0391b];
    for (const [cx, kind] of [
      [x0 + w - 3.2, 0],
      [x0 + w - 2.0, 1],
      [x0 + w - 0.8, 2],
    ]) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.6, 0.8), crate);
      box.position.set(cx, 0.46, z + 0.8);
      this.scene.add(box);
      for (let i = 0; i < 80; i++) {
        produce.setMatrixAt(
          p,
          m.makeTranslation(cx - 0.45 + rnd() * 0.9, 0.82 + rnd() * 0.12, z + 0.5 + rnd() * 0.6),
        );
        produce.setColorAt(
          p++,
          new THREE.Color(fruit[(kind + Math.floor(rnd() * 1.6)) % fruit.length]),
        );
      }
    }
    this.scene.add(produce);

    const carts = new THREE.InstancedMesh(
      cartGeometry(),
      new THREE.MeshStandardMaterial({
        map: wireTexture(),
        color: 0xcfd6de,
        metalness: 0.8,
        roughness: 0.3,
        alphaTest: 0.4,
        side: THREE.DoubleSide,
      }),
      6,
    );
    for (let i = 0; i < 6; i++)
      carts.setMatrixAt(i, m.makeTranslation(x0 + 1.2 + i * 0.32, 0.16, z + 0.9));
    this.scene.add(carts);

    // Awning.
    const awning = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.06, 1.6),
      new THREE.MeshStandardMaterial({ color: 0x2a2826, roughness: 0.7 }),
    );
    awning.position.set(x0 + w / 2, groundGlassHeight + 0.35, z + 0.75);
    awning.rotation.x = 0.22;
    this.scene.add(awning);
  }

  private bankInterior(x0: number, w: number, z: number): void {
    const desk = new THREE.MeshStandardMaterial({ color: 0xf3f3f1, roughness: 0.5 });
    const chair = new THREE.MeshStandardMaterial({ color: 0x1d3f9a, roughness: 0.6 });
    const screen = new THREE.MeshStandardMaterial({
      color: 0x0a2a7a,
      emissive: 0x2f6bff,
      emissiveIntensity: 1.4,
    });
    const desks: THREE.BufferGeometry[] = [];
    const chairs: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const x = x0 + 1.8 + (i * (w - 3)) / 2;
      desks.push(placed(new THREE.BoxGeometry(1.6, 0.75, 0.8), x, 0.53, z - 3.5));
      chairs.push(
        placed(new THREE.BoxGeometry(0.5, 0.9, 0.5), x - 0.3, 0.6, z - 2.6),
        placed(new THREE.BoxGeometry(0.5, 0.9, 0.5), x + 0.4, 0.6, z - 2.6),
      );
    }
    this.scene.add(
      new THREE.Mesh(mergeGeometries(desks), desk),
      new THREE.Mesh(mergeGeometries(chairs), chair),
    );
    for (const x of [x0 + 1.5, x0 + w / 2, x0 + w - 1.5]) {
      const s = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.7), screen);
      s.position.set(x, 2.2, z - 6.6);
      this.scene.add(s);
    }
    this.generatorBacked((level) => (screen.emissiveIntensity = 1.4 * level));
  }

  private bakeryInterior(x0: number, w: number, z: number, rnd: () => number): void {
    const wood = new THREE.MeshStandardMaterial({ color: 0x8a5a33, roughness: 0.7 });
    const bread = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.11, 10, 8).scale(1.4, 0.7, 1),
      new THREE.MeshStandardMaterial({ color: 0xc98a3e, roughness: 0.6 }),
      160,
    );
    const shelves: THREE.BufferGeometry[] = [];
    const m = new THREE.Matrix4();
    let n = 0;
    for (const y of [0.9, 1.4, 1.9]) {
      shelves.push(placed(new THREE.BoxGeometry(w - 2, 0.05, 0.6), x0 + w / 2, y, z - 1.2));
      for (let x = x0 + 1.2; x < x0 + w - 1.2 && n < 160; x += 0.3)
        bread.setMatrixAt(
          n++,
          m.makeTranslation(x + rnd() * 0.05, y + 0.1, z - 1.2 + (rnd() - 0.5) * 0.3),
        );
    }
    bread.count = n;
    this.scene.add(new THREE.Mesh(mergeGeometries(shelves), wood), bread);

    const pendant = new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: new THREE.Color(1, 0.7, 0.35),
      emissiveIntensity: 4,
    });
    const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.22, 16, 12), pendant, 4);
    for (let i = 0; i < 4; i++)
      lamps.setMatrixAt(i, m.makeTranslation(x0 + 1.6 + (i * (w - 3.2)) / 3, 2.7, z - 2));
    this.scene.add(lamps);
    this.glows.push({ x: x0 + w / 2, apply: (l) => (pendant.emissiveIntensity = 4 * l) });

    // Café table and a chalkboard on the pavement.
    const metal = new THREE.MeshStandardMaterial({
      color: 0x1b1b1d,
      metalness: 0.7,
      roughness: 0.4,
    });
    const table = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.04, 20), metal);
    table.position.set(x0 + w - 1.5, 0.92, z + 1.6);
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.76, 8), metal);
    leg.position.set(x0 + w - 1.5, 0.54, z + 1.6);
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(0.6, 0.9, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x1f2320, roughness: 0.9 }),
    );
    board.position.set(x0 + 1.4, 0.62, z + 1.2);
    board.rotation.set(-0.12, 0.3, 0);
    this.scene.add(table, leg, board);
  }

  private signs(): void {
    const z = SHOP_FRONT + 0.25;
    const add = (
      map: THREE.Texture,
      x: number,
      w: number,
      intensity: number,
      generator: boolean,
      place = '',
    ) => {
      const mat = new THREE.MeshStandardMaterial({
        map,
        emissiveMap: map,
        emissive: 0xffffff,
        emissiveIntensity: intensity,
        roughness: 0.5,
      });
      const sign = new THREE.Mesh(new THREE.BoxGeometry(w, w / 4, 0.18), [
        this.signEdge,
        this.signEdge,
        this.signEdge,
        this.signEdge,
        mat,
        this.signEdge,
      ]);
      sign.position.set(x, 4.15, z);
      sign.userData['pick'] = place;
      this.scene.add(sign);
      const apply = (l: number) => (mat.emissiveIntensity = intensity * (0.03 + 0.97 * l));
      if (generator) this.generatorBacked(apply);
      else this.glows.push({ x, apply });
    };
    add(marketSign(), -10.5, 6.2, 0.9, false, 'market');
    add(bankSign(), 2.7, 7, 0.9, true, 'bank');
    add(bakerySign(), 16.6, 5.2, 0.8, false);

    // Blue light line under the bank sign, the ATM, and wall lamps on the piers.
    const led = new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: 0x3b6dff,
      emissiveIntensity: 4,
    });
    const strip = new THREE.Mesh(new THREE.BoxGeometry(7, 0.05, 0.05), led);
    strip.position.set(2.7, 3.25, z + 0.08);
    this.scene.add(strip);
    this.generatorBacked((l) => (led.emissiveIntensity = 4 * l));

    const atmBody = new THREE.Mesh(
      new THREE.BoxGeometry(1.3, 2.4, 0.3),
      new THREE.MeshStandardMaterial({ color: 0x163a8e, roughness: 0.5 }),
    );
    atmBody.position.set(10.1, 1.36, SHOP_FRONT + 0.15);
    const screen = atmScreen('Welcome');
    const atmMat = new THREE.MeshStandardMaterial({
      map: screen,
      emissiveMap: screen,
      emissive: 0xffffff,
      emissiveIntensity: 1.2,
    });
    const atmScreenMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.46), atmMat);
    atmScreenMesh.position.set(10.1, 1.6, SHOP_FRONT + 0.31);
    atmBody.userData['pick'] = 'bank';
    atmScreenMesh.userData['pick'] = 'bank';
    this.scene.add(atmBody, atmScreenMesh);
    this.atm = { material: atmMat, shown: 0 };
    this.generatorBacked((l) => (atmMat.emissiveIntensity = 1.2 * l));

    const sconce = new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: new THREE.Color(1, 0.75, 0.45),
      emissiveIntensity: 5,
    });
    for (const x of [-16.9, -3.9, 9.0, 22.4]) {
      const s = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.28, 0.14), sconce);
      s.position.set(x, 3.35, SHOP_FRONT + 0.08);
      this.scene.add(s);
    }
    this.glows.push({ x: 0, apply: (l) => (sconce.emissiveIntensity = 5 * l) });
  }

  private readonly signEdge = new THREE.MeshStandardMaterial({
    color: 0x111318,
    metalness: 0.5,
    roughness: 0.4,
  });

  private balconies(
    masses: { x0: number; x1: number; floors: number; back: number }[],
    groundH: number,
    floorH: number,
  ): void {
    const slab = new THREE.MeshStandardMaterial({ color: 0xe6dccb, roughness: 0.85 });
    const glass = new THREE.MeshStandardMaterial({
      color: 0x9fb6c4,
      transparent: true,
      opacity: 0.28,
      roughness: 0.05,
      metalness: 0.6,
    });
    const rail = new THREE.MeshStandardMaterial({
      color: 0x2b2d30,
      metalness: 0.7,
      roughness: 0.35,
    });
    const green = new THREE.MeshStandardMaterial({
      map: leafTexture('green'),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.8,
    });
    const slabs: THREE.BufferGeometry[] = [];
    const glasses: THREE.BufferGeometry[] = [];
    const rails: THREE.BufferGeometry[] = [];
    const leaves: THREE.Matrix4[] = [];
    const down = new THREE.MeshStandardMaterial({
      color: 0x000000,
      emissive: new THREE.Color(1, 0.8, 0.55),
      emissiveIntensity: 3,
    });
    const downs: THREE.BufferGeometry[] = [];
    masses.forEach((ms, k) => {
      const z = SHOP_FRONT + ms.back;
      for (let f = 0; f < ms.floors; f++) {
        const y = groundH + f * floorH;
        for (let x = ms.x0 + 2.2; x < ms.x1 - 2.5; x += 6.2) {
          const bw = 3.6;
          slabs.push(placed(new THREE.BoxGeometry(bw, 0.22, 1.5), x + bw / 2, y + 0.11, z + 0.75));
          glasses.push(placed(new THREE.PlaneGeometry(bw, 1.0), x + bw / 2, y + 0.72, z + 1.49));
          rails.push(placed(new THREE.BoxGeometry(bw, 0.05, 0.06), x + bw / 2, y + 1.24, z + 1.49));
          downs.push(
            placed(
              new THREE.CircleGeometry(0.09, 10).rotateX(Math.PI / 2),
              x + bw / 2,
              y - 0.01,
              z + 1.0,
            ),
          );
          if ((f + k) % 2 === 0)
            leaves.push(
              ...crownCards(new THREE.Vector3(x + 0.6, y + 1.4, z + 1.2), 0.7, 24, f * 31 + k),
            );
        }
      }
      // Greenery spilling over the roof edge, as on the reference photos.
      for (let x = ms.x0 + 1; x < ms.x1 - 1; x += 3.5) {
        leaves.push(
          ...crownCards(
            new THREE.Vector3(x, groundH + ms.floors * floorH + 0.3, z + 0.2),
            1.0,
            20,
            Math.round(x * 7),
          ),
        );
      }
    });
    this.scene.add(
      new THREE.Mesh(mergeGeometries(slabs), slab),
      new THREE.Mesh(mergeGeometries(glasses), glass),
      new THREE.Mesh(mergeGeometries(rails), rail),
      new THREE.Mesh(mergeGeometries(downs), down),
    );
    this.glows.push({ x: 0, apply: (l) => (down.emissiveIntensity = 3 * l) });
    this.scene.add(this.cards(leaves, green, 0.5));
  }

  /** Lit and unlit windows on a facade, all in one instanced mesh. */
  private windows(
    masses: { x0: number; x1: number; floors: number; z: number }[],
    groundH: number,
    floorH: number,
    seed: number,
  ): void {
    const rnd = mulberry(seed);
    const list: { m: THREE.Matrix4; on: THREE.Color; x: number }[] = [];
    for (const ms of masses) {
      for (let f = 0; f < ms.floors; f++) {
        for (let x = ms.x0 + 0.9; x < ms.x1 - 0.8; x += 2.05) {
          const lit = rnd() < 0.45;
          const warmth = rnd();
          const on = lit
            ? new THREE.Color(1.6, 1.15 - warmth * 0.25, 0.7 - warmth * 0.3)
            : new THREE.Color(0.05, 0.055, 0.07);
          list.push({
            m: new THREE.Matrix4().makeTranslation(
              x + 0.6,
              groundH + f * floorH + 1.55,
              ms.z + 0.01,
            ),
            on,
            x,
          });
        }
      }
    }
    const mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1.2, 1.75),
      new THREE.MeshBasicMaterial({ map: windowTexture() }),
      list.length,
    );
    list.forEach((w, i) => {
      mesh.setMatrixAt(i, w.m);
      mesh.setColorAt(i, w.on);
    });
    this.scene.add(mesh);
    const off = new THREE.Color(0.035, 0.04, 0.05);
    const c = new THREE.Color();
    let last = -1;
    this.glows.push({
      x: (masses[0].x0 + masses[masses.length - 1].x1) / 2,
      apply: (level) => {
        if (level === last) return;
        last = level;
        list.forEach((w, i) => mesh.setColorAt(i, c.copy(off).lerp(w.on, level)));
        mesh.instanceColor!.needsUpdate = true;
      },
    });
  }

  /** The rest of the street, on both sides, fading into the fog. */
  private otherBuildings(stone: THREE.MeshStandardMaterial): void {
    const rnd = mulberry(5);
    const geos: THREE.BufferGeometry[] = [];
    const masses: { x0: number; x1: number; floors: number; z: number }[] = [];
    const add = (x0: number, x1: number, zFront: number, floors: number, facingSouth: boolean) => {
      const h = 3.6 + floors * 3.1;
      const d = 12;
      geos.push(
        placed(
          meterBox(x1 - x0, h, d, 3.4),
          (x0 + x1) / 2,
          h / 2,
          facingSouth ? zFront - d / 2 : zFront + d / 2,
        ),
      );
      if (facingSouth) masses.push({ x0, x1, floors, z: zFront });
    };
    for (let x = 30; x < 150;) {
      const w = 14 + rnd() * 10;
      add(x, x + w - 1.5, SHOP_FRONT + (rnd() - 0.5), 3 + Math.floor(rnd() * 3), true);
      x += w;
    }
    for (let x = -34; x > -150;) {
      const w = 14 + rnd() * 10;
      add(x - w + 1.5, x, SHOP_FRONT + (rnd() - 0.5), 3 + Math.floor(rnd() * 3), true);
      x -= w;
    }
    // Far side of the street, behind a low garden wall.
    for (let x = -150; x < 150;) {
      const w = 14 + rnd() * 12;
      add(x, x + w - 3, SOUTH_EDGE + 6 + rnd() * 3, 2 + Math.floor(rnd() * 3), false);
      x += w;
    }
    geos.push(placed(meterBox(300, 1.1, 0.4, 3.4), 0, 0.71, SOUTH_EDGE + 0.2));
    this.scene.add(new THREE.Mesh(mergeGeometries(geos.map((g) => g.toNonIndexed())), stone));
    this.windows(
      masses.map((m) => ({ ...m, floors: m.floors, x0: m.x0, x1: m.x1 })),
      3.6,
      3.1,
      9,
    );

    // Bougainvillea over the garden wall.
    const pink = new THREE.MeshStandardMaterial({
      map: leafTexture('pink'),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.7,
    });
    const blossoms: THREE.Matrix4[] = [];
    for (let x = -60; x < 40; x += 4.5 + rnd() * 5)
      blossoms.push(
        ...crownCards(
          new THREE.Vector3(x, 1.6, SOUTH_EDGE + 0.5),
          1.2,
          40,
          Math.round(x * 3 + 100),
        ),
      );
    this.scene.add(this.cards(blossoms, pink, 0.55));
  }

  private streetFurniture(): void {
    const black = new THREE.MeshStandardMaterial({
      color: 0x141517,
      metalness: 0.6,
      roughness: 0.45,
    });
    const bollards = new THREE.InstancedMesh(bollardGeometry(), black, 14);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 14; i++)
      bollards.setMatrixAt(i, m.makeTranslation(-16 + i * 2.6, 0.16, -ROAD - 0.7));
    this.scene.add(bollards);

    const concrete = new THREE.MeshStandardMaterial({ color: 0xb9b4aa, roughness: 0.9 });
    const flowers = new THREE.MeshStandardMaterial({
      map: leafTexture('pink'),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    const green = new THREE.MeshStandardMaterial({
      map: leafTexture('green'),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
    });
    const bloom: THREE.Matrix4[] = [];
    const leaf: THREE.Matrix4[] = [];
    for (const [x, z] of [
      [-6.5, -8.4],
      [7.5, -8.4],
      [-24, 6.6],
      [-20, -6],
    ]) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.7, 0.9), concrete);
      box.position.set(x, 0.51, z);
      this.scene.add(box);
      leaf.push(...crownCards(new THREE.Vector3(x, 1.05, z), 0.45, 16, Math.round(x * 13)));
      bloom.push(...crownCards(new THREE.Vector3(x, 1.15, z), 0.4, 12, Math.round(x * 17)));
    }
    this.scene.add(this.cards(leaf, green, 0.45), this.cards(bloom, flowers, 0.35));
  }

  private trees(): void {
    const trunk = new THREE.MeshStandardMaterial({ color: 0x4a3a2c, roughness: 0.95 });
    const green = new THREE.MeshStandardMaterial({
      map: leafTexture('green'),
      alphaTest: 0.45,
      side: THREE.DoubleSide,
      roughness: 0.75,
    });
    const cards: THREE.Matrix4[] = [];
    const trunks: THREE.BufferGeometry[] = [];
    const spots: [number, number][] = [];
    for (let x = -60; x <= 80; x += 9) spots.push([x + 1.5, -ROAD - 1.6]);
    for (let x = -64; x <= 80; x += 10) spots.push([x, ROAD + 1.4]);
    spots.forEach(([x, z], i) => {
      if (x > -14 && x < 10 && z < 0) return; // keep the shop signs in view
      if (z > 0 && x > -32 && x < -16) return; // keep the street camera out of the leaves
      const h = 3.2 + (i % 3) * 0.4;
      trunks.push(placed(new THREE.CylinderGeometry(0.1, 0.16, h, 8), x, h / 2 + 0.16, z));
      cards.push(...crownCards(new THREE.Vector3(x, h + 1.1, z), 1.9, 170, i * 97 + 1));
    });
    this.scene.add(new THREE.Mesh(mergeGeometries(trunks), trunk), this.cards(cards, green, 0.75));
  }

  private cars(): void {
    const spots: [number, number, number][] = [];
    for (const x of [26, 31.5, 37, 43, 49, 55, 61]) spots.push([x, -ROAD + 1.1, 0]);
    for (const x of [-36, -42, -48, -55]) spots.push([x, -ROAD + 1.1, 0]);
    for (const x of [-38, -30, 14, 22, 33, 45]) spots.push([x, ROAD - 1.1, Math.PI]);
    spots.forEach(([x, z, ry], i) => {
      const c = car(i * 7 + 3, this.env);
      c.position.set(x, 0, z);
      c.rotation.y = ry;
      this.scene.add(c);
    });
  }

  private lighting(): void {
    const sky = new THREE.HemisphereLight(0x4a5a8a, 0x1a140e, 0.9);
    this.scene.add(sky);
    // Part of the night glow is the city itself, so a blackout darkens it.
    this.glows.push({ x: ORIGIN_X, apply: (l) => (sky.intensity = 0.3 + 0.6 * l) });
    const moon = new THREE.DirectionalLight(0x8fa6dd, 0.35);
    moon.position.set(-40, 60, -80);
    this.scene.add(moon);

    const black = new THREE.MeshStandardMaterial({
      color: 0x15161a,
      metalness: 0.6,
      roughness: 0.45,
    });
    const bulbs: THREE.MeshStandardMaterial[] = [];
    const place = (x: number, z: number, faceRoad: boolean, real: boolean) => {
      const bulb = new THREE.MeshStandardMaterial({
        color: 0x000000,
        emissive: new THREE.Color(1, 0.82, 0.55),
        emissiveIntensity: 6,
      });
      bulbs.push(bulb);
      const { group, head } = streetLight(black, bulb);
      group.position.set(x, 0.16, z);
      group.rotation.y = faceRoad === z < 0 ? 0 : Math.PI;
      this.scene.add(group);
      let light: THREE.SpotLight | null = null;
      if (real) {
        light = new THREE.SpotLight(0xffc98a, 38, 20, 1.0, 0.75, 1.8);
        const p = head
          .clone()
          .applyMatrix4(group.matrix.compose(group.position, group.quaternion, group.scale));
        light.position.copy(p);
        light.target.position.set(p.x, 0, p.z);
        this.scene.add(light, light.target);
      }
      this.glows.push({
        x,
        apply: (l) => {
          bulb.emissiveIntensity = 6 * l;
          if (light) light.intensity = 38 * l;
        },
      });
    };
    // In front of the piers between shops, never in front of a sign.
    for (const x of [-72, -58, -44, -30, -17, -2.2, 24, 36, 50, 64, 78, 92, 106])
      place(x, -ROAD - 0.8, true, x > -40 && x < 30);
    // None on the near pavement around the camera: they would block the view.
    for (let x = -7; x <= 110; x += 14) place(x, ROAD + 0.8, true, x < 20);
    this.facadeWash();
    this.emergencyLight();
  }

  /** A battery-backed red emergency light in the shop: it comes on only when the power is gone. */
  private emergencyLight(): void {
    const red = new THREE.PointLight(0xff3344, 0, 12, 1.6);
    red.position.set(-9, 3.2, SHOP_FRONT - 1.2);
    const lamp = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.18, 0.05),
      new THREE.MeshStandardMaterial({ color: 0x220000, emissive: 0xff2233, emissiveIntensity: 0 }),
    );
    lamp.position.set(-9, 3.35, SHOP_FRONT - 0.25);
    this.scene.add(red, lamp);
    this.glows.push({
      x: ORIGIN_X,
      apply: (l) => {
        red.intensity = (1 - l) * 9;
        (lamp.material as THREE.MeshStandardMaterial).emissiveIntensity = (1 - l) * 3;
      },
    });
  }

  /** Warm uplights on the stone, as on the reference photos. They belong to the block, so they go dark too. */
  private facadeWash(): void {
    for (const x of [-25, -10.5, 2.7, 16.6, 28]) {
      const wash = new THREE.SpotLight(0xffd29a, 70, 18, 0.9, 0.9, 1.5);
      wash.position.set(x, 0.4, SHOP_FRONT + 3);
      wash.target.position.set(x, 9, SHOP_FRONT - 0.5);
      this.scene.add(wash, wash.target);
      if (x === 2.7) this.generatorBacked((l) => (wash.intensity = 70 * l));
      else this.glows.push({ x, apply: (l) => (wash.intensity = 70 * l) });
    }
  }

  // ---- helpers ----

  private cards(
    list: THREE.Matrix4[],
    material: THREE.Material,
    size: number,
  ): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(size, size),
      material,
      list.length,
    );
    const rnd = mulberry(list.length);
    const c = new THREE.Color();
    list.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, c.setScalar(0.75 + rnd() * 0.35));
    });
    return mesh;
  }

  /** The bank has a generator: it keeps its light whatever happens to the App. */
  private generatorBacked(apply: (level: number) => void): void {
    apply(1);
  }
}

const groundGlassHeight = 3.3;
