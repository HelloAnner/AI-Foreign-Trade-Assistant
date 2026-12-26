#!/usr/bin/env python3
"""Sync D6.2 live production metrics into D6.3 storyboard, platform copy, trial page, and publish pack.

Usage:
  1. After D6.2 finishes live 100-site production run, update `docs/launch/d62-metrics.json`
     (setting `status` to `"d62_live_verified"` and filling exact `hunter_100_*`, `expo_*`,
     `radar_*`, `imap_*`, `demoSiteUrl` values).
  2. Run:
       python3 scripts/sync-d62-metrics.py --check
       python3 scripts/sync-d62-metrics.py --apply
  3. Re-run desensitization check and recompile PDF if needed before D6.4 / D7.2.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
METRICS_PATH = ROOT / "docs" / "launch" / "d62-metrics.json"
TARGETS = [
    ROOT / "docs" / "launch" / "d6.3-video-storyboard-and-copy.md",
    ROOT / "docs" / "launch" / "trial-landing-page.html",
    ROOT / "apps" / "web" / "public" / "trial.html",
]

FORBIDDEN_TERMS = [
    "帆软",
    "FineReport",
    "FineBI",
    "Moss",
    "Corevo",
    "Northline",
    "Wufan",
    "悟帆",
    "中化",
    "CNPC",
    "中石油",
]

SLOT_PATTERN = re.compile(r"<!--\s*D62:([a-zA-Z0-9_]+)\s*-->.*?<!--\s*/D62:\1\s*-->", re.DOTALL)


def load_flat_values(data: dict) -> dict[str, str]:
    flat: dict[str, str] = {}
    for section in ("brand", "metrics"):
        for k, v in data.get(section, {}).items():
            flat[k] = str(v)
    return flat


def check_desensitization(paths: list[Path]) -> list[str]:
    issues: list[str] = []
    for path in paths:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        for term in FORBIDDEN_TERMS:
            if re.search(re.escape(term), text, flags=re.IGNORECASE):
                issues.append(f"{path.relative_to(ROOT)} matched forbidden term: {term}")
    return issues


def sync_file(path: Path, values: dict[str, str], apply: bool) -> tuple[int, list[str]]:
    if not path.is_file():
        return 0, [f"missing target: {path}"]
    text = path.read_text(encoding="utf-8")
    missing_keys: list[str] = []
    replacements = 0

    def _replace(match: re.Match[str]) -> str:
        nonlocal replacements
        key = match.group(1)
        if key not in values:
            missing_keys.append(key)
            return match.group(0)
        replacements += 1
        return f"<!-- D62:{key} -->{values[key]}<!-- /D62:{key} -->"

    updated = SLOT_PATTERN.sub(_replace, text)
    if apply and updated != text:
        path.write_text(updated, encoding="utf-8")
    return replacements, missing_keys


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync D6.2 live metrics into D6.3 deliverables.")
    parser.add_argument("--apply", action="store_true", help="Write updated values into target files.")
    parser.add_argument("--check", action="store_true", help="Verify slots and desensitization only.")
    args = parser.parse_args()

    data = json.loads(METRICS_PATH.read_text(encoding="utf-8"))
    values = load_flat_values(data)

    total_slots = 0
    errors: list[str] = []
    for path in TARGETS:
        count, missing = sync_file(path, values, apply=args.apply)
        total_slots += count
        print(f"[{'APPLY' if args.apply else 'CHECK'}] {path.relative_to(ROOT)}: {count} synced slots")
        for m in missing:
            errors.append(f"{path.relative_to(ROOT)} unknown key: {m}")

    desens_issues = check_desensitization([METRICS_PATH, *TARGETS])
    errors.extend(desens_issues)

    if errors:
        print("\nERRORS:", file=sys.stderr)
        for err in errors:
            print(f"  - {err}", file=sys.stderr)
        return 1

    print(
        f"\nOK: status={data.get('status')} | total_slots={total_slots} | "
        f"desensitization=0 hits | CTA PDF exists={Path(values['outboundCtaPdfPath']).is_file()}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
