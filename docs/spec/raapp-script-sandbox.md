# RA-App script sandbox (as-built)

A model writes JavaScript in two places: `raapp_compile` (`RAAppSandboxService`) and the expressions of an app's
`systems.yml` (`EffectsProcessorService`). Both run in **QuickJS compiled to WebAssembly**
(`apps/kalio-api/src/modules/raapp/guest-script-engine.ts`, packages `quickjs-emscripten-core` and
`@jitl/quickjs-singlefile-cjs-release-sync`, MIT). `node:vm` is not a security boundary and must not be used for
guest code.

| Topic | Rule |
|---|---|
| Border | JSON text goes in, JSON text comes out. No host object, function or error crosses |
| State | A new engine runtime for every run; nothing stays between runs |
| Limits | time (`RAAPP_VM_TIMEOUT_MS`, default 1 s, max 30 s; 5 s for `raapp_compile`), 32 MB memory, 256 KB stack, 8 M characters of result |
| After a limit | The WebAssembly module is thrown away; the next runs share one new module (about 15 ms). Releasing a runtime after such an error can abort the module |
| In-place changes | `output.list.push(1)` or `entity.stats.hp -= 1` is copied back to the pipeline |
| Values without JSON form | `undefined` stays, `NaN` and `Infinity` become `null`, a `Date` becomes text, functions are dropped, a Promise is an error |
| Random numbers | seeded per run from `node:crypto`, because the engine's own seed is the clock |
| Not available | `Intl` and locale formatting (`toLocaleString` gives plain digits), timers, network, modules |

One long native call, such as filling a very large array, is not interrupted by the time limit; the memory limit ends
it after a few seconds at most.

Target names in effects (`output.a.b`, component and field names) may not be `__proto__`, `constructor` or
`prototype` (`safe-key.util.ts`), because the pipeline writes them into server objects.
