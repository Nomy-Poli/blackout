import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  output,
  untracked,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { UniversesStore } from '../universes/universes-store';
import { SceneSync } from './scene-sync';
import type { SceneState, StreetScene, TileVerdict, ViewName } from '../../scene/street-scene';

/** Hosts the Three.js street: the main stage. Loaded lazily; without WebGL the panels below still tell the story. */
@Component({
  selector: 'bl-street-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <p class="fallback">3D view unavailable on this device. Everything below is the same run.</p>
    } @else {
      <div class="stage">
        <canvas #canvas role="img" [attr.aria-label]="label()"></canvas>
        <p class="badge" [class.off]="!state().power" data-testid="power" aria-live="polite">
          @if (state().power) {
            <span aria-hidden="true">●</span> Power on
          } @else {
            <span aria-hidden="true">○</span> No power · only the bank runs on a generator
          }
        </p>
        <div class="views" role="group" aria-label="Camera">
          @for (v of shownViews(); track v.id) {
            <button type="button" [attr.aria-pressed]="view() === v.id" (click)="go(v.id)">
              {{ v.name }}
            </button>
          }
        </div>
        <p class="hint">Drag to look around · scroll or pinch to zoom</p>
      </div>
    }
  `,
  styles: `
    :host {
      display: block;
    }
    .stage {
      position: relative;
    }
    canvas {
      display: block;
      width: 100%;
      aspect-ratio: 16 / 9;
      max-height: 80vh;
      border-radius: 12px;
      background: #070a12;
      touch-action: none;
      cursor: grab;
    }
    canvas:active {
      cursor: grabbing;
    }
    .badge,
    .views,
    .hint {
      position: absolute;
      margin: 0;
    }
    .badge {
      top: 12px;
      left: 12px;
      padding: 6px 12px;
      border-radius: 99px;
      background: rgb(7 10 18 / 75%);
      color: var(--live);
      font-weight: 600;
    }
    .badge.off {
      color: var(--red);
    }
    .views {
      top: 12px;
      right: 12px;
      display: flex;
      gap: 6px;
    }
    .views button {
      font: inherit;
      color: var(--text);
      background: rgb(7 10 18 / 75%);
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 6px 12px;
      min-height: 36px;
      cursor: pointer;
    }
    .views button[aria-pressed='true'] {
      border-color: var(--live);
    }
    .hint {
      bottom: 10px;
      left: 12px;
      color: var(--muted);
      font-size: 0.8rem;
    }
    .fallback {
      color: var(--muted);
    }
    @media (max-width: 720px) {
      canvas {
        aspect-ratio: 3 / 4;
      }
      .badge {
        right: 12px;
        top: 56px;
        font-size: 0.85rem;
      }
    }
  `,
})
export class StreetView {
  readonly state = input.required<SceneState>();
  /** The visitor clicked a place on the street: 'bank', 'market' or 'vault'. */
  readonly picked = output<string>();
  protected readonly views: readonly { id: ViewName; name: string }[] = [
    { id: 'shop', name: 'Shop' },
    { id: 'street', name: 'Street' },
    { id: 'drone', name: 'Drone' },
    { id: 'bank', name: 'Bank' },
  ];
  protected readonly view = signal<ViewName>('shop');
  private readonly store = inject(UniversesStore);
  private readonly sync = inject(SceneSync);
  protected readonly shownViews = computed(() =>
    this.store.results().length > 0
      ? [...this.views, { id: 'universes' as const, name: 'Universes' }]
      : this.views,
  );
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
        this.scene = new StreetScene(el, {
          baseUrl: this.document.baseURI,
          reducedMotion,
          onPick: (i) => this.store.pick(i),
          onPickPlace: (place) => this.picked.emit(place),
        });
        this.pushUniverses();
        this.sync.busy = () => this.scene?.busy() ?? false;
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
    effect(() => this.pushUniverses());
    // When the verdict appears the customer walks to the cash machine; follow her there, and come back for the next run.
    let auto = false;
    effect(() => {
      const ended = !!this.state().story?.verdict;
      untracked(() => {
        if (ended && this.view() === 'shop') {
          auto = true;
          this.go('bank');
        } else if (!ended && auto && this.view() === 'bank') {
          auto = false;
          this.go('shop');
        }
      });
    });
    // A new exploration flies up to the universes; picking one flies back down to its street.
    effect(() => {
      if (this.store.running() && untracked(() => this.view()) !== 'universes')
        untracked(() => this.go('universes'));
    });
    effect(() => {
      if (this.store.opened() >= 0) untracked(() => this.go('shop'));
    });
    destroy.onDestroy(() => this.scene?.dispose());
  }

  private pushUniverses(): void {
    const results = this.store.results();
    const planned = this.store.planned();
    const verdicts: TileVerdict[] = results.map((r) => r.verdict);
    // Planned universes not run yet are drawn dark, so the grid fills with colour as results arrive.
    while (verdicts.length < planned && this.store.running()) verdicts.push('Pending');
    this.scene?.setUniverses(verdicts, this.store.selected());
  }

  protected go(view: ViewName): void {
    this.view.set(view);
    this.scene?.setView(view);
  }
}
