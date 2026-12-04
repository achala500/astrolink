# -*- mode: python ; coding: utf-8 -*-
"""PyInstaller specification file for AstroLink standalone desktop builds."""

import os
from PyInstaller.utils.hooks import (
    collect_data_files,
    collect_dynamic_libs,
    collect_submodules,
)

SPECPATH = os.path.abspath(SPECPATH)

binaries = []
binaries += collect_dynamic_libs("cv2")
binaries += collect_dynamic_libs("rawpy")
binaries += collect_dynamic_libs("onnxruntime")

datas = []
datas += collect_data_files("astropy")
datas += collect_data_files("scipy")
datas += collect_data_files("cryptography")
datas += collect_data_files("rawpy")
datas += collect_data_files("cv2")
datas += collect_data_files("onnxruntime")

frontend_dist_source = os.path.join(SPECPATH, "frontend", "dist")
if os.path.isdir(frontend_dist_source):
    datas.append((frontend_dist_source, os.path.join("frontend", "dist")))
    datas.append((frontend_dist_source, "dist"))
    print(f"[PyInstaller Spec] Bundled production React frontend from {frontend_dist_source}")
else:
    print(f"[PyInstaller Spec] WARNING: frontend/dist not found at {frontend_dist_source}!")

hiddenimports = [
    "uvicorn",
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.wsproto_impl",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "fastapi",
    "fastapi.staticfiles",
    "fastapi.middleware.cors",
    "starlette",
    "starlette.routing",
    "starlette.staticfiles",
    "starlette.responses",
    "starlette.websockets",
    "cv2",
    "numpy",
    "scipy",
    "scipy.signal",
    "scipy.ndimage",
    "scipy.optimize",
    "scipy.linalg",
    "scipy.interpolate",
    "scipy.spatial",
    "onnx",
    "onnxruntime",
    "rawpy",
    "astropy",
    "astropy.io.fits",
    "tifffile",
    "zeroconf",
    "ifaddr",
    "cryptography",
    "cryptography.hazmat.primitives.asymmetric.ed25519",
    "cryptography.hazmat.primitives.serialization",
    "backend",
    "backend.app",
    "backend.app.main",
    "backend.app.licensing",
    "backend.app.hardware.detector",
    "backend.app.hardware.intervalometer",
    "backend.app.hardware.network_devices",
    "backend.app.hardware.tether",
    "backend.app.pipeline.alignment",
    "backend.app.pipeline.calibration",
    "backend.app.pipeline.editor",
    "backend.app.pipeline.gates",
    "backend.app.pipeline.gradient",
    "backend.app.pipeline.ingest",
    "backend.app.pipeline.neural",
    "backend.app.pipeline.satellites",
    "backend.app.pipeline.stacker",
    "backend.app.pipeline.stretch",
]

hiddenimports += collect_submodules("uvicorn")
hiddenimports += collect_submodules("fastapi")
hiddenimports += collect_submodules("backend")
hiddenimports += collect_submodules("cryptography")

a = Analysis(
    ["desktop_launcher.py"],
    pathex=[SPECPATH],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[os.path.join(SPECPATH, "pyinstaller_hooks")],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "tkinter",
        "matplotlib",
        "PyQt5",
        "PyQt6",
        "PySide2",
        "PySide6",
        "pytest",
        "_pytest",
        "astropy.tests",
        "astropy.visualization.wcsaxes",
    ],
    noarchive=False,
    optimize=0,
)

pyz = PYZ(a.pure, a.zipped_data, cipher=None)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.zipfiles,
    a.datas,
    [],
    name="AstroLink",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon=None,
)
