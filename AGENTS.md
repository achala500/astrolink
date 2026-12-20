# AstroLink Agent & Contributor Guide

This file documents the exact local verification commands enforced by CI (`.github/workflows/ci-cd.yml` and `.github/workflows/jules-feedback-triage.yml`) and pre-commit hooks (`.pre-commit-config.yaml`).

## Python Checks (Backend, Launchers, and Scripts)

Run these commands from the repository root:

```bash
# 1. Lint Python code with Ruff (rules configured in pyproject.toml)
ruff check .

# 2. Check Python formatting with Ruff (run `ruff format .` to auto-format)
ruff format --check .

# 3. Verify syntax compilation across backend, hooks, root scripts, and automation scripts
python -m compileall -q backend/
python -m compileall -q .github/scripts/ pyinstaller_hooks/
python -m py_compile astrolink_camera_agent.py desktop_launcher.py

# 4. Run the full Python test suite
python -m pytest backend/ -v
```

## Frontend Checks

Run these commands from the `frontend/` directory:

```bash
cd frontend
npm ci
npm run lint
npm run build
```

## Pre-Commit Hooks

Install and run all configured hooks locally (pinned `ruff-check`, `ruff-format`, and frontend `oxlint`):

```bash
pre-commit install
pre-commit run --all-files
```

## Notes

- Keep `ruff` pinned to the same version in `.github/workflows/ci-cd.yml` and `.pre-commit-config.yaml` (`0.17.6`) so local hooks and CI produce identical results.
- See `JULES.md` for additional architectural constraints (no laptop webcam probing, <200 MB RAM ceiling, offline Ed25519 licensing, and OLED `#000000` UI guidelines).
