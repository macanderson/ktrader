"""What cfn-lint does not know about our CloudFormation templates.

Runs with the Python of cfn-lint, which has a reader for YAML:
    <cfn-lint's python> .github/checks/stacks.py
"""

import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
READS = {"ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath", "ssm:GetParameterHistory"}


class Template(yaml.SafeLoader):
    """Reads `!Sub "x"` as {"Sub": "x"}, and every other short form the same way."""


def short_form(loader, name, node):
    if isinstance(node, yaml.ScalarNode):
        return {name: loader.construct_scalar(node)}
    if isinstance(node, yaml.SequenceNode):
        return {name: loader.construct_sequence(node, deep=True)}
    return {name: loader.construct_mapping(node, deep=True)}


Template.add_multi_constructor("!", short_form)


def stack(app):
    text = (ROOT / f"apps/{app}/deploy/aws/stack.yaml").read_text()
    return yaml.load(text, Template)  # noqa: S506 - Template is a SafeLoader


def as_list(value):
    return value if isinstance(value, list) else [value]


def statements(template):
    policies = template["Resources"]["Role"]["Properties"]["Policies"]
    return [one for policy in policies for one in policy["PolicyDocument"]["Statement"]]


def own_parameters(app):
    return {"Sub": f"arn:${{AWS::Partition}}:ssm:${{AWS::Region}}:${{AWS::AccountId}}:parameter/ktrader/{app}/*"}


class OwnParametersOnly(unittest.TestCase):
    def test_each_server_reads_its_own_parameters_and_no_other(self):
        for app in ("bot", "recorder"):
            with self.subTest(app):
                rules = [
                    one
                    for one in statements(stack(app))
                    if any(action.startswith("ssm:") for action in as_list(one["Action"]))
                ]
                allowed = [one for one in rules if one["Effect"] == "Allow"]
                denied = [one for one in rules if one["Effect"] == "Deny"]
                self.assertEqual([one["Resource"] for one in allowed], [own_parameters(app)])
                # This holds against whatever another policy of the role allows.
                self.assertEqual([one["NotResource"] for one in denied], [own_parameters(app)])
                self.assertEqual(set(as_list(denied[0]["Action"])), READS)

    def test_the_scripts_ask_for_the_same_path(self):
        for app in ("bot", "recorder"):
            script = (ROOT / f"apps/{app}/deploy/aws/ktrader-{app}.sh").read_text()
            self.assertRegex(script, rf"(?m)^PARAMETERS=/ktrader/{app}$")


class HeartbeatAlarm(unittest.TestCase):
    def setUp(self):
        self.template = stack("bot")
        self.alarm = self.template["Resources"]["NoHeartbeat"]["Properties"]

    def test_silence_is_the_alarm(self):
        self.assertEqual(self.alarm["TreatMissingData"], "breaching")
        self.assertEqual(self.alarm["ComparisonOperator"], "LessThanThreshold")
        self.assertEqual(self.alarm["Threshold"], 1)

    def test_the_message_goes_to_the_address_from_the_parameter(self):
        self.assertNotIn("Default", self.template["Parameters"]["AlarmEmail"])
        topic = self.alarm["AlarmActions"][0]["Ref"]
        subscriptions = self.template["Resources"][topic]["Properties"]["Subscription"]
        self.assertEqual(subscriptions, [{"Protocol": "email", "Endpoint": {"Ref": "AlarmEmail"}}])

    def test_the_server_sends_the_metric_that_the_alarm_watches(self):
        script = (ROOT / "apps/bot/deploy/aws/ktrader-bot.sh").read_text()
        sent = re.search(r"--namespace (\S+) --metric-name (\S+)", script)
        self.assertEqual(sent.groups(), (self.alarm["Namespace"], self.alarm["MetricName"]))
        (allowed,) = [one for one in statements(self.template) if one["Action"] == "cloudwatch:PutMetricData"]
        self.assertEqual(
            allowed["Condition"],
            {"StringEquals": {"cloudwatch:namespace": self.alarm["Namespace"]}},
        )


if __name__ == "__main__":
    unittest.main()
