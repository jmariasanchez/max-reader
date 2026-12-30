# Transport and export checks

From the project root:

```sh
HEGEL_SEED=20261221 HEGEL_TEST_CASES=1000 HEGEL_STATISTICS=1 cargo test --test transport -- --nocapture
scripts/check-tla.sh
```

The Rust tests use Hegel to generate command traces and a second scenario that forces pause, seek, same-page replacement, duplicate callbacks, exhaustion and replay. Neither test needs a book or audio device.

The second command requires Java. On first use it downloads [TLC revision 30a4862 from the TLA+ extension](https://github.com/tlaplus/vscode-tlaplus/blob/96ad1f0b73619c56909928f4e1c2d7437060b8b3/tools/tla2tools.jar). The script verifies SHA-256 on every run, including a cached copy or an offline copy supplied via `TLA2TOOLS_JAR`. Artifacts go to `target/formal`.

TLC explores every initial position, page lengths 0 to 3, seek targets 0 to 4, callbacks for every past or current generation, and transitions through generation 6. Increase the constants in `Transport.cfg` to widen the bounds. The token bound disables further increments, not wraps. Rust uses checked addition.

`Bounds` checks cursor and mode consistency. `Safety` uses the last command to check each transition, including those that must leave the player untouched. The model checks bounded safety, not eventual delivery, audio scheduling, or equivalence to the Rust implementation. In particular, a callback during pause is ignored. The caller must retain a drained completion until resume and discard it on token change. Loading another page must use `load` on the same transport so generations are not reused.

## Saving audio

The same script also runs `Publish.tla`. It models two reader processes exporting to one filename, with an external file present initially or created at any step. Each process owns a separate temporary file. The independent `finished` and `committing` phases represent encoder finalization followed by the last cancellation check. A cancellation after that check may be too late. A destination created after the initial existence check must still win over a later attempted save.

`Ownership` checks that at most one process owns the destination and neither terminal state keeps its temporary file. `Safety` checks destination stability, publication of complete audio only and cancellation before the commit boundary. This assumes a no-replace filesystem operation and normal cleanup on return. It does not model power loss, forced termination, unrelated deletion, or eventual completion.

`src/speech/tools.rs` implements the shared no-replace publication step. `src/reader/tests/audiobook.rs` checks late conflicts and cancellation against the actual encoder, and Hegel compares accepted one-based ranges to slices of a reference document. Run the [full suite](../README.md#verification) after preparing the voices to exercise these checks.
