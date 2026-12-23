# Task log

Working log of gaps and planned changes found while exploring the codebase. Not yet planned or implemented. Append new findings as we go.

Status: `open` | `in-progress` | `done`

## A. Entra ID support

| # | Status | Item | Where |
|---|---|---|---|
| A1 | open | Config only: issuer `https://login.microsoftonline.com/<tenant-id>/v2.0` (must be v2.0), client secret from the app registration, register the gateway callback as a Web redirect URI. | `cdk/bin/app.ts` context values `oidcIssuer`, `oidcClientId`, `oidcClientSecret` |
| A2 | open | Drop the `groups` scope: Entra has no `groups` scope and may return `invalid_scope`. Use `[openid, profile, email, offline_access]`. Make it configurable. Groups come from the app registration (Token configuration, Add groups claim). | `gateway/gateway.yaml` `oidc.scopes` |
| A3 | open | `userinfo_fallback` is probably unnecessary for Entra (email is an optional claim). Harmless to leave on. | `gateway/gateway.yaml` |
| A4 | open | Entra emits group object IDs (GUIDs) rather than names, so `admin.admin_groups` needs the GUID. | `gateway/gateway.yaml` `admin.admin_groups`, `ADMIN_OKTA_GROUP_NAME` in `cdk/lib/gateway-stack.ts:168` |
| A5 | open | Groups overage: users in about 200 or more groups get no `groups` claim. Scope the claim to "Groups assigned to the application". Unconfirmed whether the gateway follows the overage link. | Entra app registration, `docs/` |
| A6 | open | BUG (any IdP): `ADMIN_GROUP_NAME` is hardcoded to `"claude-gateway-admins"` instead of reading the configured value. | `admin-console/app/auth.py:22`, `admin-console/app/config.py` |
| A7 | open | Rename the Okta-specific `adminOktaGroupName`, `ADMIN_OKTA_GROUP_NAME` and `AdminOktaGroupName` output to a neutral name such as `adminGroup`, optionally keeping the old name as an alias. | `cdk/bin/app.ts:31`, `cdk/lib/gateway-stack.ts:19,168,275`, `gateway/gateway.yaml:93`, `cdk/lib/network-stack.ts:18`, `cdk/lib/admin-console-stack.ts` comments |
| A8 | open | Docs: add an Entra section to the prerequisites and generalize the Okta wording. | `docs/01-prerequisites.md`, `README.md`, `docs/02-deploy.md` |
| A9 | open | Verification: test end to end against Entra (the gateway binary is closed-source, so v2.0 issuer matching and the claim format are unconfirmed). Includes device-flow login and admin group gating. | n/a |

## B. Audit gaps

| # | Status | Item | Where |
|---|---|---|---|
| B1 | open | HIGH: model-access changes (`/models/apply`) have no per-admin attribution. They go through the ECS task role, so CloudTrail shows the task role, not the human. The selected model set isn't recorded. Proposed fix: structured JSON log line (sub, email, selected models, before and after, timestamp) to stdout, which ECS ships to CloudWatch Logs. | `admin-console/app/main.py` `models_apply`, `gateway_models.py` `apply_model_selection`, `docs/04-admin-console-guide.md:26-33` |
| B2 | open | Optionally surface model-change entries on the Audit page next to the gateway's spend-limit entries, and set a log-group retention policy. | `admin-console/app/templates/audit.html`, `cdk/lib/admin-console-stack.ts` |
| B3 | open | The audit page is capped at 100 entries with no pagination, filtering or export. | `admin-console/app/main.py:299` (`get_audit(limit=100)`), `gateway_client.py:176` |
| B4 | open | Audit records live only in the gateway's Postgres, with no immutable copy (CloudWatch Logs or S3 Object Lock). | architecture |
| B5 | open | `/models/apply` is gated only by `_require_admin`, which reads unverified token claims from the session cookie, with no gateway-side check. Its security rests on `session_secret_key`. Consider verifying admin status against the gateway before applying. | `admin-console/app/auth.py`, `main.py` `models_apply` |
| B6 | open | No audit of sign-in, sign-out or denied access (`/not-authorized`) in the console. The gateway may log some of it, which is unverified. The console has no `logging` calls for admin actions. | `admin-console/app/main.py` |
| B7 | open | Template renders only `created_at`, `actor`, `action` and `before`/`after`. The gateway may store more, and its response schema is unverified. | `admin-console/app/templates/audit.html` |
| B8 | open | Minor: exception text is put into a redirect query string (`/models?error={e.message}`), and unescaped or unvalidated text could leak internals. | `admin-console/app/main.py` `models_apply` |

## C. Developer (non-admin) activity logging

Finding: CloudTrail is not the right source for per-user activity. All Bedrock calls use the gateway's single ECS task role, so CloudTrail (and Bedrock invocation logging) identify only the role, not the developer (`oidc:<sub>` exists only inside the gateway). Same attribution gap as B1.

| # | Status | Item | Where |
|---|---|---|---|
| C1 | open | Spend per user: already available via the gateway's `/spend_limits/effective` (dashboard). Check whether it offers history or per-user breakdown beyond current period. | `admin-console/app/gateway_client.py:150` |
| C2 | open | Model usage per user: configure `telemetry.forward_to` (OTLP) in the gateway. Unverified: telemetry schema and whether it carries user and request IDs (binary not in repo). Needs a collector or backend (e.g. ADOT to CloudWatch). | `gateway/gateway.yaml` (telemetry section deliberately omitted) |
| C3 | open | Prompts and responses: enable Bedrock model invocation logging (CloudWatch Logs or S3), with KMS encryption, retention and restricted access. Not enabled in the CDK today. Logs identify only the role, so correlate with gateway telemetry. | new CDK resource, region-level Bedrock setting |
| C4 | open | Per-group attribution without telemetry: application inference profiles per team (already supported, see docs/06). Per group only, not per user. | `docs/06-custom-inference-profile.md`, `gateway.yaml` `models:` |
| C5 | open | Check what the gateway writes to its CloudWatch log group (2-week retention): does it log per-request user identity? Consider longer retention. | `cdk/lib/gateway-stack.ts:109` |
| C6 | open | Decision needed before C3: privacy and compliance sign-off for storing developer prompts (source code, proprietary data), retention period, who can read. | policy, not code |

## D. Findings from the gateway docs (code.claude.com/docs/en/claude-apps-gateway*)

Source: subagent read of the overview, config reference, spend-limits and deploy pages. Parts were summaries, not verbatim. The last ~22 KB of the config reference and monitoring-usage.md were not read. Re-verify before implementing.

| # | Status | Item | Affects |
|---|---|---|---|
| D1 | open | Entra is documented natively: issuer `https://login.microsoftonline.com/<tenant-id>/v2.0`, group object IDs (GUIDs) in `managed.policies.match.groups` or use App Roles for readable names, `oidc.groups_claim: roles` if roles are emitted under `roles`, `extra_auth_params` (e.g. `domain_hint`), `private_key_jwt` cert auth (gateway v2.1.284+), redirect URI `https://<gateway>/oauth/callback`. Gateway default scopes are `[openid, profile, email, offline_access]`, so our `groups` scope in gateway.yaml is the Okta-specific part (confirms A2). New: `oidc.allowed_groups` can restrict sign-in. | A1-A5, A9 |
| D2 | open | Gateway already emits single-line JSON audit events to stderr (`evt`, `ts`): session.mint/refresh, device.*, auth.denied, access.denied, `inference` (upstream, status, upstream request id), spend.blocked, admin.denied, admin.limit.upsert/delete, guardrail.trace. Includes sub, email, client_ip. This covers B6 (sign-in and denied access) and part of B4 and C5 at the gateway level. It reaches CloudWatch via the ECS log driver, but retention is only 2 weeks. | B4, B6, C5 |
| D3 | open | Raise CloudWatch retention of the gateway log group (currently TWO_WEEKS) and consider an export to S3 for audit evidence. Set `admin.audit_retention_days` (default 365), `admin.spend_retention_months` (13) and `admin.identity_retention_days` (90, holds PII emails). Optionally set `CLAUDE_GATEWAY_LOG_FORMAT=json` (v2.1.319+). | `cdk/lib/gateway-stack.ts:109`, `gateway.yaml` |
| D4 | open | Telemetry is native: `telemetry.forward_to` sends OTLP/HTTP metrics (token counts, model, user identity, latency) by default, logs/traces opt-in. Identity attributes `user.id`, `user.email`, `user.groups`. url must be https. Gateway does not buffer or retry. Needs a collector (e.g. ADOT) reachable from the gateway. Logs and traces can carry Bash commands and file paths, so privacy review. Resolves C2. | C2, C6 |
| D5 | open | Prompt content: the docs read so far do not say whether prompts are logged. Overview reportedly says the gateway does not log prompt content (unconfirmed). Bedrock model invocation logging (C3) remains the only known prompt-capture route, and it only identifies the role. | C3 |
| D6 | open | Per-developer AWS cost attribution: upstream `assume_role` with `session_name: email` or `sub`, so Bedrock/CloudTrail see the developer in the role session name. This would fix the attribution gap for CloudTrail too. Doc: claude-apps-gateway-on-aws.md#cost-attribution (not yet fetched). Better than C4 for per-user. | C4, B1 (pattern only) |
| D7 | open | Spend figures are the gateway's own USD estimate, not the provider invoice. The `pricing:` block (multiplier, overrides) can correct them. Reconcile against Bedrock cost reports. `enforcement.fail_closed_on_error` defaults to false (fails open on a Postgres outage). | C1, dashboard |
| D8 | open | Console limitation: the Audit page reads only `/spend_limits/audit`. Other gateway audit events (D2) are only in CloudWatch. Consider a CloudWatch Logs Insights query or a console page for them. | B3, B7 |
| D9 | open | To fetch: monitoring-usage.md (telemetry event and metric names), claude-apps-gateway-on-aws.md (cost attribution), and the unread tail of the config reference. | D4, D6 |

## E. Verified findings (second docs pass: monitoring-usage, gateway-on-aws, config reference 40k-end; read verbatim)

Still unread: config reference chars 0-40k, deploy page `#logs` (audit event schema), Bedrock monitoring guidance repo. Not documented: how session_name appears in cost allocation tags or CloudTrail.

| # | Status | Item | Affects |
|---|---|---|---|
| E1 | open | Per-developer AWS attribution is real: add `assume_role: {role_arn, session_name: email|sub, external_id?}` to the bedrock upstream (gateway v2.1.281+). Bedrock calls then appear as `assumed-role/<role>/<email>`, so CloudTrail and Bedrock invocation logs identify the developer. Gateway task role needs only `sts:AssumeRole`; a NEW role holds `bedrock:InvokeModel`, `InvokeModelWithResponseStream`, `CountTokens` (+`ApplyGuardrail`), plus application-inference-profile access (docs/06). Trust policy names the task role. STS reachable via NAT (exists) or an STS endpoint. No fallback to the task role if STS fails. One STS call per developer per hour per replica. CountTokens for abandoned requests is attributed to the shared `claude-apps-gateway` session. Spend by principal needs IAM principal cost allocation (billing export), not documented in detail. Revises C3/C4/D6. | `cdk/lib/gateway-stack.ts` (role split, currently task role holds Bedrock), `gateway.yaml` upstreams, `docs/06` |
| E2 | open | Telemetry metrics (relayed by gateway to OTLP): `claude_code.token.usage` (type, model), `claude_code.cost.usage` (USD, model), `session.count`, `lines_of_code.count`, `active_time.total`, `code_edit_tool.decision`, commit/PR counts. Standard attributes include `user.id` (= IdP subject for gateway sessions), `user.email`, `user.groups`, `identity.source: gateway-oidc`. Events: `api_request` (model, cost, tokens, durations, request_id), `api_error`, `tool_result`, `tool_decision`, `user_prompt`, `auth`, etc. This is the per-user model usage source. Client-reported, cost described as approximate; the gateway's spend meter stays authoritative. | C2, D4 |
| E3 | open | Prompt privacy defaults are safe: prompt text is not collected (only `prompt_length`), responses redacted, tool inputs not logged. Gateway-pushed env vars are only six (telemetry on, exporters, endpoint, protocol), so prompts are NOT captured unless a managed policy `env` sets `OTEL_LOG_USER_PROMPTS`, `OTEL_LOG_ASSISTANT_RESPONSES`, `OTEL_LOG_TOOL_DETAILS`, or `OTEL_LOG_RAW_API_BODIES` (entire conversation). Do not enable without the C6 decision. Logs/traces forwarding (`logs: true`) can carry Bash commands and file paths. | C3, C6 |
| E4 | open | Telemetry setup for this repo: needs an https OTLP collector (e.g. ADOT) reachable from the gateway private subnets, `telemetry.forward_to` url/headers, optional `telemetry.resource_attributes` (v2.1.281+, e.g. environment label). Gateway does not buffer or retry, so drops are silent apart from a warning. Does the gateway's `listen.public_url` get set correctly (the url-fixer Lambda)? Needed for the push to work. | new CDK collector service, `gateway.yaml`, `gateway-url-fixer.ts` |
| E5 | open | Log retention: AWS page recommends 90 days for the gateway log group aligned to audit policy (repo: 2 weeks). Logs Insights queries and metric-filter alarms on audit events (`auth.denied`, `access.denied`, `admin.denied`, `spend.blocked`) are the documented way to monitor. Container Insights on ECS is optional. | D3, B6, `cdk/lib/gateway-stack.ts:109` |
| E6 | open | Entra on AWS page confirmed: set issuer to the v2.0 URL, drop `userinfo_fallback` and the `groups` scope, match `managed.policies` on group GUIDs or use `oidc.groups_claim: roles` for App Roles. Our gateway.yaml currently has `userinfo_fallback: true` and the `groups` scope, both to remove for Entra. | A2, A3, D1 |
| E7 | open | `managed.policies` catch-all: docs warn that without a `match: {}` policy unmatched developers get every model. The repo has one (good). If team policies are added, the dual-team policy must be listed first. | gateway.yaml managed block |
| E8 | open | Per-team cost option confirmed: one application inference profile per team and model, tagged, tag activated as a cost allocation tag, pinned per group in `managed.policies` with `enforceAvailableModels: true`. Group-level only. | C4 |
| E9 | open | Optional: `guardrail_trace: true` (v2.1.314+) emits `guardrail.trace` audit events (sub, email, action, filters; no matched text) if a Bedrock guardrail is added. | future |

## F. Design decisions and corrections (discussion)

| # | Status | Item | Affects |
|---|---|---|---|
| F1 | open | CORRECTION: CloudTrail is not a store for prompts/conversations. Per the Bedrock CloudTrail doc, InvokeModel/InvokeModelWithResponseStream/Converse/ConverseStream are logged as management events (on by default); streaming adds an `AwsServiceEvent` with input/output token counts and model; none of the doc's examples or field lists include prompt or response text (my understanding is request bodies are not recorded; not stated explicitly in the doc). Use CloudTrail for who/when/which model/tokens, with KMS SSE and log file validation. Count invocations with `eventType = AwsApiCall` only. | C3, E1 |
| F2 | open | If the org requires full prompts/conversations: Bedrock model invocation logging (CloudWatch Logs and/or S3) is the purpose-built store. Encrypt with a CMK, restrict access with IAM/key policy, set retention, S3 Object Lock if immutability is needed. With E1 (`assume_role` session_name=email) the log entries should identify the developer through the assumed-role identity (verify in the log entry format). Alternative: `OTEL_LOG_USER_PROMPTS` via managed policy sends prompts to the collector, a second copy of sensitive data, so prefer one store. Gated on C6 sign-off. | C3, C6, E3 |
| F3 | open | ADOT collector -> CloudWatch dashboard for FinOps and user/group reports using default-collected metrics (token.usage, cost.usage, session.count, active_time, lines_of_code) plus `api_request` events. Design caution: `user.email` as a metric dimension creates one custom metric per user/model/type (CloudWatch cost, dimension limits). Preferred: emit per-user data as EMF/log events queried with Logs Insights, and keep group/model/environment as metric dimensions for dashboards. Check what `awsemf` exporter does with `user.groups` (list-valued). | E2, E4 |
| F4 | open | Decide the plan order. Suggested: (1) quick fixes A6, D3/E5, B1; (2) Entra A/E6; (3) E1 assume_role + CloudTrail/KMS; (4) E4/F3 ADOT + dashboard; (5) F2 prompt capture only if C6 approves. | planning |

## G. Platform findings from reading the CDK stacks (for the regulated-FS target)

| # | Status | Item | Where |
|---|---|---|---|
| G1 | done | Gateway pinned to 2.1.353. Local verification covered the signed/checksummed image, fresh-database boot, migration 6→8 upgrade from 2.1.204, and rollback with the newer migration rows. The AWS deployment smoke test passed; Okta/Entra sign-in, CLI inference, and admin API checks are deferred until an IdP is available. | `gateway/Dockerfile` `CLAUDE_CODE_VERSION` |
| G2 | open | Admin console on public subnets (internet-facing ALB); build machine in a public subnet with public IP. Conflicts with "nothing public except VPN". | `admin-console-stack.ts`, `bin/app.ts`, `build-machine-stack.ts:107` |
| G3 | open | Client VPN uses one shared client cert/key (10-year CA) in the `.ovpn` profile: no per-user identity, connection logging disabled, authorization rule = whole VPC CIDR for everyone. | `vpn-stack.ts`, `lambda/vpn-cert-generator.ts` |
| G4 | open | Static admin credential `admin.write_keys: cli-verification` stays active, audits as `admin-key:cli-verification`. | `gateway.yaml`, `secrets-stack.ts` |
| G5 | open | Aurora: deletionProtection false, RemovalPolicy.DESTROY, min capacity 0 (auto-pause), AWS-managed encryption, no explicit backup retention. | `database-stack.ts` |
| G6 | open | All log groups 2-week retention, RemovalPolicy.DESTROY, no CMK. | `gateway-stack.ts:109`, `admin-console-stack.ts:134` |
| G7 | open | Gateway minimum 1 task (single AZ at rest), health check `/healthz` (doesn't check store). | `gateway-stack.ts` scalingTarget |
| G8 | open | IAM only allows `us.anthropic.*` profiles: data-residency decision needed. | `gateway-stack.ts` taskRole |
| G9 | open | No VPC endpoints for sts/logs/ecr/kms/ssm/ecs/bedrock control plane; only bedrock-runtime and secretsmanager. | `network-stack.ts` |
| G10 | open | OIDC client secret passed via CDK context (plaintext in cdk.context.json and template). | `bin/app.ts` |
| G11 | open | `gateway.yaml` list/boolean settings can't come from `${VAR}`; IdP profile switching needs the entrypoint `sed` pattern. | `gateway/entrypoint.sh` |
| G12 | done | Added `cdk/test/` with one snapshot-free Jest assertion test per stack (34 tests), plus cdk-nag `AwsSolutions` and `NIST.800.53.R5` packs on synth. Current findings are acknowledged with reasons in `cdk/lib/compliance.ts`. | `cdk/test/`, `cdk/lib/compliance.ts` |
| G13 | open | App-owned custom-resource Lambdas now run on Node.js 26; CDK provider-framework Lambdas remain CDK-selected (Node.js 24 at current synth). Remaining hardening: Lambda VPC/DLQ/concurrency, VPC flow logs and default-SG lockdown, builder EBS encryption/monitoring, Secrets Manager rotation, RDS enhanced monitoring/AWS Backup/IAM auth. Each acknowledgment in `compliance.ts` records the reason and its finding. | `cdk/lib/compliance.ts`, all stacks |
| G14 | open | CloudFormation's bundled validation rules in aws-cdk-lib 2.279.0 do not recognize Aurora PostgreSQL 16.16; E9006 is acknowledged in `compliance.ts`. Remove when the CDK/CloudFormation rule set includes 16.16. | `cdk/lib/compliance.ts`, `cdk/lib/database-stack.ts` |

Plan: see [PLAN.md](PLAN.md).

## Decisions recorded (2026-12-13)

- Data residency: `eu.anthropic.*` inference profiles only, EU home region (customers are in the EU). Revises G8.
- Connectivity: Client VPN removed. Site-to-Site VPN for dev/test and for customers who choose it; Transit Gateway / Direct Connect for others; selectable by context. Supersedes G3.
- All other plan recommendations accepted (Q1, Q2, Q4, Q5, Q6, Q8, Q9 in PLAN.md).

## H. Future (not scheduled)

| # | Status | Item | Where |
|---|---|---|---|
| H1 | deferred | Anthropic server-side tools are not available when using the gateway. Track as a future task; leave alone for now. | PLAN.md "Future" F-1 |
