import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, signal, viewChild } from '@angular/core';
import * as THREE from 'three';

@Component({
  selector: 'app-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #c width="640" height="300"></canvas>
    <p id="status">{{ status() }}</p>
    <button id="many" (click)="many(1000)">Run 1000</button>
    <pre id="log">{{ log() }}</pre>`,
})
export class App {
  readonly status = signal('booting');
  readonly log = signal('');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('c');
  private worker!: Worker;

  constructor() { afterNextRender(() => this.start()); }
  many(n: number) { this.worker.postMessage({ kind: 'many', n }); }

  private start() {
    const w = window as unknown as { spike: Record<string, unknown> };
    w.spike = { events: [] as unknown[], cubeY: [] as number[], firstPaintMs: performance.now() };
    const renderer = new THREE.WebGLRenderer({ canvas: this.canvas().nativeElement, antialias: true });
    const scene = new THREE.Scene(); scene.background = new THREE.Color(0x070a12);
    const cam = new THREE.PerspectiveCamera(50, 640 / 300, 0.1, 100); cam.position.set(0, 0, 18);
    const cube = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: 0x54e0c7 }));
    scene.add(cube);
    const draw = () => renderer.render(scene, cam);
    draw();
    this.worker = new Worker(new URL('./engine.worker', import.meta.url), { type: 'module' });
    this.worker.onerror = e => this.status.set('worker error ' + e.message);
    this.worker.onmessage = ({ data: m }) => {
      w.spike[m.kind] = m.data;
      this.log.update(l => l + m.kind + ' ' + JSON.stringify(m.data) + '\n');
      if (m.kind === 'ready') { w.spike['readyAtMs'] = performance.now(); this.status.set('ready'); this.worker.postMessage({ kind: 'one' }); }
      if (m.kind === 'event') {
        (w.spike['events'] as unknown[]).push(m.data);
        // Scene state derives from the engine's value only: 1 unit of stock = 1 world unit.
        if (typeof m.data.stock === 'number') cube.position.y = (m.data.stock - 9) * 4 - 1;
        cube.material.color.set(m.data.type === 'crash' ? 0xff4d5e : 0x54e0c7);
        draw(); (w.spike['cubeY'] as number[]).push(cube.position.y);
      }
      if (m.kind === 'one' || m.kind === 'many' || m.kind === 'error') this.status.set(m.kind + ' done');
    };
    this.worker.postMessage({ kind: 'boot', base: document.baseURI });
  }
}
