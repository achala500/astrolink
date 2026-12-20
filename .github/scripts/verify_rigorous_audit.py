"""Executable CI & local audit for AstroLink rigorous stability checks.

Validates JUnit XML reports produced by pytest, profiles a 100-frame
WelfordStacker integration loop with tracemalloc, enforces the RAM ceiling,
and writes verified metrics to GITHUB_STEP_SUMMARY when running in GitHub Actions.
"""

from __future__ import annotations

import argparse
import os
import sys
import tracemalloc
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from pathlib import Path
from typing import List

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from backend.app.pipeline.stacker import WelfordStacker  # noqa: E402


@dataclass
class JUnitReportSummary:
    path: str
    tests: int
    failures: int
    errors: int
    skipped: int

    @property
    def passed(self) -> int:
        return max(0, self.tests - self.failures - self.errors - self.skipped)


def parse_junit_xml(report_path: Path) -> JUnitReportSummary:
    """Parses a JUnit XML report and returns aggregated test counts."""
    if not report_path.is_file():
        raise FileNotFoundError(f"JUnit XML report not found: {report_path}")

    tree = ET.parse(report_path)
    root = tree.getroot()

    if root.tag == "testsuite":
        suites = [root]
    elif root.tag == "testsuites":
        suites = root.findall("testsuite")
    else:
        raise ValueError(
            f"Unexpected root XML tag <{root.tag}> in JUnit report: {report_path}"
        )

    if not suites:
        raise ValueError(f"No <testsuite> elements found in JUnit report: {report_path}")

    tests = 0
    failures = 0
    errors = 0
    skipped = 0

    for suite in suites:
        suite_tests = int(suite.attrib.get("tests", 0))
        suite_failures = max(
            int(suite.attrib.get("failures", 0)),
            len(suite.findall(".//failure")),
        )
        suite_errors = max(
            int(suite.attrib.get("errors", 0)),
            len(suite.findall(".//error")),
        )
        suite_skipped = max(
            int(suite.attrib.get("skipped", 0)),
            len(suite.findall(".//skipped")),
        )
        tests += suite_tests
        failures += suite_failures
        errors += suite_errors
        skipped += suite_skipped

    return JUnitReportSummary(
        path=str(report_path),
        tests=tests,
        failures=failures,
        errors=errors,
        skipped=skipped,
    )


def measure_welford_100_frame_memory(
    frames: int = 100,
    height: int = 350,
    width: int = 350,
) -> tuple[float, float, float, int]:
    """Runs a 100-frame WelfordStacker loop under tracemalloc and measures memory."""
    rng = np.random.default_rng(500)

    tracemalloc.start()
    try:
        stacker = WelfordStacker(sigma_clip=2.5, min_samples_for_clip=3)
        for _ in range(frames):
            frame = np.clip(
                rng.normal(0.05, 0.03, (height, width)).astype(np.float32),
                0.0,
                1.0,
            )
            stacker.add_frame(frame)

        master = stacker.get_result()
        if master.shape != (height, width) or not np.isfinite(master).all():
            raise RuntimeError("WelfordStacker produced invalid or non-finite output.")

        current_bytes, peak_bytes = tracemalloc.get_traced_memory()
        stacker_ram_mb = stacker.get_memory_usage_mb()
        processed = stacker.total_frames_processed
    finally:
        tracemalloc.stop()

    current_mb = current_bytes / (1024 * 1024)
    peak_mb = peak_bytes / (1024 * 1024)
    return current_mb, peak_mb, stacker_ram_mb, processed


def format_markdown_summary(
    reports: List[JUnitReportSummary],
    current_mb: float,
    peak_mb: float,
    stacker_ram_mb: float,
    processed_frames: int,
    max_memory_mb: float,
    violations: List[str],
) -> str:
    """Builds a GitHub Actions step summary table with verified metrics."""
    total_tests = sum(r.tests for r in reports)
    total_passed = sum(r.passed for r in reports)
    total_failures = sum(r.failures for r in reports)
    total_errors = sum(r.errors for r in reports)
    total_skipped = sum(r.skipped for r in reports)
    status = "PASSED" if not violations else "FAILED"

    lines = [
        f"## Rigorous CI Audit Summary ({status})",
        "",
        "### JUnit Test Verification",
        "",
        "| Report | Tests | Passed | Failures | Errors | Skipped |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for r in reports:
        lines.append(
            f"| `{r.path}` | {r.tests} | {r.passed} | {r.failures} | {r.errors} | {r.skipped} |"
        )
    lines.append(
        f"| **Total** | **{total_tests}** | **{total_passed}** | **{total_failures}** | **{total_errors}** | **{total_skipped}** |"
    )
    lines.extend(
        [
            "",
            "### 100-Frame `WelfordStacker` Memory Audit (`tracemalloc`)",
            "",
            "| Metric | Measured | Threshold |",
            "| --- | ---: | ---: |",
            f"| Frames Stacked | {processed_frames} | 100 |",
            f"| `tracemalloc` Peak Allocation | {peak_mb:.3f} MB | < {max_memory_mb:.1f} MB |",
            f"| `tracemalloc` Current Allocation | {current_mb:.3f} MB | < {max_memory_mb:.1f} MB |",
            f"| `WelfordStacker` Buffer RAM | {stacker_ram_mb:.3f} MB | < {max_memory_mb:.1f} MB |",
            "",
        ]
    )

    if violations:
        lines.append("### Audit Violations")
        lines.append("")
        for v in violations:
            lines.append(f"- {v}")
        lines.append("")

    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Validate pytest JUnit XML reports and profile 100-frame WelfordStacker RAM."
    )
    parser.add_argument(
        "--junit",
        action="append",
        dest="junit_paths",
        help="Path to a JUnit XML report to validate (may be specified multiple times).",
    )
    parser.add_argument(
        "--max-memory-mb",
        type=float,
        default=float(os.environ.get("ASTROLINK_MAX_MEMORY_MB", "200.0")),
        help="Maximum allowed peak memory in MB (default: 200.0).",
    )
    parser.add_argument(
        "--frames",
        type=int,
        default=100,
        help="Number of frames to stack in the memory audit loop (default: 100).",
    )
    return parser


def main(argv: List[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    junit_paths = args.junit_paths or [
        "test-results-core.xml",
        "test-results-stress.xml",
    ]

    reports: List[JUnitReportSummary] = []
    violations: List[str] = []

    for raw_path in junit_paths:
        try:
            summary = parse_junit_xml(Path(raw_path))
            reports.append(summary)
            if summary.tests <= 0:
                violations.append(f"JUnit report `{raw_path}` recorded 0 tests.")
            if summary.failures > 0 or summary.errors > 0:
                violations.append(
                    f"JUnit report `{raw_path}` reported {summary.failures} failure(s) and {summary.errors} error(s)."
                )
        except Exception as exc:  # noqa: BLE001
            violations.append(f"Failed to validate JUnit report `{raw_path}`: {exc}")

    current_mb, peak_mb, stacker_ram_mb, processed_frames = (
        measure_welford_100_frame_memory(frames=args.frames)
    )

    if processed_frames != args.frames:
        violations.append(
            f"Expected {args.frames} stacked frames, got {processed_frames}."
        )
    if peak_mb >= args.max_memory_mb:
        violations.append(
            f"tracemalloc peak memory {peak_mb:.3f} MB exceeded ceiling {args.max_memory_mb:.1f} MB."
        )
    if stacker_ram_mb >= args.max_memory_mb:
        violations.append(
            f"WelfordStacker buffer RAM {stacker_ram_mb:.3f} MB exceeded ceiling {args.max_memory_mb:.1f} MB."
        )

    markdown = format_markdown_summary(
        reports=reports,
        current_mb=current_mb,
        peak_mb=peak_mb,
        stacker_ram_mb=stacker_ram_mb,
        processed_frames=processed_frames,
        max_memory_mb=args.max_memory_mb,
        violations=violations,
    )
    print(markdown)

    summary_file = os.environ.get("GITHUB_STEP_SUMMARY", "").strip()
    if summary_file:
        with open(summary_file, "a", encoding="utf-8") as fh:
            fh.write(markdown + "\n")

    if violations:
        for violation in violations:
            print(f"[AUDIT FAILED] {violation}", file=sys.stderr)
        return 1

    total_tests = sum(r.tests for r in reports)
    total_passed = sum(r.passed for r in reports)
    print(
        f"[AUDIT PASSED] {total_passed}/{total_tests} tests passed | "
        f"tracemalloc peak: {peak_mb:.3f} MB | "
        f"WelfordStacker RAM: {stacker_ram_mb:.3f} MB (< {args.max_memory_mb:.1f} MB)"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
