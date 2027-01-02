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


# Whose keys each server may read. The paper bot can share the recorder's server.
RUNS_ON = {"bot": ["bot"], "recorder": ["recorder", "bot"]}


class OwnParametersOnly(unittest.TestCase):
    def test_each_server_reads_the_parameters_of_what_runs_on_it_and_no_other(self):
        for app, tenants in RUNS_ON.items():
            with self.subTest(app):
                rules = [
                    one
                    for one in statements(stack(app))
                    if any(action.startswith("ssm:") for action in as_list(one["Action"]))
                ]
                allowed = [one for one in rules if one["Effect"] == "Allow"]
                denied = [one for one in rules if one["Effect"] == "Deny"]
                own = [own_parameters(tenant) for tenant in tenants]
                self.assertEqual([as_list(one["Resource"]) for one in allowed], [own])
                # This holds against whatever another policy of the role allows.
                self.assertEqual([as_list(one["NotResource"]) for one in denied], [own])
                self.assertEqual(set(as_list(denied[0]["Action"])), READS)

    def test_the_scripts_ask_for_the_same_path(self):
        for app in ("bot", "recorder"):
            script = (ROOT / f"apps/{app}/deploy/aws/ktrader-{app}.sh").read_text()
            self.assertRegex(script, rf"(?m)^PARAMETERS=/ktrader/{app}$")


class PrivateImage(unittest.TestCase):
    """A server that the bot runs on may fetch its private image, and do nothing else with a registry."""

    def test_it_reads_one_repository_and_pushes_nothing(self):
        repository = {"Sub": "arn:${AWS::Partition}:ecr:${AWS::Region}:${AWS::AccountId}:repository/ktrader/bot"}
        for app in RUNS_ON:
            with self.subTest(app):
                resources = stack(app)["Resources"]
                self.assertEqual(resources["PrivateImage"]["Properties"]["Roles"], [{"Ref": "Role"}])
                policies = [*statements(stack(app))]
                for one in resources.values():
                    if one["Type"] == "AWS::IAM::Policy":
                        policies += one["Properties"]["PolicyDocument"]["Statement"]
                rules = [one for one in policies if any(a.startswith("ecr:") for a in as_list(one["Action"]))]
                self.assertEqual([one["Resource"] for one in rules], ["*", repository])
                self.assertEqual(rules[0]["Action"], "ecr:GetAuthorizationToken")
                self.assertEqual(
                    set(rules[1]["Action"]),
                    {"ecr:BatchGetImage", "ecr:DescribeImages", "ecr:GetDownloadUrlForLayer"},
                )


class HeartbeatAlarm(unittest.TestCase):
    """The bot can run on either server, so both stacks can raise the alarm."""

    def alarms(self):
        templates = [stack(app) for app in RUNS_ON]
        return [(one, one["Resources"]["NoHeartbeat"]["Properties"]) for one in templates]

    def watched(self, alarm):
        """The metric behind the alarm, and the formula that the alarm judges."""
        (metric,) = [one for one in alarm["Metrics"] if "MetricStat" in one]
        (judged,) = [one for one in alarm["Metrics"] if one["ReturnData"]]
        return metric, judged

    def test_a_missing_minute_counts_as_silence_at_once(self):
        # TreatMissingData alone is too late: CloudWatch then goes on judging the last minutes that had a value.
        for _, alarm in self.alarms():
            metric, judged = self.watched(alarm)
            self.assertEqual(judged["Expression"], f"FILL({metric['Id']}, 0)")
            self.assertEqual((metric["MetricStat"]["Period"], metric["MetricStat"]["Stat"]), (60, "Sum"))
            self.assertEqual((alarm["EvaluationPeriods"], alarm["DatapointsToAlarm"]), (5, 5))

    def test_silence_is_the_alarm(self):
        for _, alarm in self.alarms():
            self.assertEqual(alarm["TreatMissingData"], "breaching")
            self.assertEqual(alarm["ComparisonOperator"], "LessThanThreshold")
            self.assertEqual(alarm["Threshold"], 1)

    def test_the_message_goes_to_the_addresses_from_the_parameters(self):
        for template, alarm in self.alarms():
            topic = alarm["AlarmActions"][0]["Ref"]
            subscriptions = template["Resources"][topic]["Properties"]["Subscription"]
            first = {"Protocol": "email", "Endpoint": {"Ref": "AlarmEmail"}}
            copy = {"Protocol": "email", "Endpoint": {"Ref": "AlarmCopyEmail"}}
            self.assertEqual(subscriptions, [first, {"If": ["HasCopy", copy, {"Ref": "AWS::NoValue"}]}])

    def test_no_address_is_written_in_a_template(self):
        self.assertNotIn("Default", stack("bot")["Parameters"]["AlarmEmail"])
        # The recorder's server may run without a bot. Then there is no address and no alarm.
        recorder = stack("recorder")
        self.assertEqual(recorder["Parameters"]["AlarmEmail"]["Default"], "")
        for app in RUNS_ON:
            self.assertEqual(stack(app)["Parameters"]["AlarmCopyEmail"]["Default"], "")
        for name in ("Alarms", "NoHeartbeat"):
            self.assertEqual(recorder["Resources"][name]["Condition"], "HasAlarm")

    def test_the_server_sends_the_metric_that_the_alarm_watches(self):
        script = (ROOT / "apps/bot/deploy/aws/ktrader-bot.sh").read_text()
        sent = re.search(r"--namespace (\S+) --metric-name (\S+)", script)
        for template, alarm in self.alarms():
            metric = self.watched(alarm)[0]["MetricStat"]["Metric"]
            self.assertEqual(sent.groups(), (metric["Namespace"], metric["MetricName"]))
            (allowed,) = [one for one in statements(template) if one["Action"] == "cloudwatch:PutMetricData"]
            self.assertEqual(
                allowed["Condition"],
                {"StringEquals": {"cloudwatch:namespace": metric["Namespace"]}},
            )

    def test_the_server_can_send_to_the_topic_of_the_alarm_and_to_no_other(self):
        script = (ROOT / "apps/bot/deploy/aws/ktrader-bot.sh").read_text()
        for app, (template, alarm) in zip(RUNS_ON, self.alarms(), strict=True):
            resources = template["Resources"]
            topic = alarm["AlarmActions"][0]
            (rule,) = resources["Messages"]["Properties"]["PolicyDocument"]["Statement"]
            self.assertEqual(rule["Resource"], topic)
            self.assertEqual(set(rule["Action"]), {"sns:Publish", "sns:GetTopicAttributes"})
            self.assertEqual(resources["Messages"]["Properties"]["Roles"], [{"Ref": "Role"}])
            # The script finds the topic under this name. Both stacks can live in one account.
            place = resources["AlarmTopic"]["Properties"]
            self.assertEqual(place["Value"], topic)
            self.assertEqual(place["Name"], f"/ktrader/{app}/ALARM_TOPIC")
            for name in ("Messages", "AlarmTopic"):
                self.assertEqual(resources[name].get("Condition"), resources["Alarms"].get("Condition"))
        self.assertIn("optional_parameter ALARM_TOPIC", script)
        # The script knows the recorder's server by its bucket.
        for app in RUNS_ON:
            first = stack(app)["Resources"]["Server"]["Properties"]["UserData"]["Fn::Base64"]["Sub"]
            self.assertEqual("BUCKET=" in first, app == "recorder")


if __name__ == "__main__":
    unittest.main()
