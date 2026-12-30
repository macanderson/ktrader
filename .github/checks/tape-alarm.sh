#!/bin/bash
# Does the owner hear of a recorder that stops? Tries the machine's sign of life, and the
# address that terraform/run.sh gives to the alarm. aws and terraform are stand-ins here, so
# nothing leaves this machine.
set -euo pipefail

folder=$(mktemp -d)
trap 'kill "$server"; rm -rf "$folder"' EXIT
PATH=$folder:$PATH
export CALLS=$folder/calls TAPE_NODE=a AWS_REGION=us-east-2 TOPIC=arn:aws:sns:us-east-2:123456789012:alarms

# TOPIC is what Parameter Store holds: an address, nothing, or "refused".
cat >"$folder/aws" <<'X'
#!/bin/bash
echo "aws $*" >>"$CALLS"
case "$1 $2" in
  "sts get-caller-identity") echo 123456789012 ;;
  "ssm get-parameters")
    [[ $TOPIC != refused ]] || exit 254
    echo "$TOPIC"
    ;;
esac
X
cat >"$folder/terraform" <<'X'
#!/bin/bash
echo "terraform $* for [$TF_VAR_alarm_topic]" >>"$CALLS"
X
# The recorder's health page answers with the number in the file `status`.
cat >"$folder/health.py" <<'X'
import http.server, pathlib, sys
folder = pathlib.Path(sys.argv[1])
class Health(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(int((folder / "status").read_text()) if self.path == "/health" else 404)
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

beats() {
  : >"$CALLS"
  bash terraform/live/platform/tape-heartbeat.sh || true
  grep -c -- "put-metric-data .*--namespace ktrader/tape --metric-name Heartbeat --dimensions Node=a --value 1" "$CALLS" || true
}

echo 200 >"$folder/status"
[[ $(beats) == 1 ]] || { echo "A recorder that is well has to send one sign of life."; exit 1; }
echo 503 >"$folder/status"
[[ $(beats) == 0 ]] || { echo "A recorder that names a problem must not look alive."; exit 1; }
[[ $(TAPE_HEALTH_PORT=1 beats) == 0 ]] || { echo "A recorder that is gone must not look alive."; exit 1; }

planned() { # What terraform is started with, and what the owner reads.
  : >"$CALLS"
  bash terraform/run.sh plan 2>"$folder/said" || true
  grep "^terraform plan" "$CALLS" || true
}

[[ $(planned) == "terraform plan for [$TOPIC]" ]] || { echo "The alarm does not get the address."; exit 1; }
[[ $(TOPIC='' planned) == "terraform plan for []" ]] || { echo "Without an address the machines still have to be planned."; exit 1; }
grep -q "Nobody will hear" "$folder/said" || { echo "Nobody is told that there is no alarm."; exit 1; }
# An empty address would take the alarms away, so a refusal must not look like one.
[[ -z $(TOPIC=refused planned) ]] || { echo "Went on without knowing whether there is an address."; exit 1; }
echo "A recorder that stops is heard of."
