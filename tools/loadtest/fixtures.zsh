#!/usr/bin/env zsh
# Creates or removes the Load Test Bistro by running a one-off task with the API's own image, secrets and network.
# Usage:  tools/loadtest/fixtures.zsh setup <tables>     tools/loadtest/fixtures.zsh cleanup
set -euo pipefail

MODE=${1:?Usage: fixtures.zsh setup <tables> | cleanup}
TABLES=${2:-10}
SOURCE_SLUG=${SOURCE_SLUG:?Set SOURCE_SLUG first, e.g. export SOURCE_SLUG=bistro}
RUN_FILE="${0:A:h}/../../.loadtest-run"

if [[ $MODE == setup && ! -f $RUN_FILE ]]; then
  openssl rand -hex 14 > $RUN_FILE # 28 characters; never committed (see .gitignore)
fi
RUN_ID=$(cat $RUN_FILE 2>/dev/null || true)

CLUSTER=$(aws ecs list-clusters --query 'clusterArns[?contains(@, `smartdine`)] | [0]' --output text)
SERVICE=$(aws ecs list-services --cluster $CLUSTER --query 'serviceArns[?contains(@, `api`)] | [0]' --output text)
TASKDEF=$(aws ecs describe-services --cluster $CLUSTER --services $SERVICE --query 'services[0].taskDefinition' --output text)
NETWORK=$(aws ecs describe-services --cluster $CLUSTER --services $SERVICE --query 'services[0].networkConfiguration' --output json)
CONTAINER=$(aws ecs describe-task-definition --task-definition $TASKDEF --query 'taskDefinition.containerDefinitions[0].name' --output text)
LOG_GROUP=$(aws ecs describe-task-definition --task-definition $TASKDEF \
  --query 'taskDefinition.containerDefinitions[0].logConfiguration.options."awslogs-group"' --output text)
LOG_PREFIX=$(aws ecs describe-task-definition --task-definition $TASKDEF \
  --query 'taskDefinition.containerDefinitions[0].logConfiguration.options."awslogs-stream-prefix"' --output text)

OVERRIDES=$(printf '{"containerOverrides":[{"name":"%s","command":["node","src/tools/loadtest.js","%s"],"environment":[{"name":"RUN_ID","value":"%s"},{"name":"TABLES","value":"%s"},{"name":"SOURCE_SLUG","value":"%s"}]}]}' \
  "$CONTAINER" "$MODE" "$RUN_ID" "$TABLES" "$SOURCE_SLUG")

echo "Image: $(aws ecs describe-task-definition --task-definition $TASKDEF --query 'taskDefinition.containerDefinitions[0].image' --output text)"
TASK=$(aws ecs run-task --cluster $CLUSTER --task-definition $TASKDEF --launch-type FARGATE \
  --started-by smartdine-loadtest --network-configuration "$NETWORK" --overrides "$OVERRIDES" \
  --query 'tasks[0].taskArn' --output text)
echo "Running '$MODE' in AWS. This takes about 1–2 minutes…"
aws ecs wait tasks-stopped --cluster $CLUSTER --tasks $TASK

EXIT_CODE=$(aws ecs describe-tasks --cluster $CLUSTER --tasks $TASK --query 'tasks[0].containers[0].exitCode' --output text)
STOPPED_REASON=$(aws ecs describe-tasks --cluster $CLUSTER --tasks $TASK --query 'tasks[0].stoppedReason' --output text)

sleep 5 # CloudWatch can take a few seconds to receive the last lines
echo "──────── output of the $MODE task ────────"
aws logs get-log-events --log-group-name $LOG_GROUP --log-stream-name "$LOG_PREFIX/$CONTAINER/${TASK##*/}" \
  --start-from-head --query 'events[].message' --output text | tr '\t' '\n' || echo "(no log lines found)"
echo "──────────────────────────────────────────"
echo "ECS stopped reason: $STOPPED_REASON"

if [[ $EXIT_CODE != 0 ]]; then
  echo "❌ '$MODE' failed (exit code $EXIT_CODE). The output above says why."
  exit 1
fi
[[ $MODE == cleanup ]] && rm -f $RUN_FILE
echo "✅ '$MODE' finished"