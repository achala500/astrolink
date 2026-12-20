# AstroLink Agent & Developer Guide

This document defines the standard local verification commands and lint/formatting rollout plan for developers and autonomous agents working in `achala500/astrolink`. See `JULES.md` for additional architectural and security constraints.

## Local Verification Commands

Run these checks from the repository root before opening or updating a pull request:

```bash
# 1. Python bug checks (Ruff F rules configured in pyproject.toml)
ruff check .

# 2. Optional: Format only Python files you touched (prepares for Phase 2)
ruff format <path/to/edited_file.py>

# 3. Full Python bytecode compilation check (all backend modules, launchers, and CI scripts)
python -m compileall -q backend/ astrolink_camera_agent.py desktop_launcher.py .github/scripts/triage_feedback.py

# 4. Backend Pytest suite
python -m pytest backend/ -v

# 5. Frontend lint (oxlint) & production build
npm --prefix frontend run lint
npm --prefix frontend run build
```

## Pre-commit Hooks

Install and run the repository pre-commit hooks locally:

```bash
pre-commit install
pre-commit run --all-files

# Optional: run Ruff formatter on specific touched files ahead of Phase 2
pre-commit run ruff-format --hook-stage manual --files <path/to/edited_file.py>
```

## Phased Ruff Rollout Plan

- **Phase 1 (Active)**:
  - `pyproject.toml` enforces `select = ["F"]` (Pyflakes bug checks) targeting Python 3.13.
  - `.github/workflows/ci-cd.yml` runs strict `ruff check .` on pull requests and pushes to `main`/`master` before `pytest`.
  - `.github/workflows/jules-feedback-triage.yml` compiles all modules under `backend/`, root launchers, and `.github/scripts/triage_feedback.py` via `python -m compileall -q`.
  - Untouched files are intentionally not reformatted in Phase 1 to avoid merge conflicts with active branches.
- **Phase 2 (Tracked Follow-up PR)**:
  1. Run `ruff format .` across the repository in a dedicated formatting-only commit/PR.
  2. Uncomment the Phase 2 settings in `pyproject.toml` (`line-length`, `[tool.ruff.format]`, and `select = ["E", "F"]`) and resolve any remaining `E`-rule violations.
  3. Add strict `ruff format --check .` alongside `ruff check .` in `.github/workflows/ci-cd.yml`.
  4. Promote `ruff-format` in `.pre-commit-config.yaml` from `stages: [manual]` to the default commit stage.
