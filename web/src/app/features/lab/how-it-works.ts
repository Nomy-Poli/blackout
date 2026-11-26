import { ChangeDetectionStrategy, Component } from '@angular/core';

/** The crash model and its limits, in plain words. Mirrors docs/crash-model.md. */
@Component({
  selector: 'bl-how-it-works',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <details class="how">
      <summary><h2>How it works, and what is simulated</h2></summary>
      <div class="cols">
        <section>
          <h3>Real</h3>
          <ul>
            <li>
              The order process is C# on .NET 10, compiled to WebAssembly and running in your
              browser.
            </li>
            <li>
              Every row is written by Entity Framework Core to a real SQLite database. Transactions,
              commits and rollbacks are real.
            </li>
            <li>
              Every verdict is computed by checking eight rules against what the database and the
              outside world hold after the run.
            </li>
            <li>
              The code in the Inspector is the source that was compiled, copied in at build time.
            </li>
          </ul>
        </section>
        <section>
          <h3>Simulated</h3>
          <ul>
            <li>
              The bank and the email service are small in-memory fakes. They survive a crash, like
              real external services.
            </li>
            <li>
              Time is virtual and everything runs on one thread, so every run can be replayed
              exactly.
            </li>
            <li>
              A crash stops the App at a chosen point: nothing after it runs, not even
              <code>finally</code>. Open transactions are lost; committed data stays.
            </li>
            <li>
              The street, the vault and the coins are a picture of the run, drawn from its event
              log.
            </li>
          </ul>
        </section>
        <section>
          <h3>Limits</h3>
          <ul>
            <li>
              Only the App crashes. Disks never lose data, and the database never breaks its
              promises.
            </li>
            <li>At most two crashes per run. Interleaving is deterministic, not truly parallel.</li>
            <li>
              “Every universe” means every crash point this run reached, for the chosen seed. It is
              a thorough test, not a proof.
            </li>
            <li>Without WebGL, or with “2D only”, the same run is shown in plain panels.</li>
          </ul>
        </section>
      </div>
    </details>
  `,
  styles: `
    .how {
      margin: 24px 0;
      border-top: 1px solid var(--line);
      padding-top: 12px;
    }
    summary {
      cursor: pointer;
      min-height: 40px;
    }
    summary h2 {
      display: inline;
      font-size: 1.1rem;
    }
    .cols {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 8px 24px;
    }
    h3 {
      font-size: 0.95rem;
      margin: 12px 0 4px;
    }
    ul {
      margin: 0;
      padding-left: 1.2em;
      color: var(--muted);
    }
    li {
      margin: 4px 0;
    }
  `,
})
export class HowItWorks {}
