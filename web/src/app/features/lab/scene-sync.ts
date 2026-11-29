import { Injectable } from '@angular/core';

/**
 * Lets playback wait for the street: while someone is walking or a coin is flying, the next event waits.
 * Without a 3D view (2D only, or no WebGL) nothing is ever busy, and playback keeps its own pace.
 */
@Injectable()
export class SceneSync {
  busy: () => boolean = () => false;
}
