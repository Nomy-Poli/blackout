import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { EngineClient, WorkerClient } from './engine/engine-client';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    { provide: EngineClient, useClass: WorkerClient },
  ],
};
