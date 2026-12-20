# AstroLink Agent & Local CI Parity Guide

This document defines the exact local verification commands that match GitHub Actions CI for `achala500/astrolink`. Contributors and coding agents should run these commands before opening or updating a pull request.

## 1. Rigorous Stability & Memory Audit (Matches `.github/workflows/jules-rigorous-ci.yml`)

Install Python dependencies:

```bash
python -m pip install --upgrade pip
pip install -r requirements.txt pytest
```

Run the three stability verification steps in order:

```bash
# 1. Core backend test suite (full pytest discovery across backend/, excluding the stress module)
python -m pytest backend/ --ignore=backend/test_rigorous_pipeline.py -v --tb=short --junitxml=test-results-core.xml

# 2. 100-frame rigorous pipeline stress suite
python -m pytest backend/test_rigorous_pipeline.py -v --tb=short -s --junitxml=test-results-stress.xml

# 3. Automated JUnit & tracemalloc memory audit (< 200 MB peak RAM ceiling)
python .github/scripts/verify_rigorous_audit.py \
  --junit test-results-core.xml \
  --junit test-results-stress.xml \
  --max-memory-mb 200
```

- Adding any new `backend/test_*.py` module is automatically discovered by step 1 without editing `.github/workflows/jules-rigorous-ci.yml`.
- Step 3 exits non-zero if either JUnit XML report is missing, has 0 tests, contains any test failures/errors, or if the 100-frame `WelfordStacker` `tracemalloc` peak or buffer RAM reaches or exceeds `--max-memory-mb` (default `200.0` MB).
- In GitHub Actions, step 3 also appends the verified test counts and measured peak memory to `GITHUB_STEP_SUMMARY`.

## 2. Full CI Checks (Matches `.github/workflows/ci-cd.yml`)

```bash
# Full backend pytest discovery (all modules in one run)
python -m pytest backend/ -v

# Frontend lint and production build
cd frontend
npm ci
npm run lint
npm run build
```

## 3. Architectural Guardrails

- **RAM Ceiling (< 200 MB)**: Streaming stacking in `backend/app/pipeline/stacker.py` must remain O(1) in frame count using West-Welford online accumulation.
- **No Laptop Webcam Probing**: Never call `cv2.VideoCapture(0)`; camera ingestion must use libgphoto2 PTP, hot-folder watch, or astronomical file uploads.
- **No Suppressed Failures**: Do not add `|| true` or `continue-on-error: true` to test or audit steps in CI workflows.
- See `JULES.md` for additional security, design, and triage directives.
