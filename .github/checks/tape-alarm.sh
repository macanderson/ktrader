#!/bin/bash
# Does the owner hear of a recorder that stops? Tries the machine's sign of life, and the
# address that terraform/run.sh gives to the alarm. aws and terraform are stand-ins here, so
# nothing leaves this machine.
set -euo pipefail

folder=$(mktemp -d)
trap 'kill "$server"; rm -rf "$folder"' EXIT
PATH=$folder:$PATH
export CALLS=$folder/calls TAPE_NODE=a AWS_REGION=us-east-2 TOPIC=arn:aws:sns:us-east-2:123456789012:alarms

# TOPIC is what Parameter Store holds: an address, nothing, or "refused". STACK_TOPIC is the
# same for the list of topics, where the topic of an older stack is found.
export STACK_TOPIC=
cat >"$folder/aws" <<'X'
#!/bin/bash
echo "aws $*" >>"$CALLS"
case "$1 $2" in
  "sts get-caller-identity") echo 123456789012 ;;
  "ssm get-parameters")
    [[ $TOPIC != refused ]] || exit 254
    echo "$TOPIC"
    ;;
  "sns list-topics")
    [[ $STACK_TOPIC != refused ]] || exit 254
    echo "$STACK_TOPIC"
    ;;
esac
X
cat >"$folder/terraform" <<'X'
#!/bin/bash
echo "terraform $* for [$TF_VAR_alarm_topic]" >>"$CALLS"
X
# The recorder's health pages answer with the numbers in the files `status` and `complete`.
cat >"$folder/health.py" <<'X'
import http.server, pathlib, sys
folder = pathlib.Path(sys.argv[1])
class Health(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = {"/health": "status", "/health/complete": "complete"}.get(self.path)
        self.send_response(int((folder / name).read_text()) if name else 404)
        self.end_headers()
    def log_message(self, *_):
        pass
page = http.server.HTTPServer(("127.0.0.1", 0), Health)
(folder / "port.new").write_text(str(page.server_port))
(folder / "port.new").rename(folder / "port")
page.serve_forever()
X
chmod +x "$folder/aws" "$folder/terraform"
python3 "$folder/health.py" "$folder" &
server=$!
for _ in {1..100}; do [[ -e $folder/port ]] || sleep 0.1; done
TAPE_HEALTH_PORT=$(<"$folder/port")
export TAPE_HEALTH_PORT

sent() { # What one run of the sign of life tells CloudWatch.
  : >"$CALLS"
  bash terraform/live/platform/tape-heartbeat.sh
  sed -n 's/.*put-metric-data .*--namespace ktrader\/tape --metric-name \([A-Za-z]*\) --dimensions Node=a --value 1.*/\1/p' "$CALLS" | xargs
}

echo 200 >"$folder/status"
echo 200 >"$folder/complete"
[[ $(sent) == Heartbeat ]] || { echo "A recorder that is well has to send one sign of life."; exit 1; }
echo 503 >"$folder/complete"
[[ $(sent) == "Heartbeat Incomplete" ]] || { echo "A refusal has to be told, and the sign of life has to stay."; exit 1; }
echo 503 >"$folder/status"
echo 200 >"$folder/complete"
[[ -z $(sent) ]] || { echo "A recorder that names a problem must not look alive."; exit 1; }
[[ -z $(TAPE_HEALTH_PORT=1 sent) ]] || { echo "A recorder that is gone must not look alive."; exit 1; }

planned() { # What terraform is started with, and what the owner reads.
  : >"$CALLS"
  bash terraform/run.sh plan 2>"$folder/said" || true
  grep "^terraform plan" "$CALLS" || true
}

[[ $(planned) == "terraform plan for [$TOPIC]" ]] || { echo "The alarm does not get the address."; exit 1; }
[[ $(TOPIC='' STACK_TOPIC=arn:older planned) == "terraform plan for [arn:older]" ]] || { echo "The topic of a stack without the parameter is not found."; exit 1; }
[[ $(TOPIC='' planned) == "terraform plan for []" ]] || { echo "Without an address the machines still have to be planned."; exit 1; }
grep -q "Nobody will hear" "$folder/said" || { echo "Nobody is told that there is no alarm."; exit 1; }
# An empty address would take the alarms away, so a refusal must not look like one.
[[ -z $(TOPIC=refused planned) ]] || { echo "Went on without knowing whether there is an address."; exit 1; }
[[ -z $(TOPIC='' STACK_TOPIC=refused planned) ]] || { echo "Went on without knowing whether an older stack has a topic."; exit 1; }
echo "A recorder that stops is heard of."
