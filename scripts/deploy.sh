#!/usr/bin/env bash
# Deploy dist/ to AWS Amplify (manual-deploy app). Used by CI and locally.
# Locally: uses your default AWS profile (override with AWS_PROFILE).
# Usage: scripts/deploy.sh [--skip-build]
set -euo pipefail

APP_ID="${AMPLIFY_APP_ID:-dubo2eqgkojnc}"
BRANCH="${AMPLIFY_BRANCH:-main}"
REGION="${AWS_REGION:-us-east-1}"
cd "$(dirname "$0")/.."

if [[ "${1:-}" != "--skip-build" ]]; then
  npm run build
fi
[[ -f dist/index.html ]] || { echo "dist/index.html missing; build first" >&2; exit 1; }

ZIP="$(mktemp -d)/site.zip"
(cd dist && zip -qr "$ZIP" .)

read -r JOB URL < <(aws amplify create-deployment --region "$REGION" --app-id "$APP_ID" --branch-name "$BRANCH" \
  --query '[jobId, zipUploadUrl]' --output text)
echo "Amplify job $JOB: uploading $(du -h "$ZIP" | cut -f1)"
curl -sS --fail -X PUT -T "$ZIP" -H "Content-Type: application/zip" "$URL"

aws amplify start-deployment --region "$REGION" --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB" >/dev/null

for _ in $(seq 1 120); do
  STATUS=$(aws amplify get-job --region "$REGION" --app-id "$APP_ID" --branch-name "$BRANCH" --job-id "$JOB" \
    --query 'job.summary.status' --output text)
  echo "status: $STATUS"
  case "$STATUS" in
    SUCCEED) echo "Deployed."; exit 0 ;;
    FAILED|CANCELLED) echo "Deployment $STATUS" >&2; exit 1 ;;
  esac
  sleep 5
done
echo "Timed out waiting for job $JOB" >&2
exit 1
