#!/usr/bin/env python3
"""Update the existing Grafana dashboard's monthly and trend panels."""

import json
import os
import subprocess
import sys
import tempfile
from decimal import Decimal, InvalidOperation
from pathlib import Path


PRICES = {
    "__PRICE_INPUT__": "TOKEN_PRICE_INPUT_USD_PER_MTOK",
    "__PRICE_OUTPUT__": "TOKEN_PRICE_OUTPUT_USD_PER_MTOK",
    "__PRICE_CACHE_READ__": "TOKEN_PRICE_CACHE_READ_USD_PER_MTOK",
    "__PRICE_CACHE_CREATION__": "TOKEN_PRICE_CACHE_CREATION_USD_PER_MTOK",
}
UPDATED_PANEL_IDS = {2, 3, 4, 5, 6}


def parse_price(raw, variable):
    try:
        amount = Decimal(raw)
    except InvalidOperation as error:
        raise ValueError(f"{variable} must be a nonnegative finite USD/MTok price") from error
    if not amount.is_finite() or amount < 0:
        raise ValueError(f"{variable} must be a nonnegative finite USD/MTok price")
    return format(amount, "f")


def required(name):
    value = os.environ.get(name)
    if not value:
        raise ValueError(f"{name} must be set")
    return value


def render(template, job, datasource_uid, prices):
    replacements = {
        "__PROMETHEUS_JOB__": json.dumps(job)[1:-1],
        "__PROMETHEUS_DATASOURCE_UID__": datasource_uid,
        **prices,
    }

    def replace(value):
        if isinstance(value, dict):
            return {key: replace(item) for key, item in value.items()}
        if isinstance(value, list):
            return [replace(item) for item in value]
        if isinstance(value, str):
            for key, replacement in replacements.items():
                value = value.replace(key, replacement)
        return value

    return replace(template)


def main():
    group = required("GRAFANA_RESOURCE_GROUP")
    name = required("GRAFANA_NAME")
    uid = required("GRAFANA_DASHBOARD_UID")
    job = required("PROMETHEUS_JOB")
    datasource_uid = required("PROMETHEUS_DATASOURCE_UID")
    prices = {}
    for placeholder, variable in PRICES.items():
        prices[placeholder] = parse_price(required(variable), variable)

    template = json.loads(Path(__file__).with_name("dashboard.template.json").read_text())
    panels = render(template["dashboard"]["panels"], job, datasource_uid, prices)
    current = json.loads(subprocess.check_output([
        "az", "grafana", "dashboard", "show", "-g", group, "-n", name,
        "--dashboard", uid, "-o", "json",
    ], text=True))
    dashboard = current["dashboard"]
    if dashboard["uid"] != uid:
        raise ValueError("Grafana returned a different dashboard UID")
    existing = {panel["id"] for panel in dashboard["panels"]}
    if not UPDATED_PANEL_IDS <= existing:
        raise ValueError("Existing dashboard is missing monthly or trend panels")
    updates = {panel["id"]: panel for panel in panels if panel["id"] in UPDATED_PANEL_IDS}
    dashboard["panels"] = [
        updates.get(panel["id"], panel) for panel in dashboard["panels"]
    ]
    dashboard["version"] += 1
    with tempfile.TemporaryDirectory() as directory:
        definition = Path(directory) / "dashboard.json"
        definition.write_text(json.dumps({"dashboard": dashboard, "overwrite": True}))
        subprocess.run([
            "az", "grafana", "dashboard", "update", "-g", group, "-n", name,
            "--definition", f"@{definition}", "--overwrite", "true", "-o", "none",
        ], check=True)
    print(f"Updated {uid} to version {dashboard['version']}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError) as error:
        sys.exit(str(error))
