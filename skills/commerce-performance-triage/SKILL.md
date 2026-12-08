---
name: commerce-performance-triage
description: Investigate an explicitly requested Adobe Commerce performance symptom and propose scoped measurements and evidence-backed improvements.
---

# Commerce performance triage

Define the slow operation, expected behavior, affected environment, and reproducible synthetic scenario before proposing an optimization. Record observed timings separately from user reports, static code observations, and hypotheses. Do not claim a bottleneck from code shape alone.

Use the verified project profile to narrow the path through storefront rendering, GraphQL/resolvers, service calls, database access, indexing, and caches. Check repeated work, excessive payloads, request fan-out, and cache identity/scope only where evidence connects them to the symptom. A faster shared cache must still isolate store/customer/company data.

Propose bounded measurements in the configured local runtime, with workload, warm/cold state, command, and before/after revision recorded. Run a profiler, benchmark, database query, cache operation, or project command only through an available explicitly authorized tool. Avoid production load tests, cache flushes, reindexing, environment changes, and new packages as automatic investigation steps.

Return a ranked hypothesis list, supporting evidence, missing measurements, and the smallest candidate improvement or next check. Use synthetic data. [Adobe's performance guide](https://experienceleague.adobe.com/en/docs/commerce-operations/performance-best-practices/overview) provides deployment context; it does not authorize operational changes or prove local performance gains.
