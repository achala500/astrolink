"""Custom PyInstaller hook for astropy scoping to FITS/io modules only.

Overrides _pyinstaller_hooks_contrib/stdhooks/hook-astropy.py so PyInstaller
does not import astropy.visualization.wcsaxes (which calls pytest.importorskip('matplotlib')).
"""

from PyInstaller.utils.hooks import collect_data_files, collect_submodules

datas = collect_data_files("astropy")
hiddenimports = collect_submodules("astropy.io") + collect_submodules("astropy.utils")
