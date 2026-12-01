---
title: Dockerfile-specific ignore rules must admit frontend build inputs
date: 2026-12-01
category: build-errors
module: Container web build
problem_type: build_error
component: infrastructure
symptoms:
  - Docker reports that clients/web package and source paths are not found during COPY
  - BuildKit warns that frontend files are excluded by Dockerfile.dockerignore
root_cause: config_error
resolution_type: config_change
severity: medium
tags: [docker, dockerignore, frontend, multi-stage-build]
---

# Dockerfile-specific ignore rules must admit frontend build inputs

## Problem

Adding a Node build stage to `deploy/compose/Dockerfile` failed even though
`clients/web` existed in the checkout. BuildKit could not calculate checksums
for any frontend `COPY` instruction.

## Symptoms

- `COPY clients/web/package.json ...` reported that the source was not found.
- BuildKit's `CopyIgnoredFile` warning pointed at
  `deploy/compose/Dockerfile.dockerignore`.

## What Didn't Work

Changing the Dockerfile's `COPY` granularity could not help while the whole
`clients` tree was excluded before the build context reached the Dockerfile.

## Solution

Keep unrelated clients excluded while explicitly admitting the web source and
continuing to exclude local dependencies:

```dockerignore
clients/*
!clients/web
clients/web/node_modules
```

The Node stage can then copy the lockfile, configuration, public files,
scripts, and source required for a deterministic `npm ci` and Vite build.
Keep the generated bundle excluded at the context boundary as well:

```dockerignore
/web/dist
```

The anchored rule prevents a developer's ignored local bundle from entering
the Go stage through `COPY . .`; only the Node build stage supplies
`web/dist`.

## Why This Works

`deploy/compose/Dockerfile.dockerignore` is selected automatically for that
Dockerfile and filters the context before `COPY` runs. Its prior `clients`
rule made frontend files unavailable regardless of whether they existed on
disk. The narrower rule preserves context size without hiding the production
web build inputs.

## Prevention

- When a Docker stage starts consuming a previously excluded source tree,
  inspect the Dockerfile-specific ignore file as well as the Dockerfile and
  verify with a clean container build.
- Exclude generated cross-stage outputs from the context so a broad later
  `COPY` cannot mix local artifacts with the producing stage's output.

## Related Issues

- `deploy/compose/Dockerfile`
- `deploy/compose/Dockerfile.dockerignore`
