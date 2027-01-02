#!/bin/bash
# Prints how long each task of turbo took on this machine, and all tasks of its run together,
# from what `turbo run --summarize` wrote. One line for each task, with the id of the run, because
# a job may start turbo twice. .github/ci/measure.mjs reads these lines from the log of the job.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

shopt -s nullglob
for run in .turbo/runs/*.json; do
  jq -r '.id as $run | ((.execution.endTime - .execution.startTime) / 1000) as $all
    | .tasks[] | select(.execution != null)
    | "task-seconds \(.taskId) \((.execution.endTime - .execution.startTime) / 1000) of \($all) in \($run)"' "$run"
done
