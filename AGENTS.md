# Agent Development & Verification Guide

This file documents the local commands for building, linting, testing, auditing, and packaging AstroLink in parity with GitHub Actions CI workflows (`.github/workflows/`) and `JULES.md`.

For architectural constraints (no laptop webcam probing, `< 200 MB` RAM ceiling, offline Ed25519 licensing, OLED `#000000` / Crimson Mode UI, and security hardening rules), see [`JULES.md`](./JULES.md).

---

## Environment Requirements

- **Python**: 3.13
- **Node.js**: 22

---

## 1. Frontend Install, Lint, Build, and Security Audit

Matches `test` in `.github/workflows/ci-cd.yml` and `frontend-security-audit` in `.github/workflows/jules-security-audit.yml`:

```bash
cd frontend
npm ci
npm run lint
npm run build
```

Frontend dependency security audits:

```bash
cd frontend
# CI security workflow check
npm audit --audit-level=critical

# Production dependency audit (from JULES.md)
npm audit --omit=dev
```

---

## 2. Backend Install, Compile Check, and Tests

Matches `test` in `.github/workflows/ci-cd.yml`, `rigorous-stress-tests` in `.github/workflows/jules-rigorous-ci.yml`, and `jules-analysis` in `.github/workflows/jules-feedback-triage.yml`:

```bash
python -m pip install --upgrade pip
pip install -r requirements.txt
```

Full pytest suite:

```bash
python -m pytest backend/ -v
```

Core and 100-frame rigorous stress test suites:

```bash
python -m pytest backend/test_licensing.py backend/test_pipeline.py backend/test_server.py -v --tb=short
python -m pytest backend/test_rigorous_pipeline.py -v --tb=short -s
```

Python bytecode compilation check:

```bash
python -m py_compile \
  backend/app/main.py \
  backend/app/feedback.py \
  backend/app/licensing.py \
  backend/app/pipeline/gates.py \
  backend/app/pipeline/satellites.py \
  backend/app/pipeline/alignment.py \
  backend/app/pipeline/stacker.py \
  backend/app/pipeline/gradient.py \
  backend/app/pipeline/stretch.py \
  backend/app/pipeline/ingest.py
```

---

## 3. Python Security Scans

Matches `python-security-scan` in `.github/workflows/jules-security-audit.yml` and `JULES.md`:

```bash
pip install -r requirements.txt bandit pip-audit

# Bandit AST scanner (CI high/medium threshold and full scan)
bandit -r backend/app -ll -ii -f screen
python -m bandit -r backend/app/

# Dependency CVE vulnerability audit
pip-audit --desc on
```

---

## 4. Desktop Executable Packaging (PyInstaller)

Matches `build-executables` in `.github/workflows/ci-cd.yml`. Ensure `frontend/dist/index.html` exists (produced by `cd frontend && npm run build`) before invoking PyInstaller so `astrolink.spec` bundles the React frontend:

```bash
test -f frontend/dist/index.html
pip install -r requirements.txt pyinstaller
pyinstaller --clean astrolink.spec
```

The compiled executable is written to `dist/AstroLink` (Linux) or `dist/AstroLink.exe` (Windows).
