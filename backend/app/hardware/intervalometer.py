"""Hardware intervalometer module for USB camera control and exposure sequencing.

Controls DSLR and mirrorless cameras via libgphoto2 (or deep-sky simulation fallback).
Executes precision exposure sequences with sensor cooldown delays, bulb mode handling,
in-memory buffer extraction, and automated delivery to the universal frame loader.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Callable, Optional

import cv2
import numpy as np

logger = logging.getLogger("astrolink.intervalometer")


class CameraIntervalometer:
    """Automated camera intervalometer and exposure sequence engine.

    Connects to DSLR/mirrorless cameras via USB PTP, orchestrates automated
    shooting schedules with mandatory sensor cooldown intervals, and routes
    captured image buffers directly into the stacking pipeline.
    """

    def __init__(
        self,
        on_frame_captured: Optional[Callable[[bytes, str, float], None]] = None,
        simulate: bool = False,
        on_sequence_finished: Optional[Callable[[], None]] = None,
    ):
        """Initializes the intervalometer.

        Args:
            on_frame_captured: Callback accepting (data_bytes, filename, exposure_seconds).
            simulate: Test-only flag for offline CI intervalometer timing verification.
            on_sequence_finished: Optional callback invoked when the sequence worker exits.
        """
        self.on_frame_captured = on_frame_captured
        self.on_sequence_finished = on_sequence_finished
        self.simulate = simulate

        self.camera: Any = None
        self._gp: Any = None
        self.camera_mode: str = "auto"  # "gphoto2", "folder_watch", "test_stub"
        self._is_connected: bool = False
        self._is_running: bool = False
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None

        self.current_frame: int = 0
        self.total_frames: int = 0
        self.last_error: Optional[str] = None

        try:
            import gphoto2 as gp

            self._gp = gp
        except ImportError:
            self._gp = None

    @property
    def is_connected(self) -> bool:
        """Returns True if the camera session is open."""
        return self._is_connected

    @property
    def is_running(self) -> bool:
        """Returns True if an exposure sequence is actively shooting."""
        return self._is_running

    def connect(self) -> bool:
        """Initializes hardware camera connection (DSLR PTP or real-capture standby)."""
        if self._is_connected:
            return True

        if self.simulate:
            self.camera_mode = "test_stub"
            self._is_connected = True
            self.last_error = None
            logger.info("Intervalometer connected in explicit unit-test mode.")
            return True

        if self._gp is not None:
            try:
                self.camera = self._gp.Camera()
                self.camera.init()
                self.camera_mode = "gphoto2"
                self._is_connected = True
                self.last_error = None
                logger.info("USB DSLR / mirrorless camera connected successfully via gphoto2.")
                return True
            except Exception as e:
                logger.debug("No gphoto2 DSLR camera detected: %s", e)
                self.camera = None

        self.camera_mode = "folder_watch"
        self._is_connected = True
        self.last_error = None
        logger.info("Camera station armed in real-capture standby (Phone Camera / Hot-Folder / USB).")
        return True

    def disconnect(self) -> None:
        """Closes the camera session."""
        self.stop_sequence()

        if self.camera and self._gp is not None:
            try:
                self.camera.exit()
            except Exception as e:
                logger.debug("Error while closing camera session: %s", e)
            self.camera = None

        self._is_connected = False
        logger.info("Camera disconnected.")

    def _set_camera_config(self, key: str, value: Any) -> bool:
        """Helper to modify a camera configuration parameter."""
        if self.simulate or not self.camera:
            return True

        try:
            config = self.camera.get_config()
            widget = config.get_child_by_name(key)
            widget.set_value(str(value))
            self.camera.set_config(config)
            return True
        except Exception as e:
            logger.warning("Could not set camera config %s=%s: %s", key, value, e)
            return False

    def _capture_physical_shot(
        self,
        exposure_seconds: float,
        bulb_mode: bool,
        iso: Optional[Any],
    ) -> Optional[bytes]:
        """Executes a single hardware exposure when gphoto2 camera is ready."""
        if self.camera_mode != "gphoto2" or self.camera is None or self._gp is None:
            return None

        if iso is not None:
            self._set_camera_config("iso", iso)

        if bulb_mode or exposure_seconds > 30.0:
            logger.info("Starting bulb exposure: %.1f seconds", exposure_seconds)
            try:
                self._set_camera_config("eosbulb", 1)
            except Exception as e:
                logger.debug("Bulb start config skipped/unsupported on this model: %s", e)

            time.sleep(exposure_seconds)

            try:
                self._set_camera_config("eosbulb", 0)
            except Exception as e:
                logger.debug("Bulb stop config skipped/unsupported on this model: %s", e)

            camera_file = self.camera.file_get(
                self._gp.GP_PORT_USB, "bulb_capture.jpg", self._gp.GP_FILE_TYPE_NORMAL
            )
            return camera_file.get_data_and_size()

        self._set_camera_config("shutterspeed", f"{exposure_seconds}")
        file_path = self.camera.capture(self._gp.GP_CAPTURE_IMAGE)
        camera_file = self.camera.file_get(
            file_path.folder, file_path.name, self._gp.GP_FILE_TYPE_NORMAL
        )
        return camera_file.get_data_and_size()

    @staticmethod
    def _capture_test_stub() -> bytes:
        """Returns a minimal 64x64 PNG strictly for simulate=True unit tests."""
        blank = np.zeros((64, 64, 3), dtype=np.uint8)
        ok, buf = cv2.imencode(".png", blank)
        return buf.tobytes() if ok else b""

    def _sequence_worker(
        self,
        exposure_seconds: float,
        frame_count: int,
        delay_seconds: float,
        iso: Optional[Any],
        bulb_mode: bool,
    ) -> None:
        """Worker thread executing the intervalometer loop without ever fabricating data."""
        self._is_running = True
        self.total_frames = frame_count
        self.current_frame = 0

        effective_delay = max(2.0, float(delay_seconds))
        use_gphoto = self.camera_mode == "gphoto2" and self.camera is not None and not self.simulate

        if not self.simulate and not use_gphoto:
            logger.info(
                "Intervalometer armed in real-capture standby "
                "(waiting for Phone Camera, USB DSLR, or Hot Folder frames)."
            )
            while not self._stop_event.is_set():
                time.sleep(0.2)
            self._is_running = False
            if self.on_sequence_finished:
                try:
                    self.on_sequence_finished()
                except Exception as err:
                    logger.debug("Sequence finished callback failed: %s", err)
            return

        logger.info(
            "Starting sequence: %d frames, %.1fs exp, %.2fs cooldown (bulb=%s, iso=%s, test_stub=%s)",
            frame_count,
            exposure_seconds,
            effective_delay,
            bulb_mode,
            iso,
            self.simulate,
        )

        for i in range(frame_count):
            if self._stop_event.is_set():
                logger.info("Exposure sequence aborted by user at frame %d/%d.", i, frame_count)
                break

            self.current_frame = i + 1
            filename = f"test_stub_{self.current_frame:04d}.png" if self.simulate else f"capture_{self.current_frame:04d}.jpg"
            logger.info("Executing exposure %d/%d (%.1fs)...", self.current_frame, frame_count, exposure_seconds)

            try:
                if self.simulate:
                    time.sleep(min(0.15, max(0.0, exposure_seconds)))
                    data = self._capture_test_stub()
                else:
                    data = self._capture_physical_shot(exposure_seconds, bulb_mode, iso)

                if data and self.on_frame_captured:
                    self.on_frame_captured(data, filename, exposure_seconds)

            except Exception as e:
                logger.error("Error capturing frame %d: %s", self.current_frame, e)
                self.last_error = str(e)

            if i < frame_count - 1 and not self._stop_event.is_set():
                elapsed = 0.0
                while elapsed < effective_delay and not self._stop_event.is_set():
                    step = min(0.15, effective_delay - elapsed)
                    time.sleep(step)
                    elapsed += step

        self._is_running = False
        logger.info("Exposure sequence completed.")
        if self.on_sequence_finished:
            try:
                self.on_sequence_finished()
            except Exception as err:
                logger.debug("Sequence finished callback failed: %s", err)

    def start_sequence(
        self,
        exposure_seconds: float,
        frame_count: int,
        delay_seconds: float = 2.0,
        iso: Optional[Any] = None,
        bulb_mode: bool = False,
    ) -> bool:
        """Spawns background exposure sequence thread."""
        if self._is_running:
            logger.warning("Cannot start sequence: already running.")
            return False

        if not self._is_connected:
            if not self.connect():
                return False

        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._sequence_worker,
            args=(exposure_seconds, frame_count, delay_seconds, iso, bulb_mode),
            name="IntervalometerWorker",
            daemon=True,
        )
        self._thread.start()
        return True

    def stop_sequence(self) -> None:
        """Immediately signals the active sequence to abort."""
        if self._is_running:
            logger.info("Signaling intervalometer to stop sequence...")
            self._stop_event.set()
            if self._thread and self._thread.is_alive():
                self._thread.join(timeout=3.0)
                self._thread = None
            self._is_running = False
