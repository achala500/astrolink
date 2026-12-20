# AstroLink Agent Instructions

This file defines the repository-wide engineering, safety, and security verification standards for coding agents working on `achala500/astrolink`.

## Architectural & Safety Constraints

1. **No PC/Laptop Webcam Probing**: Never probe `cv2.VideoCapture(0)`. Camera ingestion must use dedicated USB DSLR/Mirrorless PTP (`backend/app/hardware/tether.py`), directory hot-folder watching, or direct FITS/RAW file uploads.
2. **Strict RAM Ceiling (< 200 MB)**: Preserve Welford's streaming accumulation in `backend/app/pipeline/stacker.py` and keep 100-frame deep-sky stacking under 200 MB RAM.
3. **Zero Cryptographic Weakening**: Licensing verification in `backend/app/licensing.py` uses 100% offline Ed25519 signatures. Never bypass signature checks or introduce network telemetry.
4. **OLED Night-Vision UI**: Preserve the `#000000` pure black OLED canvas and Crimson Mode (`#ef4444`) scotopic night-vision palette.
5. **Strict Security Hygiene**:
   - Subprocess calls (e.g., `gphoto2`) must use explicit argument lists with `shell=False` and targeted `# nosec` annotations with rationale.
   - Any targeted Bandit `# nosec` suppression must carry an explicit security rationale; never disable Bandit rules globally.

## Required Verification & Security Commands

Run the exact commands enforced by CI before pushing changes:

```bash
# 1. Python Test & Stress Suite
python -m pytest backend/ -v

# 2. Python Cybersecurity Scan (Bandit AST Scanner — All Severities)
python -m bandit -r backend/app astrolink_camera_agent.py desktop_launcher.py .github/scripts/triage_feedback.py -f screen

# 3. Python Dependency Vulnerability Audit
pip-audit --desc on

# 4. Frontend Strict Dependency Install, Lint, Build, and Production Security Audit
cd frontend
npm ci --ignore-scripts
npm run lint
npm run build
npm audit --omit=dev --audit-level=high
```
