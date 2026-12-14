import json
import os
import unittest
from pathlib import Path
from unittest.mock import patch

import deploy_dashboard


class DashboardDeploymentTests(unittest.TestCase):
    def test_prices_reject_invalid_values(self):
        for value in ("", "-1", "NaN", "Infinity", "1 or vector(1)"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                deploy_dashboard.parse_price(value, "PRICE")

    def test_render_escapes_job_and_keeps_adaptive_windows(self):
        template = json.loads(Path(__file__).with_name("dashboard.template.json").read_text())
        prices = {
            key: deploy_dashboard.parse_price(value, name)
            for (key, name), value in zip(
                deploy_dashboard.PRICES.items(), ("4", "20", "0.2", "5")
            )
        }
        panels = deploy_dashboard.render(
            template["dashboard"]["panels"], 'job"unexpected', "private-prom", prices
        )
        tokens, cost = (next(panel for panel in panels if panel["id"] == panel_id)
                        for panel_id in (5, 6))
        self.assertEqual(len([panel for panel in panels if panel["id"] in (5, 6)]), 2)
        self.assertNotIn("interval", tokens["targets"][0])
        self.assertTrue(all(
            next(panel for panel in panels if panel["id"] == panel_id)["maxDataPoints"] == 60
            for panel_id in (4, 5, 6)
        ))
        self.assertIn('job="job\\"unexpected"', tokens["targets"][0]["expr"])
        self.assertIn("[$__rate_interval]", tokens["targets"][0]["expr"])
        self.assertEqual(
            [target["legendFormat"] for target in cost["targets"]],
            ["input", "output", "cacheRead", "cacheCreation"],
        )
        self.assertEqual(
            ["* 4 / 1000000", "* 20 / 1000000",
             "* 0.2 / 1000000", "* 5 / 1000000"],
            [target["expr"].split(")")[-1].strip() for target in cost["targets"]],
        )
        self.assertTrue(all(
            target["datasource"]["uid"] == "private-prom" for target in cost["targets"]
        ))
        month_tokens, month_cost = (next(panel for panel in panels if panel["id"] == panel_id)
                                    for panel_id in (2, 3))
        for panel in (month_tokens, month_cost):
            self.assertEqual(panel["timeFrom"], "now/M")
            self.assertTrue(panel["targets"][0]["instant"])
            self.assertIn("[$__range]", panel["targets"][0]["expr"])
        self.assertIn("sum(increase(", month_tokens["targets"][0]["expr"])
        self.assertEqual(month_tokens["fieldConfig"]["defaults"]["unit"], "locale")
        self.assertEqual(month_cost["fieldConfig"]["defaults"]["unit"], "currency:financial:$")
        for price in ("4", "20", "0.2", "5"):
            self.assertIn(f"* {price} / 1000000", month_cost["targets"][0]["expr"])
        self.assertIn("or vector(0)", month_cost["targets"][0]["expr"])
        self.assertIn(">= bool 0", month_cost["targets"][0]["expr"])
        session = next(panel for panel in panels if panel["id"] == 4)
        expr = session["targets"][0]["expr"]
        self.assertIn('session_id!=""}[$__rate_interval]', expr)
        self.assertIn('session_id!=""}[$__rate_interval] offset $__rate_interval', expr)
        self.assertIn(" unless ", expr)
        self.assertNotIn("increase(claude_code_session_count_total", expr)
        self.assertEqual(session["targets"][0]["legendFormat"], "sessions started")
        self.assertEqual(
            [panel["gridPos"] for panel in panels if panel["id"] in (4, 5, 6)],
            [{"h": 9, "w": 24, "x": 0, "y": y} for y in (5, 14, 23)],
        )

    def test_update_preserves_unrelated_panels(self):
        current = {
            "dashboard": {
                "uid": "existing", "version": 4,
                "panels": [
                    {"id": 1, "title": "keep"}, {"id": 2}, {"id": 3},
                    {"id": 4}, {"id": 5}, {"id": 6},
                ],
            }
        }
        env = {
            "GRAFANA_RESOURCE_GROUP": "rg", "GRAFANA_NAME": "instance",
            "GRAFANA_DASHBOARD_UID": "existing", "PROMETHEUS_JOB": "job",
            "PROMETHEUS_DATASOURCE_UID": "private-prom",
            "TOKEN_PRICE_INPUT_USD_PER_MTOK": "4",
            "TOKEN_PRICE_OUTPUT_USD_PER_MTOK": "20",
            "TOKEN_PRICE_CACHE_READ_USD_PER_MTOK": "0.2",
            "TOKEN_PRICE_CACHE_CREATION_USD_PER_MTOK": "5",
        }
        deployed = []

        def capture_update(command, check):
            self.assertTrue(check)
            deployed.append(json.loads(Path(command[command.index("--definition") + 1][1:]).read_text()))

        with patch.dict(os.environ, env), patch.object(
            deploy_dashboard.subprocess, "check_output",
            return_value=json.dumps(current),
        ), patch.object(
            deploy_dashboard.subprocess, "run", side_effect=capture_update
        ):
            deploy_dashboard.main()

        self.assertEqual(deployed[0]["dashboard"]["version"], 5)
        self.assertEqual(deployed[0]["dashboard"]["panels"][0], current["dashboard"]["panels"][0])
        self.assertEqual(deployed[0]["dashboard"]["panels"][3]["title"], "Sessions started (adaptive interval)")
        self.assertEqual(
            [panel["id"] for panel in deployed[0]["dashboard"]["panels"]],
            [1, 2, 3, 4, 5, 6],
        )
        self.assertEqual(deployed[0]["dashboard"]["panels"][1]["title"], "Tokens this month (tokens)")
        self.assertEqual(
            deployed[0]["dashboard"]["panels"][2]["title"],
            "Estimated cost this month (USD)",
        )


if __name__ == "__main__":
    unittest.main()
