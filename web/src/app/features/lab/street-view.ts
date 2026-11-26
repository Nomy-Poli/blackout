import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import type { SceneState, StreetScene } from '../../scene/street-scene';

/** Hosts the Three.js street. Loaded lazily, and absent without WebGL: the panels below still tell the story. */
@Component({
  selector: 'bl-street-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <p class="fallback">3D view unavailable on this device. Everything below is the same run.</p>
    } @else {
      <canvas #canvas role="img" [attr.aria-label]="label()"></canvas>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    canvas {
      display: block;
      width: 100%;
      aspect-ratio: 16 / 9;
      max-height: 72vh;
      border-radius: 12px;
      background: #070a12;
    }
    .fallback {
      color: var(--muted);
    }
    @media (max-width: 720px) {
      canvas {
        aspect-ratio: 4 / 5;
      }
    }
  `,
})
export class StreetView {
  readonly state = input.required<SceneState>();
  protected readonly failed = signal(false);
  protected readonly label = signal('A street at night with a supermarket and a bank.');
  private readonly canvas = viewChild<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly document = inject(DOCUMENT);
  private scene: StreetScene | undefined;

  constructor() {
    const destroy = inject(DestroyRef);
    afterNextRender(async () => {
      const el = this.canvas()?.nativeElement;
      if (!el) return;
      try {
        const { StreetScene } = await import('../../scene/street-scene');
        const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
        this.scene = new StreetScene(el, { baseUrl: this.document.baseURI, reducedMotion });
        this.scene.setState(this.state());
        const ro = new ResizeObserver(() => this.scene?.resize());
        ro.observe(el);
        destroy.onDestroy(() => ro.disconnect());
      } catch {
        this.failed.set(true);
      }
    });
    effect(() => {
      const s = this.state();
      this.scene?.setState(s);
      this.label.set(
        s.power
          ? `A street at night with a supermarket and a bank. ${s.charges} charged, ${s.emails} emails sent.`
          : 'Blackout: the street is dark, only the bank on its generator still has light.',
      );
    });
    destroy.onDestroy(() => this.scene?.dispose());
  }
}
