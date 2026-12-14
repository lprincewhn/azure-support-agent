#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CATALOG_DIR="$ROOT_DIR/catalog"
SERVICE_FILE="$CATALOG_DIR/services.json"
CLASS_DIR="$CATALOG_DIR/problem-classifications"

command -v az >/dev/null
az account show --output none
az extension add --name support --only-show-errors >/dev/null

mkdir -p "$CLASS_DIR"

tmp_services="$(mktemp)"
az support services list --output json >"$tmp_services"
python3 - <<'PY' "$tmp_services" "$SERVICE_FILE"
import json, pathlib, sys

src = pathlib.Path(sys.argv[1])
dst = pathlib.Path(sys.argv[2])
services = json.loads(src.read_text())
services.sort(key=lambda item: item.get("displayName", "").lower())
dst.write_text(json.dumps(services, ensure_ascii=False, indent=2) + "\n")
PY
rm -f "$tmp_services"

python3 - <<'PY' "$SERVICE_FILE" "$CLASS_DIR"
import json, pathlib, subprocess, sys

services = json.loads(pathlib.Path(sys.argv[1]).read_text())
class_dir = pathlib.Path(sys.argv[2])
for service in services:
    sid = service["name"]
    output = subprocess.check_output(
        [
            "az",
            "support",
            "services",
            "problem-classifications",
            "list",
            "--service-name",
            sid,
            "--output",
            "json",
        ],
        text=True,
    )
    items = json.loads(output)
    items.sort(key=lambda item: item.get("displayName", "").lower())
    (class_dir / f"{sid}.json").write_text(
        json.dumps(items, ensure_ascii=False, indent=2) + "\n"
    )
PY
