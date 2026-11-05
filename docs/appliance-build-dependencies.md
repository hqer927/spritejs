# Appliance runtime dependency lock

The Appliance Plugin build uses this repository at a pinned commit. Use pnpm
10.33.2 and the committed `pnpm-lock.yaml` for both local and CI builds:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm test:mask
pnpm test:rendering-probe
pnpm compile:appliance
```

The initial lock preserves the dependencies used for the approved Appliance
1.1.48 candidate, including `@babel/core` and `@babel/runtime` 7.29.7,
`@mesh.js/core` 1.1.23, `gl-renderer` 0.13.6 and `gl-matrix` 3.4.4.
Package install scripts are unnecessary for compiling the Appliance ESM runtime.

Dependency updates must explicitly update the lockfile and pass the runtime
build, rendering probes and Appliance main-thread/Worker regression tests.
Update the pinned SpriteJS commit in the Appliance Plugin CI configuration
together with the dependency change. Release builds must retain their source
commit, lockfile hash and artifact hashes.
