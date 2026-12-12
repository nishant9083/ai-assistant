---
name: performance
description: Finds and fixes performance problems by measuring first — slow requests, pages, queries, builds or tests, high memory or CPU use, timeouts. Use when something is slow or uses too many resources, or when asked to optimize code.
---

# Performance

Measure, don't guess. Most time is spent in a few places, and they are rarely where intuition says.

## 1. Define the problem

What is slow, how slow (numbers), under what input size or load, and what would be fast enough. Find or build a
repeatable way to trigger it: a test, a script in the scratch folder, a benchmark, a specific request.

## 2. Measure

- Time it first (`time <command>`, `Measure-Command { … }` in PowerShell, timestamps around the suspect code).
- Then profile to see where the time goes. The tools for each language are in
  [reference/profilers.md](reference/profilers.md).
- For databases, look at the queries actually run and their plans (`EXPLAIN ANALYZE`), and count them per request.

## 3. Look for the usual causes

- Work repeated in a loop: N+1 queries, the same file or API read many times, regexes or objects rebuilt per item.
- The wrong data structure or algorithm: list lookups in a loop (use a set/map), nested loops over large inputs,
  repeated sorting or string concatenation in a loop.
- Missing database indexes, `SELECT *` of large rows, unpaginated queries.
- Blocking I/O done serially that could be batched or done concurrently; synchronous calls on an event loop.
- Loading everything into memory instead of streaming; unbounded caches; leaks from listeners, timers or global
  collections that only grow.
- Front end: oversized bundles, re-rendering large trees, layout thrashing, unoptimized images.

## 4. Fix the biggest cost first

Change one thing, measure again with the same reproduction, and keep the change only if it clearly helps. Prefer
simple fixes (an index, a set, batching, caching a pure result) over clever ones. Keep behaviour identical and run
the tests.

## Report

The measurements before and after, what the cause was (with `file:line`), what you changed, and remaining hot spots.
