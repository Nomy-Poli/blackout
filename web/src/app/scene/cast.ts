import * as THREE from 'three';
import { LOOKS, Person } from './people';
import { HUMAN_LOOKS } from './humans';
import type { Human, PeopleKit } from './humans';

/** A drawn stand-in until the realistic characters have loaded, then a realistic one. */
type Figure = Person | Human;
type Who = keyof typeof HUMAN_LOOKS;
import type { Hold, Pose } from './people';
import type { StoryEvent, StoryFrame } from './story';
import { disposeObject, drone, label } from './story';

/**
 * The people on the street. Where each one stands, what they hold and what they say is folded from the event
 * log up to the playhead, so rewinding puts everyone back exactly. Walking between places is only the in-between.
 */

const P = (x: number, z: number) => new THREE.Vector3(x, 0.16, z);

/** Places on the street, and the paths between them. */
const NODES = {
  // Customers arrive along the shop's own pavement: short, readable walks.
  startA: P(-18, -6.3),
  startB: P(-3, -6.3),
  door: P(-10.5, -8.6),
  inside: P(-10.5, -10.6),
  shelfA: P(-13.2, -11.3),
  shelfB: P(-11.9, -11.3),
  counter: P(-6.6, -10.6),
  outside: P(-12.5, -7.4),
  outsideB: P(-9, -7.4),
  atm: P(10.1, -8.4),
  atmB: P(8.8, -8.2),
  bank: P(4, -8.9),
  // At the open end of the counter, so a fall happens in plain view.
  till: P(-8.0, -11.7),
  gapFront: P(-8.1, -10.5),
  gapBack: P(-8.1, -11.9),
  backroom: P(-5.6, -15.5),
} as const;
type Node = keyof typeof NODES;

const EDGES: [Node, Node][] = [
  ['startA', 'door'],
  ['startB', 'door'],
  ['door', 'inside'],
  ['inside', 'shelfA'],
  ['inside', 'shelfB'],
  ['inside', 'counter'],
  ['door', 'outside'],
  ['door', 'outsideB'],
  ['outside', 'atm'],
  ['outsideB', 'atmB'],
  ['door', 'bank'],
  // Behind the counter, around its end, never through the shelves.
  ['inside', 'gapFront'],
  ['gapFront', 'gapBack'],
  ['gapBack', 'till'],
  ['till', 'backroom'],
];

/** Where each person faces when standing still at a place. */
const FACING: Partial<Record<Node, number>> = {
  shelfA: Math.PI,
  shelfB: Math.PI,
  counter: Math.PI,
  till: Math.PI * 0.5,
  atm: Math.PI,
  atmB: Math.PI,
  bank: Math.PI,
  outside: 0,
  outsideB: 0,
  startA: Math.PI * 0.6,
  startB: -Math.PI * 0.6,
};

function route(from: Node, to: Node): Node[] {
  const prev = new Map<Node, Node | null>([[from, null]]);
  const queue: Node[] = [from];
  while (queue.length) {
    const n = queue.shift()!;
    if (n === to) break;
    for (const [a, b] of EDGES) {
      const next = a === n ? b : b === n ? a : null;
      if (next && !prev.has(next)) {
        prev.set(next, n);
        queue.push(next);
      }
    }
  }
  const path: Node[] = [];
  for (let n: Node | null = to; n; n = prev.get(n) ?? null) path.unshift(n);
  return path[0] === from ? path : [to];
}

interface Role {
  node: Node;
  pose: Pose;
  hold: Hold;
  say?: { text: string; color: number };
  visible: boolean;
}

function lookFor(name: string, generation: number): Who {
  if (name === 'cashier') return generation % 2 ? 'cashier2' : 'cashier';
  if (name === 'courier') return generation % 2 ? 'courier2' : 'courier';
  return name === 'B' ? 'second' : 'naomi';
}

/** People who work for the App, and so die with it. */
const STAFF = ['cashier', 'courier'];

/** Seconds the collapsed worker stays on the floor after the new one arrives. */
const GHOST_STAYS = 6;

const COLOR = { green: 0x45e08a, red: 0xff4d5e, orange: 0xffa24b, grey: 0xc8d2e4, gold: 0xffc86b };

/** Folds the log into who stands where, holding what, saying what. Pure: same events, same answer. */
export function blocking(
  events: readonly StoryEvent[],
  verdict: StoryFrame['verdict'],
): Record<string, Role> {
  const roles: Record<string, Role> = {
    cashier: { node: 'till', pose: 'idle', hold: 'none', visible: true },
  };
  const customer = (c: string | undefined): Role | undefined =>
    c && /^[A-Z]$/.test(c) ? (roles[c] ??= start(c)) : undefined;
  const start = (c: string): Role => ({
    node: c === 'B' ? 'startB' : 'startA',
    pose: 'idle',
    hold: 'none',
    visible: true,
  });
  const insideNodes: Node[] = ['inside', 'shelfA', 'shelfB', 'counter'];
  let courierAway = false;

  for (const e of events) {
    const c = customer(e.correlationId);
    const p = e.payload ?? {};
    switch (e.type) {
      case 'request.sent':
        if (c) {
          // First visit: to the shelf. A retry: straight back to the counter, product still in hand.
          const back = c.hold === 'product';
          Object.assign(c, {
            node: back ? 'counter' : e.correlationId === 'B' ? 'shelfB' : 'shelfA',
            pose: back ? 'idle' : 'reach',
            say: undefined,
          });
        }
        break;
      case 'db.memory':
        // The App takes the item out of stock: she takes it off the shelf and goes to pay.
        if (c && c.hold === 'none' && e.rows?.includes('Products')) {
          Object.assign(c, { hold: 'product', node: 'counter', pose: 'idle' });
        }
        break;
      case 'client.retry':
        if (c) c.say = { text: 'Trying again…', color: COLOR.gold };
        break;
      case 'client.noreply':
        if (c)
          Object.assign(c, { pose: 'helpless', say: { text: 'No answer…?', color: COLOR.grey } });
        break;
      case 'client.reply':
        if (c) {
          const kind = String(p['kind']);
          const good = kind === 'Paid' || kind === 'Accepted';
          const text: Record<string, string> = {
            Paid: '✓ Paid',
            Accepted: '✓ Order accepted',
            Declined: 'Card declined',
            SoldOut: 'Sold out',
          };
          Object.assign(c, {
            node: e.correlationId === 'B' ? 'outsideB' : 'outside',
            hold: good ? 'bag' : 'none',
            pose: good ? 'happy' : kind === 'Error' || kind === 'Conflict' ? 'helpless' : 'sad',
            say: {
              text: text[kind] ?? 'Something went wrong',
              color: good ? COLOR.green : kind in text ? COLOR.orange : COLOR.red,
            },
          });
        }
        break;
      case 'payment.charged':
      case 'payment.declined':
      case 'payment.replylost':
      case 'payment.deduplicated':
        // With an outbox the charge is made later by a background worker: a courier walks it to the bank.
        // Otherwise the cashier charges the card from the till (a coin flies to the bank).
        if (e.correlationId === 'worker') {
          roles['courier'] ??= { node: 'backroom', pose: 'idle', hold: 'none', visible: true };
          Object.assign(roles['courier'], { node: 'bank', hold: 'money', pose: 'idle' });
          courierAway = true;
        }
        break;
      case 'mail.sent': {
        const who = customer(String(p['to'] ?? '').match(/intent-([A-Z])@/)?.[1]);
        if (who)
          Object.assign(who, {
            hold: who.hold === 'bag' ? 'bag' : 'letter',
            say: { text: '✉ Order confirmed', color: COLOR.green },
          });
        break;
      }
      case 'app.crash':
        // The App's process dies: its staff collapse where they stand, customers inside are left in the dark.
        for (const k of STAFF)
          if (roles[k]) Object.assign(roles[k], { pose: 'collapsed', hold: 'none' });
        courierAway = false;
        for (const [k, r] of Object.entries(roles)) {
          if (!STAFF.includes(k) && insideNodes.includes(r.node))
            Object.assign(r, {
              pose: 'helpless',
              say: { text: 'The lights went out!', color: COLOR.grey },
            });
        }
        break;
      case 'app.restart':
        // A new process starts with empty memory: a new cashier comes in from the back.
        roles['cashier'] = { node: 'till', pose: 'idle', hold: 'none', visible: true };
        if (roles['courier'])
          roles['courier'] = { node: 'backroom', pose: 'idle', hold: 'none', visible: true };
        break;
      default:
        // The worker moving on to anything else means the courier is back from the bank.
        if (
          courierAway &&
          e.correlationId === 'worker' &&
          e.type !== 'step.reached' &&
          e.type !== 'db.sql'
        ) {
          Object.assign(roles['courier'], { node: 'backroom', hold: 'none' });
          courierAway = false;
        }
    }
  }

  // At the end everyone checks their account at the cash machine; the verdict is what they find.
  if (verdict) {
    for (const [k, r] of Object.entries(roles)) {
      if (STAFF.includes(k)) continue;
      const red = verdict.name === 'Red';
      Object.assign(r, {
        node: k === 'B' ? 'atmB' : 'atm',
        pose: red ? 'helpless' : r.pose === 'helpless' ? 'sad' : 'idle',
        say:
          k === 'A'
            ? {
                text: verdict.message,
                color: red ? COLOR.red : verdict.name === 'Orange' ? COLOR.orange : COLOR.green,
              }
            : r.say,
      });
    }
  }
  return roles;
}

interface Actor {
  person: Figure;
  node: Node;
  path: THREE.Vector3[];
  bubble?: THREE.Sprite;
  bubbleText?: string;
  generation: number;
}

export class Cast {
  private readonly group = new THREE.Group();
  private readonly actors = new Map<string, Actor>();
  private readonly ghosts: { person: Figure; born: number }[] = [];
  private kit?: PeopleKit;
  private last?: StoryFrame;
  private flying: { obj: THREE.Object3D; from: THREE.Vector3; to: string; start: number } | null =
    null;
  private lastSeq = -2;
  private crashes = 0;
  private now = 0;

  constructor(
    scene: THREE.Scene,
    private readonly reducedMotion: boolean,
  ) {
    scene.add(this.group);
  }

  set(frame: StoryFrame): void {
    this.last = frame;
    const events = frame.history ?? [];
    const stepped = frame.seq === this.lastSeq + 1;
    this.lastSeq = frame.seq;
    const roles = blocking(events, frame.verdict);
    const crashes = events.filter((e) => e.type === 'app.crash').length;
    const restarts = events.filter((e) => e.type === 'app.restart').length;

    for (const [name, role] of Object.entries(roles)) {
      let a = this.actors.get(name);
      const look = lookFor(name, restarts);
      if (!a) {
        a = { person: this.figure(look), node: role.node, path: [], generation: restarts };
        a.person.root.position.copy(NODES[role.node]);
        this.group.add(a.person.root);
        this.actors.set(name, a);
      }
      // A restart brings a new cashier; the old one stays on the floor for a moment, then fades.
      if (STAFF.includes(name) && a.generation !== restarts) {
        if (stepped && !this.reducedMotion) {
          this.ghosts.push({ person: a.person, born: this.now });
          a.person = this.figure(lookFor(name, restarts));
          this.group.add(a.person.root);
          a.person.root.position.copy(NODES.backroom);
          a.node = 'backroom';
        } else {
          a.person.root.position.copy(NODES[role.node]);
          a.node = role.node;
        }
        a.generation = restarts;
      }
      a.person.pose = role.pose;
      a.person.setHold(role.hold);
      if (role.node !== a.node) {
        const nodes = route(a.node, role.node);
        a.path = nodes.map((n) => NODES[n].clone());
        a.node = role.node;
        if (!stepped || this.reducedMotion) {
          a.person.root.position.copy(NODES[role.node]);
          a.path = [];
        }
      }
      this.say(a, role.say);
    }
    // Jumping in time removes people who do not exist yet (a second customer before her request).
    for (const [name, a] of this.actors) {
      if (!roles[name]) {
        a.person.root.removeFromParent();
        a.person.dispose();
        this.say(a, undefined);
        this.actors.delete(name);
      }
    }

    // Mail: the drone flies from the shop roof to the customer it is for.
    const last = events.at(-1);
    if (stepped && last?.type === 'mail.sent' && !this.reducedMotion) {
      const who = String(last.payload?.['to'] ?? '').match(/intent-([A-Z])@/)?.[1] ?? 'A';
      this.clearFlight();
      const obj = drone();
      this.group.add(obj);
      this.flying = { obj, from: new THREE.Vector3(-10.5, 4.6, -8.2), to: who, start: this.now };
    }
    if (!stepped) {
      this.clearFlight();
      for (const g of this.ghosts.splice(0)) this.drop(g.person);
    }
    this.crashes = crashes;
  }

  tick(t: number, dt: number): void {
    this.now = t;
    for (const a of this.actors.values()) {
      // A brisk but human walk; worried customers jog to the cash machine.
      const speed = a.node === 'atm' || a.node === 'atmB' ? 3.2 : 1.7;
      const root = a.person.root;
      let moving = false;
      if (a.path.length) {
        const target = a.path[0];
        const d = target.clone().sub(root.position);
        d.y = 0;
        const len = d.length();
        if (len < 0.05) a.path.shift();
        else {
          moving = true;
          root.position.addScaledVector(d.normalize(), Math.min(len, speed * dt));
          this.face(root, Math.atan2(d.x, d.z), dt);
        }
      }
      if (!moving) {
        const f = FACING[a.node];
        if (f !== undefined) this.face(root, f, dt);
      }
      a.person.update(t, dt, moving, speed);
      if (a.bubble)
        a.bubble.position
          .copy(root.position)
          .add(new THREE.Vector3(0, a.person.pose === 'collapsed' ? 0.9 : 2.25, 0));
    }
    for (let i = this.ghosts.length - 1; i >= 0; i--) {
      const g = this.ghosts[i];
      g.person.update(t, dt, false);
      const age = t - g.born;
      g.person.setOpacity(Math.max(0, 1 - Math.max(0, age - GHOST_STAYS) / 1.5));
      if (age > GHOST_STAYS + 1.5) {
        this.drop(g.person);
        this.ghosts.splice(i, 1);
      }
    }
    if (this.flying) {
      const f = this.flying;
      const target = this.actors
        .get(f.to)
        ?.person.root.position.clone()
        .add(new THREE.Vector3(0, 2.0, 0.3));
      const k = Math.min(1, (t - f.start) / 3.2);
      if (target) {
        const e = k * k * (3 - 2 * k);
        const control = f.from
          .clone()
          .lerp(target, 0.5)
          .add(new THREE.Vector3(0, 3.2, 3));
        f.obj.position.copy(new THREE.QuadraticBezierCurve3(f.from, control, target).getPoint(e));
        f.obj.rotation.y += dt * 4;
      }
      if (k >= 1) this.clearFlight();
    }
  }

  dispose(): void {
    this.clearFlight();
    for (const a of this.actors.values()) {
      a.person.dispose();
      if (a.bubble) disposeObject(a.bubble);
    }
    for (const g of this.ghosts) g.person.dispose();
    this.group.removeFromParent();
  }

  set visible(v: boolean) {
    this.group.visible = v;
  }

  /** Someone is still walking, falling or flying: the story should wait before its next step. */
  busy(): boolean {
    // The body left on the floor is scenery, not something to wait for.
    if (this.flying) return true;
    for (const a of this.actors.values()) if (a.path.length || a.person.settling) return true;
    return false;
  }

  get crashCount(): number {
    return this.crashes;
  }

  private say(a: Actor, say: Role['say']): void {
    const text = say?.text;
    if (text === a.bubbleText) return;
    if (a.bubble) {
      a.bubble.removeFromParent();
      disposeObject(a.bubble);
      a.bubble = undefined;
    }
    a.bubbleText = text;
    if (!say) return;
    a.bubble = label(say.text, say.color, 0.034);
    this.group.add(a.bubble);
  }

  private face(root: THREE.Object3D, angle: number, dt: number): void {
    let d = angle - root.rotation.y;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    root.rotation.y += d * Math.min(1, dt * (this.reducedMotion ? 60 : 10));
  }

  private clearFlight(): void {
    if (!this.flying) return;
    this.flying.obj.removeFromParent();
    disposeObject(this.flying.obj);
    this.flying = null;
  }

  /** Swaps every stand-in for a realistic character, keeping where each one is. */
  useKit(kit: PeopleKit): void {
    this.kit = kit;
    for (const a of this.actors.values()) {
      const at = a.person.root.position.clone();
      const turn = a.person.root.rotation.y;
      const fresh = this.figure(this.lookOf(a));
      fresh.root.position.copy(at);
      fresh.root.rotation.y = turn;
      this.drop(a.person);
      a.person = fresh;
      this.group.add(fresh.root);
    }
    for (const g of this.ghosts.splice(0)) this.drop(g.person);
    if (this.last) {
      this.lastSeq = this.last.seq - 2;
      this.set(this.last);
    }
  }

  private lookOf(a: Actor): Who {
    for (const [name, x] of this.actors) if (x === a) return lookFor(name, a.generation);
    return 'naomi';
  }

  private figure(who: Who): Figure {
    return this.kit ? this.kit.create(HUMAN_LOOKS[who]) : new Person(LOOKS[who]);
  }

  private drop(p: Figure): void {
    p.root.removeFromParent();
    p.dispose();
  }
}
