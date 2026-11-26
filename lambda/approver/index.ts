/**
 * Simulated Remedy CRQ approval for a GitHub Actions run paused on an
 * environment's required-reviewer gate.
 *
 * One function, two entry points:
 *
 * 1. Direct invoke from the workflow (aws lambda invoke):
 *      {"mode": "notify", "run_url": "...", "crq_id": "CRQ-SIM-123", "summary": "..."}
 *    -> emails the approver a signed "Review change" link via SES.
 *
 * 2. HTTP via Lambda Function URL (auth type NONE):
 *      GET  /?t=<token>  -> review page with Approve / Reject buttons
 *      POST /            -> form submit (t, action, comment) -> approve/reject the run
 *
 * GET only shows a page because mail scanners (Outlook Safe Links, Defender,
 * Gmail) prefetch links. If GET approved, a scanner could approve prod.
 *
 * Secrets Manager secret (JSON), ARN in SECRET_ARN:
 *   {"github_token": "<PAT of a required reviewer>", "signing_key": "<random hex>"}
 *
 * Env vars: SECRET_ARN, SENDER_EMAIL, APPROVER_EMAIL, LINK_TTL_HOURS (default 24),
 *           FUNCTION_URL (optional; looked up via GetFunctionUrlConfig when unset)
 */
import type { Context, LambdaFunctionURLEvent } from "aws-lambda";
import { http } from "./http";
import { notify } from "./notify";
import type { NotifyEvent } from "./types";

function isUrlEvent(event: unknown): event is LambdaFunctionURLEvent {
  return typeof event === "object" && event !== null && "requestContext" in event &&
    typeof (event as LambdaFunctionURLEvent).requestContext?.http === "object";
}

export async function handler(event: LambdaFunctionURLEvent | NotifyEvent, context: Context) {
  if (isUrlEvent(event)) return http(event);
  if ((event as NotifyEvent).mode === "notify") return notify(event as NotifyEvent, context);
  throw new Error("Unknown invocation");
}
