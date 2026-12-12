# Profiling tools by language

Prefer what the project already uses. Write profile output to the scratch folder.

| Language / area | Quick timing                                                                    | CPU profile                                                                                 | Memory                                                           |
| --------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Node.js         | `console.time` / `performance.now()`                                            | `node --cpu-prof script.js` (open the `.cpuprofile` in Chrome DevTools); `npx clinic flame` | `node --heap-prof`, `--inspect` + DevTools heap snapshots        |
| Python          | `python -m timeit`, `time.perf_counter()`                                       | `python -m cProfile -s cumtime script.py`; `py-spy record -o out.svg -- python script.py`   | `tracemalloc`, `memray run script.py`                            |
| Go              | `testing.B` benchmarks (`go test -bench . -benchmem`)                           | `go test -cpuprofile cpu.out`, then `go tool pprof -top cpu.out`; `net/http/pprof`          | `-memprofile mem.out`, `go tool pprof -sample_index=alloc_space` |
| Rust            | `criterion` benchmarks, `cargo bench`                                           | `cargo flamegraph`, `perf record` + `perf report`                                           | `heaptrack`, `dhat`                                              |
| Java / Kotlin   | JMH benchmarks                                                                  | Java Flight Recorder (`-XX:+FlightRecorder`, `jcmd <pid> JFR.start`), async-profiler        | JFR, `jmap -histo <pid>`, heap dumps                             |
| .NET            | `BenchmarkDotNet`                                                               | `dotnet-trace collect -p <pid>`                                                             | `dotnet-counters`, `dotnet-gcdump`                               |
| Ruby            | `Benchmark.measure`                                                             | `stackprof`, `rbspy record`                                                                 | `memory_profiler`                                                |
| PHP             | `microtime(true)`                                                               | Xdebug profiler, SPX                                                                        | `memory_get_peak_usage()`                                        |
| Browser         | Performance panel, `performance.mark/measure`                                   | DevTools Performance recording; Lighthouse                                                  | DevTools Memory (heap snapshots, allocation timeline)            |
| SQL             | the database's query timing / slow query log                                    | `EXPLAIN ANALYZE` (PostgreSQL, MySQL 8+), `EXPLAIN QUERY PLAN` (SQLite)                     | —                                                                |
| Builds / tests  | `time npm run build`; test runners' `--durations` (pytest), `--verbose` timings | webpack `--profile --json`, `vite --profile`, `tsc --extendedDiagnostics`                   | —                                                                |

Reading a profile: sort by cumulative (inclusive) time to find the slow path, then by self time to find the hot
function on it. In flame graphs, wide boxes are where time goes.
