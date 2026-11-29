#!/usr/bin/env bash
# Free-tier deploy of the Rust backend: build the image locally, push to ECR, store DB passwords in
# SSM Parameter Store (free), create/update the EC2 + CloudFront stack, then (re)start the container.
# Prereqs: valid AWS session (`aws login`), Docker running, backend_rs/databases.secrets.toml present.
# Usage: deploy/aws/deploy.sh   (env: AWS_REGION, STACK_NAME, INSTANCE_TYPE)
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
region="${AWS_REGION:-$(aws configure get region || echo us-east-1)}"
stack_name="${STACK_NAME:-structable-backend}"
secrets_parameter="${stack_name}/databases-secrets-toml"
secrets_file="$repo_root/backend_rs/databases.secrets.toml"

[[ -f "$secrets_file" ]] || { echo "missing $secrets_file" >&2; exit 1; }
account_id="$(aws sts get-caller-identity --query Account --output text)"
registry="$account_id.dkr.ecr.$region.amazonaws.com"
image_tag="$(git -C "$repo_root" rev-parse --short HEAD)$(git -C "$repo_root" diff --quiet -- backend_rs sync_core proto structable_logger || echo -dirty)"
image_uri="$registry/$stack_name:$image_tag"

# Free-tier instance types differ per account (legacy 12-month tier vs. the credits-based free plan).
pick_instance_type() {
  local eligible
  eligible="$(aws ec2 describe-instance-types --region "$region" \
    --filters Name=free-tier-eligible,Values=true Name=processor-info.supported-architecture,Values=x86_64 \
    --query 'InstanceTypes[].InstanceType' --output text)"
  for preferred in t3.micro t2.micro t3.small; do
    if grep -qw "$preferred" <<<"$eligible"; then echo "$preferred"; return; fi
  done
  echo "no preferred free-tier x86_64 instance type; eligible: ${eligible:-none}" >&2
  return 1
}
instance_type="${INSTANCE_TYPE:-$(pick_instance_type)}"

echo "Region $region, stack $stack_name, instance $instance_type, image $image_uri"

# ECR free tier is 500 MB: keep only the 2 newest images.
aws ecr describe-repositories --region "$region" --repository-names "$stack_name" >/dev/null 2>&1 \
  || aws ecr create-repository --region "$region" --repository-name "$stack_name" >/dev/null
aws ecr put-lifecycle-policy --region "$region" --repository-name "$stack_name" --lifecycle-policy-text \
  '{"rules":[{"rulePriority":1,"description":"keep 2 newest","selection":{"tagStatus":"any","countType":"imageCountMoreThan","countNumber":2},"action":{"type":"expire"}}]}' >/dev/null
aws ecr get-login-password --region "$region" | docker login --username AWS --password-stdin "$registry"
docker build --platform linux/amd64 -f "$repo_root/deploy/aws/backend.Dockerfile" -t "$image_uri" "$repo_root"
docker push "$image_uri"

aws ssm put-parameter --region "$region" --name "$secrets_parameter" --type SecureString --overwrite \
  --value "file://$secrets_file" >/dev/null

prefix_list="$(aws ec2 describe-managed-prefix-lists --region "$region" \
  --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing \
  --query 'PrefixLists[0].PrefixListId' --output text)"

aws cloudformation deploy --region "$region" \
  --stack-name "$stack_name" \
  --template-file "$repo_root/deploy/aws/backend.cfn.yaml" \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides "ImageUri=$image_uri" "InstanceType=$instance_type" \
    "DatabasesSecretsParameter=$secrets_parameter" "CloudFrontPrefixList=$prefix_list"

stack_output() {
  aws cloudformation describe-stacks --region "$region" --stack-name "$stack_name" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
instance_id="$(stack_output InstanceId)"

# User data only runs on first boot; later deploys restart the container through SSM Run Command.
echo "Waiting for $instance_id to pass status checks…"
aws ec2 wait instance-status-ok --region "$region" --instance-ids "$instance_id"
command_id="$(aws ssm send-command --region "$region" --instance-ids "$instance_id" \
  --document-name AWS-RunShellScript --comment "deploy $image_tag" \
  --parameters "commands=[\"for i in \$(seq 60); do [ -x /usr/local/bin/structable-run ] && break; sleep 5; done\",\"/usr/local/bin/structable-run '$image_uri'\"]" \
  --query Command.CommandId --output text)"
aws ssm wait command-executed --region "$region" --command-id "$command_id" --instance-id "$instance_id" || {
  aws ssm get-command-invocation --region "$region" --command-id "$command_id" --instance-id "$instance_id" \
    --query '[Status,StandardErrorContent]' --output text >&2
  exit 1
}

echo "Backend URL (NEXT_PUBLIC_API_URL and NEXT_PUBLIC_GRPC_URL): $(stack_output BackendUrl)"
echo "Logs: aws logs tail $(stack_output LogGroup) --follow --region $region"
