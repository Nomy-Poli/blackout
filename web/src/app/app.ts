import { ChangeDetectionStrategy, Component } from '@angular/core';
import { Lab } from './features/lab/lab';

@Component({
  selector: 'bl-root',
  imports: [Lab],
  template: '<bl-lab />',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class App {}
