---
title: Assess DOMPurify advisories against the rendering pipeline
date: 2026-12-04
module: Web show-note sanitization
problem_type: best_practice
component: frontend
severity: medium
applies_when:
  - Assessing a DOMPurify advisory for publisher-controlled show notes
tags: [web, dompurify, security, dependencies, show-notes]
---

# Assess DOMPurify advisories against the rendering pipeline

## Context

An npm audit reported GHSA-hrxw-jjj6-2g2j against DOMPurify 3.4.18. The
dependency was upgraded to 3.5.1 in the web manifest and lockfile. A clean
install and audit then reported zero vulnerabilities, and the web checks,
unit tests, browser tests, and production build passed.

## Guidance

Distinguish a vulnerable dependency version from demonstrated application
exploitability. This advisory describes a nested-form parsing discrepancy with
`SAFE_FOR_TEMPLATES: true`, followed by a template engine compiling the reparsed
markup. Its published patched version is 3.5.0.

CastDock's `clients/web/src/components/ShowNotes.tsx` does not enable that option,
forbids forms, and renders sanitized HTML through React rather than compiling it
as a template. It does reparse the sanitized HTML to normalize links, so the
mere presence of a second parse is not sufficient to establish this advisory's
complete exploit chain. This assessment is specific to the cited advisory,
not a blanket claim that publisher markup is safe.

## Why This Matters

Patch the dependency without claiming a confirmed CastDock XSS incident or
changing sanitization policy to match the advisory's example. Keep the existing
sanitizer restrictions and hostile-markup tests; upgrading is not a reason to
weaken them. The scoped fix changed only DOMPurify's dependency resolution,
not unrelated packages or rendering behavior.

## When to Apply

Recheck applicability when sanitizer options, HTML reparsing, or the rendering
framework change. An audit warning is a prompt to patch and assess the actual
pipeline, not proof of exploitation or a reason to dismiss a dependency update.

## Related

- [GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j)
- Existing hostile-markup coverage: `clients/web/src/components/ShowNotes.test.tsx`.
