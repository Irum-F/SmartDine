#!/usr/bin/env zsh
# Deploy day helper for SmartDine. Every step that changes something shows you what it will do and asks first.
# Usage: tools/deploy-day.zsh <command>
#   preflight   checks before spending anything: AWS works, images ready, switch on, nothing left running
#   nat-up      recreate the bootstrap NAT Elastic IP (starts the deploy-day clock)
#   prod-up     run the Terraform apply workflow; you approve it in GitHub
#   status      health of the running stack, and how long it has been up
#   prod-down   run the Terraform destroy workflow; you approve it in GitHub
#   nat-down    release the NAT Elastic IP again
#   scan        look for anything still running in any region; stops the clock when clean
set -euo pipefail

REPO_ROOT=${0:A:h:h}
BOOTSTRAP=$REPO_ROOT/infra/bootstrap
CLOCK_FILE=$HOME/.smartdine-deploy-started
RATE_PER_HOUR=18 # rough ₹ per hour for the whole stack; the AWS bill has the real figure
SITE=https://smartdine.lab.irum.dev
ECR_REPOS=(smartdine-frontend smartdine-api smartdine-notifier)
PLAN_FILE=deploy-day.tfplan

ok()   { print -P -- "%F{green}✓%f $*"; }
warn() { print -P -- "%F{yellow}!%f $*"; }
bad()  { print -P -- "%F{red}✗%f $*"; }
die()  { bad "$*"; exit 1; }
ask()  { local reply; read -q "reply?$* [y/N] " || { print; return 1; }; print; }

need() {
  local c
  for c in aws gh terraform jq curl git; do
    command -v $c >/dev/null || die "$c is not installed"
  done
}

clock() {
  [[ -f $CLOCK_FILE ]] || return 0
  local start=$(<$CLOCK_FILE) now=$(date +%s)
  local mins=$(( (now - start) / 60 ))
  warn "Deploy-day clock: $(( mins / 60 ))h $(( mins % 60 ))m so far, roughly ₹$(( (now - start) * RATE_PER_HOUR / 3600 )) (estimate)"
}

start_clock() { [[ -f $CLOCK_FILE ]] || date +%s > $CLOCK_FILE; }

need_email() {
  [[ -n ${TF_VAR_alert_email:-} ]] || die "Set your alert email first: export TF_VAR_alert_email='you@example.com'"
}

prod_running() {
  local c=$(aws ecs list-clusters --query 'clusterArns[?contains(@, `smartdine`)] | [0]' --output text)
  [[ -n $c && $c != None ]]
}

eip_address() {
  local name=$(grep -hoE 'resource "aws_eip" "[^"]+"' $BOOTSTRAP/*.tf | head -1 | cut -d'"' -f4)
  [[ -n $name ]] || die "No aws_eip resource found in $BOOTSTRAP"
  print -- "aws_eip.$name"
}

show_ip() {
  local ip=$(aws ec2 describe-addresses --query 'Addresses[].PublicIp' --output text)
  print -- "NAT Elastic IP: ${ip:-none}"
}

backup_state() {
  mkdir -p $HOME/smartdine-backups
  cp $BOOTSTRAP/terraform.tfstate $HOME/smartdine-backups/bootstrap-$(date +%F-%H%M).tfstate
  ok "Bootstrap state backed up to ~/smartdine-backups"
}

# Lists what a saved plan would change, ignoring no-ops and data reads
plan_changes() {
  terraform show -json $PLAN_FILE | jq -r '.resource_changes[]?
    | select(.change.actions != ["no-op"] and .change.actions != ["read"])
    | "\(.change.actions | join("+")) \(.address)"'
}

# Prints anything still running in any region; returns 0 when everything is clear
scan_regions() {
  setopt local_options no_err_exit no_pipe_fail
  local found=1 r out
  for r in ${(z)"$(aws ec2 describe-regions --query 'Regions[].RegionName' --output text)"}; do
    out=$( {
      aws eks list-clusters --region $r --query 'clusters[]' --output text
      aws elb describe-load-balancers --region $r --query 'LoadBalancerDescriptions[].LoadBalancerName' --output text
      aws elbv2 describe-load-balancers --region $r --query 'LoadBalancers[].LoadBalancerName' --output text
      aws ec2 describe-nat-gateways --region $r --filter Name=state,Values=available --query 'NatGateways[].NatGatewayId' --output text
      aws ec2 describe-addresses --region $r --query 'Addresses[].PublicIp' --output text
      aws ec2 describe-instances --region $r --filters Name=instance-state-name,Values=running,stopped --query 'Reservations[].Instances[].InstanceId' --output text
      aws ec2 describe-volumes --region $r --query 'Volumes[].VolumeId' --output text
      aws elasticache describe-replication-groups --region $r --query 'ReplicationGroups[].ReplicationGroupId' --output text
      aws ecs list-clusters --region $r --query 'clusterArns[]' --output text
    } 2>/dev/null | grep -v '^$' )
    if [[ -n $out ]]; then found=0; print -- "== $r"; print -- "$out"; fi
  done
  (( found == 1 ))
}

cmd_preflight() {
  need
  local problems=0
  gh auth status >/dev/null 2>&1 && ok "GitHub CLI is signed in" || die "Run: gh auth login"

  local acct
  acct=$(aws sts get-caller-identity --query Account --output text 2>/dev/null) || die "The AWS CLI can't sign in"
  ok "AWS CLI works (account ending ${acct[-4,-1]})"
  if aws ec2 describe-vpcs --max-results 5 --query 'length(Vpcs)' --output text >/dev/null 2>&1; then
    ok "AWS API calls work, so the account isn't restricted"
  else
    die "AWS API calls fail. The account may still be restricted: check Billing and your support case"
  fi

  local budgets=$(aws budgets describe-budgets --account-id $acct --query 'length(Budgets)' --output text 2>/dev/null || print 0)
  [[ $budgets != 0 && $budgets != None ]] && ok "A budget alert exists" || { warn "No AWS budget found: create a \$3 cost budget with email alerts first"; problems=$((problems+1)); }

  # Read through the API so it works with any version of the GitHub CLI
  local switch=$(cd $REPO_ROOT && gh api 'repos/{owner}/{repo}/actions/variables/AWS_AVAILABLE' --jq .value 2>/dev/null || true)
  [[ $switch == true ]] && ok "AWS_AVAILABLE is true" \
    || { bad "AWS_AVAILABLE is '${switch:-not set}': run gh variable set AWS_AVAILABLE --body true, then re-run App Build on main"; problems=$((problems+1)); }

  # App Build only runs for commits that change the apps, so compare app code, not just the newest commit
  git -C $REPO_ROOT fetch -q origin main
  local result=$(cd $REPO_ROOT && gh run list --workflow app-build.yml --branch main --limit 1 --json conclusion --jq '.[0].conclusion')
  local built=$(cd $REPO_ROOT && gh run list --workflow app-build.yml --branch main --limit 1 --json headSha --jq '.[0].headSha')
  if [[ $result != success ]]; then
    bad "The latest App Build on main is '$result'. Re-run it and wait for it to go green"
    problems=$((problems+1))
  elif ! git -C $REPO_ROOT diff --quiet $built origin/main -- app; then
    bad "Some app code changed on main after the last App Build (${built[1,7]}). Re-run App Build on the newest main commit"
    problems=$((problems+1))
  else
    ok "The latest App Build on main (${built[1,7]}) succeeded, and no app code has changed since"
  fi

  print -- "Image tags prod will start with (from SSM):"
  local p v repo where
  for p in ${(f)"$(aws ssm describe-parameters --query "Parameters[?contains(Name, 'image')].Name" --output text | tr '\t' '\n')"}; do
    v=$(aws ssm get-parameter --name $p --query Parameter.Value --output text)
    where=""
    for repo in $ECR_REPOS; do
      aws ecr describe-images --repository-name $repo --image-ids imageTag=$v >/dev/null 2>&1 && where=$repo
    done
    if [[ -n $where ]]; then ok "  $p = ${v[1,12]} (found in $where)"; else bad "  $p = $v is NOT in ECR"; problems=$((problems+1)); fi
  done

  print -- "Looking for anything already running (about a minute)…"
  if scan_regions; then ok "Nothing is running anywhere"; else warn "The resources above are already running. Expected only if today's deploy has started"; fi

  print
  warn "Also check yourself: demo-bistro is within opening hours, your phone alarm is set, you're signed in to Atlas"
  (( problems == 0 )) && ok "Preflight passed" || die "$problems problem(s) above: fix them before nat-up"
}

cmd_nat_up() {
  need; need_email
  cd $BOOTSTRAP
  terraform init -input=false >/dev/null
  terraform plan -input=false -out=$PLAN_FILE >/dev/null
  local changes=$(plan_changes)
  print -- "Planned bootstrap changes:\n${changes:-  (none)}"
  local unexpected=$(print -- "$changes" | grep -vE '^create aws_eip\.|^(create|update) aws_ssm_parameter\.' | grep -v '^$' || true)
  if [[ -n $unexpected ]]; then
    rm -f $PLAN_FILE
    die "Bootstrap wants to change more than the NAT IP, so nothing was applied. Send these lines to Claude:\n$unexpected"
  fi
  if [[ -z $changes ]]; then rm -f $PLAN_FILE; warn "The NAT IP already exists. Nothing to do."; show_ip; return; fi
  ask "Apply these changes?" || { rm -f $PLAN_FILE; die "Cancelled. Nothing changed."; }
  terraform apply -input=false $PLAN_FILE
  rm -f $PLAN_FILE
  backup_state
  start_clock
  show_ip
  warn "Next: add this IP in Atlas → Security → Network Access, wait until it shows Active, then run prod-up"
}

run_workflow() {
  local file=$1; shift
  gh workflow run $file --ref main "$@"
  sleep 6
  local id=$(gh run list --workflow $file --branch main --limit 1 --json databaseId --jq '.[0].databaseId')
  print -- "Approve it when GitHub asks (Review deployments → production):"
  print -- "  $(gh repo view --json url --jq .url)/actions/runs/$id"
  gh run watch $id --exit-status
}

cmd_prod_up() {
  need
  [[ $(aws ec2 describe-addresses --query 'length(Addresses)' --output text) != 0 ]] || die "There's no NAT IP yet. Run nat-up first"
  ask "Does Atlas show the NAT IP as Active under Network Access?" || die "Add it in Atlas first, then run prod-up again"
  start_clock
  run_workflow terraform-apply.yml "$@"
  cmd_status
}

cmd_status() {
  clock
  if ! prod_running; then warn "Prod isn't running (no ECS cluster)"; return 0; fi
  local cluster=$(aws ecs list-clusters --query 'clusterArns[?contains(@, `smartdine`)] | [0]' --output text)
  aws ecs describe-services --cluster $cluster \
    --services ${(f)"$(aws ecs list-services --cluster $cluster --query 'serviceArns[]' --output text | tr '\t' '\n')"} \
    --query 'services[].[serviceName,desiredCount,runningCount]' --output table
  local tg healthy
  for tg in ${(f)"$(aws elbv2 describe-target-groups --query 'TargetGroups[?contains(TargetGroupName, `smartdine`)].TargetGroupArn' --output text | tr '\t' '\n')"}; do
    healthy=$(aws elbv2 describe-target-health --target-group-arn $tg --query 'length(TargetHealthDescriptions[?TargetHealth.State==`healthy`])' --output text)
    print -- "  target group ${${tg%/*}##*/}: $healthy healthy"
  done
  local code=$(curl -s -o /dev/null -w '%{http_code}' $SITE/api/status || true)
  if [[ $code == 200 ]]; then ok "$SITE/api/status answers 200 (operational)"
  else warn "$SITE/api/status answers $code (503 = degraded, 000 = not reachable yet)"; fi
}

cmd_prod_down() {
  need
  if [[ -f $REPO_ROOT/.loadtest-run ]]; then
    ask "The load test restaurant may still be in Atlas (.loadtest-run exists). Destroy anyway?" \
      || die "Run tools/loadtest/fixtures.zsh cleanup first (it needs the stack running)"
  fi
  ask "Destroy prod now?" || die "Cancelled"
  run_workflow terraform-destroy.yml "$@"
}

cmd_nat_down() {
  need; need_email
  local addr=$(eip_address)
  cd $BOOTSTRAP
  terraform init -input=false >/dev/null
  terraform state list | grep -qx "$addr" || { ok "The NAT IP is already released"; return 0; }
  prod_running && die "Prod still looks up (an ECS cluster exists). Run prod-down first"
  terraform plan -input=false -destroy -target=$addr -out=$PLAN_FILE >/dev/null
  local changes=$(plan_changes)
  print -- "Planned bootstrap changes:\n$changes"
  local unexpected=$(print -- "$changes" | grep -vE '^delete aws_eip\.|^delete aws_ssm_parameter\.' | grep -v '^$' || true)
  if [[ -n $unexpected ]]; then
    rm -f $PLAN_FILE
    die "Unexpected changes, so nothing was applied. Send these lines to Claude:\n$unexpected"
  fi
  ask "Release the NAT IP?" || { rm -f $PLAN_FILE; die "Cancelled. Nothing changed."; }
  terraform apply -input=false $PLAN_FILE
  rm -f $PLAN_FILE
  backup_state
  warn "Also delete the IP from Atlas → Security → Network Access, then run: tools/deploy-day.zsh scan"
}

cmd_scan() {
  print -- "Scanning every region (about a minute)…"
  if scan_regions; then
    ok "Nothing is left running anywhere"
    if [[ -f $CLOCK_FILE ]]; then clock; rm -f $CLOCK_FILE; ok "Deploy-day clock stopped"; fi
  else
    warn "The resources above are still running. If you're not sure what one is, send the list to Claude"
    return 1
  fi
}

case ${1:-} in
  preflight) cmd_preflight ;;
  nat-up)    cmd_nat_up ;;
  prod-up)   shift; cmd_prod_up "$@" ;;
  status)    cmd_status ;;
  prod-down) shift; cmd_prod_down "$@" ;;
  nat-down)  cmd_nat_down ;;
  scan)      cmd_scan ;;
  *)         sed -n '2,11p' $0 | sed 's/^# \{0,1\}//'; exit 2 ;;
esac