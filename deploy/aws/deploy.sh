#!/usr/bin/env bash
# Build the Rust backend image, push it to ECR, and create/update the CloudFormation stack.
# Prereqs: valid AWS session (`aws login`), Docker running, backend_rs/databases.secrets.toml present.
# Usage: deploy/aws/deploy.sh   (env: AWS_REGION, STACK_NAME)
set -euo pipefail

repo_root="$(cd "$(dirname "$0")/../.." && pwd)"
region="${AWS_REGION:-$(aws configure get region || echo us-east-1)}"
stack_name="${STACK_NAME:-structable-backend}"
secret_name="${stack_name}/databases-secrets-toml"
secrets_file="$repo_root/backend_rs/databases.secrets.toml"

account_id="$(aws sts get-caller-identity --query Account --output text)"
registry="$account_id.dkr.ecr.$region.amazonaws.com"
image_tag="$(git -C "$repo_root" rev-parse --short HEAD)$(git -C "$repo_root" diff --quiet -- backend_rs sync_core proto structable_logger || echo -dirty)"
image_uri="$registry/$stack_name:$image_tag"

echo "Region $region, stack $stack_name, image $image_uri"

aws ecr describe-repositories --region "$region" --repository-names "$stack_name" >/dev/null 2>&1 \
  || aws ecr create-repository --region "$region" --repository-name "$stack_name" \
       --image-scanning-configuration scanOnPush=true >/dev/null
aws ecr get-login-password --region "$region" | docker login --username AWS --password-stdin "$registry"

docker build --platform linux/amd64 -f "$repo_root/deploy/aws/backend.Dockerfile" -t "$image_uri" "$repo_root"
docker push "$image_uri"

[[ -f "$secrets_file" ]] || { echo "missing $secrets_file" >&2; exit 1; }
if secret_arn="$(aws secretsmanager describe-secret --region "$region" --secret-id "$secret_name" --query ARN --output text 2>/dev/null)"; then
  aws secretsmanager put-secret-value --region "$region" --secret-id "$secret_arn" --secret-string "file://$secrets_file" >/dev/null
else
  secret_arn="$(aws secretsmanager create-secret --region "$region" --name "$secret_name" \
    --secret-string "file://$secrets_file" --query ARN --output text)"
fi

prefix_list="$(aws ec2 describe-managed-prefix-lists --region "$region" \
  --filters Name=prefix-list-name,Values=com.amazonaws.global.cloudfront.origin-facing \
  --query 'PrefixLists[0].PrefixListId' --output text)"

aws cloudformation deploy --region "$region" \
  --stack-name "$stack_name" \
  --template-file "$repo_root/deploy/aws/backend.cfn.yaml" \
  --capabilities CAPABILITY_IAM \
  --parameter-overrides "ImageUri=$image_uri" "DatabasesSecretArn=$secret_arn" "CloudFrontPrefixList=$prefix_list"

aws cloudformation describe-stacks --region "$region" --stack-name "$stack_name" \
  --query 'Stacks[0].Outputs' --output table
