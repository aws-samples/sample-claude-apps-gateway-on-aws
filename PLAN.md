# Implementation plan: regulated-FS deployment of the Claude apps gateway

Source: findings in [TASKLOG.md](TASKLOG.md) (A–F, G) plus a read of the CDK stacks. Status: **in progress; 0.1 done; 0.2 done (AWS deployment smoke test passed; Okta/Entra authentication and inference checks deferred); 0.3 done (keys created; service attachment comes in the later steps).**

## Target and constraints

| Requirement | Design consequence |
|---|---|
| Regulated financial services organization | Customer-managed KMS keys, per-user attribution everywhere, immutable-capable audit storage, cdk-nag compliance checks, no shared credentials. |
| Not DORA-critical; developers have other coding agents | Single region, multi-AZ where it's cheap (ECS tasks, Aurora storage). No cross-region DR. Short outages acceptable; data loss and exposure are not. |
| Nothing reachable from the public Internet except the VPN endpoint | Admin console moves to private subnets. Build machine moves to private subnets. Public subnets host only the NAT gateway. Client VPN is removed. Private connectivity is pluggable: Site-to-Site VPN (used for dev/test and by some customers) or Transit Gateway / Direct Connect (other customers). The only public endpoints are the AWS-managed S2S VPN tunnel endpoints. |
| EU customers: data residency | Bedrock only through `eu.anthropic.*` cross-region inference profiles, in an EU home region. IAM denies non-EU profiles and non-EU foundation-model ARNs. All logs, metrics and buckets stay in the home region. |
| 250–300 users | Gateway minimum 2 tasks across 2 AZs. Aurora does not pause to zero. Telemetry metric dimensions kept low-cardinality. |
| OTEL data kept by default ≥ 1 year | OTEL events: CloudWatch Logs, 400-day retention. OTEL metrics: CloudWatch keeps 1-hour data for 455 days (fixed by CloudWatch, not configurable). |
| Bedrock invocation logs kept 90 days | Bedrock model invocation logging to S3 (and optionally CloudWatch Logs), KMS, expire at 90 days. |
| Use ADOT and CloudWatch | ADOT collector on ECS in private subnets. EMF for metrics, CloudWatch Logs for events. CloudWatch dashboards and Logs Insights for FinOps reports. |

## Decisions (resolved)

| # | Decision | Resolution | Affects |
|---|---|---|---|
| Q1 | Entra only, or keep Okta too? | Keep both behind an `idpProfile` context switch. Entra is the primary target. | A2 |
| Q2 | Entra groups or App Roles? | App Roles (`oidc.groups_claim: roles`). | A1, A3 |
| Q3 | Data residency | **`eu.anthropic.*` profiles in an EU home region.** | 0.14, C1 |
| Q4 | Who may read invocation logs (full prompts)? | Separate `prompt-data` KMS key, readable only by a break-glass investigator role. Every decrypt is logged and alarmed. | C13–C16 |
| Q5 | Audit retention beyond 1 year | 400 days hot in CloudWatch, plus an S3 archive with Object Lock. The period is a context value (`auditArchiveYears`, default 7) that each customer sets to their own records policy. | B7 |
| Q6 | Existing organization CloudTrail? | Use the customer's organization trail when present (`createTrail=false`). Create one only when absent (dev/test default `true`). | C4 |
| Q7 | Private connectivity | **Site-to-Site VPN** for dev/test and for customers who choose it. **Transit Gateway / Direct Connect** for the others. A `connectivity` context switch selects it. Client VPN is removed. | 0.6 |
| Q8 | Spend enforcement on database outage | Fail open (gateway default). | 0.9 |
| Q9 | Egress filtering | Optional, off by default (`egressFirewall=true` to enable). | 0.8 |

## How to read the steps

- **Step IDs:** each step is small enough to land and verify on its own. IDs are prefixed by section (`0.x`, `A.x`, `B.x`, `C.x`, `V.x`).
- **Verify lines:** **Verify** says how to prove the step worked. CDK assertion tests (`cdk/test/*.test.ts`, Jest is already configured but has no tests) are the default check for infrastructure steps.
- **Tasklog references:** given in brackets, e.g. [A6].

---

## Section 0: Platform baseline (prerequisite for everything else)

These steps come from the regulatory target rather than from a tasklog category, but the later sections depend on them.

**0.1 Add a test harness and compliance checks.**
- **Status:** done. 28 tests across 7 stacks; cdk-nag baseline acknowledged in `cdk/lib/compliance.ts`.
- **Change:** add `cdk/test/` with a Jest snapshot-free assertion test per stack.
- **Change:** add `cdk-nag` with the `AwsSolutions` and `NIST.800.53.R5` packs, run on `cdk synth`, with documented suppressions only.
- **Verify:** `npm test` passes, and `npx cdk synth` reports nag findings as a list we triage once.
- **Why first:** every later step adds an assertion here.

**0.2a Bump the gateway version.**
- **Status:** done; IdP-dependent checks deferred. The 2.1.353 image built with both cryptographic checks, booted against a fresh database, upgraded an existing database from migrations 6 to 8, and rolled back to 2.1.204 on the migrated database. A 2026-12-23 AWS smoke test deployed all seven stacks in `us-east-1` with placeholder OIDC values, confirmed gateway boot/migrations and healthy ECS targets, and was then torn down. Okta/Entra device-flow sign-in, CLI inference, admin-console sign-in, and admin API checks are deferred until an IdP is available.
- **Change:** set `CLAUDE_CODE_VERSION` in `gateway/Dockerfile` from 2.1.204 to the current exact release (2.1.353 at planning time on 2026-12-20; recheck `https://downloads.claude.ai/claude-code-releases/latest` when implementing). Minimum remains 2.1.319. Keep the Dockerfile pin exact, never `latest`.
- **Change:** review the [Claude Code changelog](https://code.claude.com/docs/en/changelog.md) for every release from 2.1.205 through the chosen pin, plus the current [gateway configuration reference](https://code.claude.com/docs/en/claude-apps-gateway-config.md) and [deployment/upgrade guide](https://code.claude.com/docs/en/claude-apps-gateway-deploy.md). Record relevant schema and upgrade changes in the PR. In particular, keep the Okta `oidc.scopes` list complete (it is a full override), keep `oidc.userinfo_fallback: true`, and keep policies under `cli`. Do not add newer version-gated keys in this step. Empty entries in `admin_groups` and policy matchers have failed boot since 2.1.232, so the existing non-empty values are part of the boot test.
- **Change:** ensure the new binary is actually rolled out. The build machine previously pushed mutable `:latest` tags and returned an unchanged image URI, which need not update the ECS service. Tag the gateway image with a source/build identifier (0.13 later moves this to digest deployment) so `gatewayImageUri` changes when the binary changes.
- **Verify:** build through the existing x86_64 build-machine path (or an x86_64 Linux Docker host), preserving the GPG fingerprint and manifest-SHA256 checks. `claude --version` reports the chosen pin.
- **Verify:** start against the dev database and existing config. `claude gateway --config /tmp/gateway-resolved.yaml` accepts the YAML, migrations finish, and both `/healthz` (liveness) and `/readyz` (store-aware readiness) return 200. Confirm ECS replaced the old tasks and the running task uses the new image.
- **Verify:** an existing Okta device-flow sign-in still works for a normal user and an admin. A CLI inference call, admin-console sign-in, and an admin API call using the admin's gateway token still succeed. Logs show no config validation errors or crash loop.
- **Change:** update the pin in `.kiro/steering/tech.md`, and update `docs/02-deploy.md` and `docs/03-verify.md` so post-deploy checks cover both `/healthz` (liveness) and `/readyz` (store-aware readiness) without changing the ECS probe path; that change belongs to 0.10.
- **Rollback:** snapshot Aurora before the first boot on the new pin because the gateway self-migrates at startup. Migrations are append-only and the old binary ignores newer migration rows, but rollback revalidates `gateway.yaml` with the older schema; roll back the image pin and tag without adding any newer config key.
- **Unblocks:** `assume_role` (2.1.281), `resource_attributes` (2.1.281), `private_key_jwt` (2.1.284), `upstream_request_id` (2.1.295), JSON log format (2.1.319).

**0.2b Move the Node.js toolchain and app-owned Lambda runtimes to 26** [G13].
- **Status:** done. Node.js 26.15.1, CDK 2.279.0 and CLI 2.1151.0 pass `npm ci`, 36 tests, `npx tsc --noEmit`, and synth/cdk-nag. The 2026-12-23 AWS smoke test deployed every changed path and confirmed all six app-owned Lambdas run on `nodejs26.x`; CDK provider-framework functions remain on `nodejs24.x`. The smoke test also caught and fixed the `https://https://` URL construction bug, with regression tests added. IdP-dependent checks are deferred with 0.2a.
- **Why:** Node.js 20 is already EOL and Node.js 22 reaches EOL on 2027-04-30. Node.js 26 is LTS through 2029-04-30, and Lambda supports `nodejs26.x` on Amazon Linux 2023. Keep the developer toolchain, type definitions and deployed custom-resource runtimes on the same major so tests exercise the production runtime.
- **Change:** declare Node.js 26 for local/CDK work in `cdk/package.json` using `devEngines.runtime` with `onFail: error` (not advisory `engines` alone), and add `cdk/.nvmrc` containing `26`. Update `docs/01-prerequisites.md` and `.kiro/steering/tech.md`. Replace `@types/node` 22.10.5 with the current exact 26.x patch (26.6.12 at planning time) and regenerate `package-lock.json` under Node.js 26.
- **Change:** upgrade `aws-cdk-lib` and the CDK CLI from their current pins. `aws-cdk-lib` 2.261.0 has no `Runtime.NODEJS_26_X`; 2.277.0 is the first checked release that exposes it (2.279.0 and CLI 2.1151.0 are current at planning time). Pin the chosen pair, review the upgrade diff, and regenerate the lockfile rather than mixing an old library with a new CLI.
- **Change:** set `lambda.Runtime.NODEJS_26_X` on the six app-owned Lambdas: the database URL combiner, image builder, gateway URL fixer, admin-console URL fixer, VPN certificate generator and VPN profile assembler. Update the runtime wording in `cdk/lib/compliance.ts`.
- **Scope note:** CDK's `customResources.Provider` creates its own framework Lambda using CDK's `determineLatestNodeRuntime`; in 2.279.0 its fallback is Node.js 24, with regional CDK data able to select a different value. Inspect the synthesized/deployed runtime rather than claiming that CDK-managed function is on 26. If all functions, including provider-framework functions, must be on 26, resolve a supported CDK override as part of this step or record an explicit exception.
- **Test:** extend the stack assertions to check `Runtime: nodejs26.x` on each app-owned function (filter by logical resource, since provider-framework functions share the stack). Under Node.js 26, run `npm ci`, `npm test`, `npx tsc --noEmit`, and `npx cdk synth` with placeholder context. Triage any CDK-upgrade or cdk-nag diff instead of adding suppressions.
- **Verify:** deploy to the dev account and exercise every changed path: database custom resource, image build, both URL fixers, and both VPN custom resources. Confirm each app-owned function runs on `nodejs26.x` and completes without runtime errors. Run the 0.2a gateway checks again if the two steps land together.
- **Why separate from 0.2a:** land this as its own change where possible, so a gateway regression and a CDK/runtime regression can be diagnosed independently.

**0.3 Create customer-managed KMS keys** (new `KeysStack`), with rotation on and RETAIN removal.
- **Status:** done. `KeysStack` creates the three keys with rotation and RETAIN and exposes their ARNs. The audit key's CloudWatch Logs grant is scoped to the gateway and console log-group ARNs, using the stable names in `log-group-names.ts`; 0.6c and C6 extend it to the tunnel and OTEL log groups. Consumers attach in 0.9, 0.12, 0.13, C4 and C13.

| Key | Encrypts | Who can decrypt |
|---|---|---|
| `platform` | Aurora, Secrets Manager, ECR | Service roles |
| `audit` | Gateway, console, VPN tunnel and OTEL log groups; CloudTrail if created here | Log readers, FinOps |
| `prompt-data` | Bedrock invocation logs only | Bedrock delivery role and the investigator role [Q4] |

- **Verify:** assertion tests check key rotation, key policies grant `logs.<region>.amazonaws.com` only on the intended log-group ARNs, and `prompt-data` has no `kms:Decrypt` grant for the admin console or gateway roles.

**0.4 Move the admin console to private subnets.**
- **Change:** add a dedicated private subnet pair for the console, separate from the gateway's, so network rules can treat it differently.
- **Change:** pass those subnets to `AdminConsoleStack`, so Express Mode provisions an internal ALB.
- **Change:** add an optional `adminSourceCidrs` context value. When set, only those on-premises ranges (e.g. an admin jump network) can reach the console's subnets, via a network ACL on the console subnets. App-level admin gating stays in place either way.
- **Change:** update comments, README and docs that describe the console as public.
- **Verify:** the console's ALB has scheme `internal`. From the Internet, its hostname fails to connect. From the on-premises side of the VPN, sign-in works. With `adminSourceCidrs` set, a host outside that range times out.

**0.5 Move the build machine to a private subnet.**
- **Change:** set `vpcSubnets: PRIVATE_WITH_EGRESS` in `build-machine-stack.ts`, with no public IP. It still reaches the release site through NAT, and SSM through NAT or endpoints.
- **Verify:** the instance has no public IP. The image build and push still succeeds.
- **Verify:** `aws ec2 describe-instances` during the build shows `PublicIpAddress` absent.

**0.6 Replace Client VPN with pluggable private connectivity** [Q7, G3].

Developer identity comes from Entra at the application layer (gateway OIDC). With site-level connectivity the network layer no longer identifies individuals, which is acceptable because every audit record is already per-user.

- **0.6a Remove Client VPN.**
  - **Change:** delete `VpnStack`, the `vpn-cert-generator` and `vpn-profile-assembler` Lambdas, the `.ovpn` secret and the generated CA, and their docs (`docs/02` §2.3).
  - **Verify:** `cdk synth` contains no `AWS::EC2::ClientVpnEndpoint` and no ACM imports. Existing deployments: the stack deletes cleanly, and ACM certificates are removed.
- **0.6b Add a `ConnectivityStack` with a `connectivity` context switch.**

  | Value | Creates | Used by |
  |---|---|---|
  | `s2s-vpn` (dev/test default) | Virtual private gateway attached to the VPC, customer gateway (`-c customerGatewayIp=…`, `-c customerGatewayAsn=…` or static routes), Site-to-Site VPN connection with 2 tunnels, route propagation into the private subnets' route tables | Dev/test, customers choosing S2S |
  | `tgw` | A VPC attachment to an existing Transit Gateway (`-c transitGatewayId=…`), and routes for `-c onPremCidrs=…` towards it. Direct Connect reaches the VPC through the customer's DX gateway on that TGW. | Customers with TGW/DX |
  | `none` | Nothing. The customer wires connectivity themselves. | Customers with their own landing-zone networking |

  - **Change:** `onPremCidrs` is required for `s2s-vpn` and `tgw`. It feeds the security-group and NACL rules in 0.6c.
  - **Verify:** an assertion test per mode checks the expected resources exist and the other modes' resources don't.
- **0.6c Hardening for S2S VPN.**
  - **Change:** IKEv2 only, AES-256-GCM / SHA-384 or stronger, DH groups ≥ 20, pre-shared keys generated into Secrets Manager (KMS `platform`), not printed in outputs.
  - **Change:** turn on Site-to-Site VPN tunnel logging to a KMS-encrypted log group with 400-day retention.
  - **Change:** CloudWatch alarms on `TunnelState` for each tunnel.
  - **Verify:** `aws ec2 describe-vpn-connections` shows the tunnel options. Tunnel logs appear when a tunnel renegotiates. Taking one tunnel down fires the alarm, and traffic continues over the other tunnel.
- **0.6d Ingress reachability gate (verify before building on it).**
  - **Open question 1:** Express Mode manages the ALB security groups. Check that they accept traffic from `onPremCidrs`, not only from the VPC CIDR. Client VPN NATs to VPC addresses, so the current setup never tested this. If they don't, find the supported way to add ingress rules (an extra security group in `networkConfiguration`, or a rule on the managed SG).
  - **Open question 2:** check that the Express Mode hostname (`*.ecs.<region>.on.aws`) resolves from on-premises DNS to the ALB's private IPs. If it doesn't, add a Route 53 Resolver inbound endpoint and document the conditional forwarder customers must configure.
  - **Verify:** from a host behind the dev/test customer gateway, `curl https://<gateway>/readyz` returns 200 and the CLI device-flow login completes.
- **0.6e Dev/test customer gateway.**
  - **Change:** document the dev/test far end (a router or a small strongSwan/libreswan host with a static public IP) and the sample configuration downloaded with `aws ec2 get-vpn-connection-device-sample-configuration`.
  - **Verify:** both tunnels show `UP`, and 0.6d passes from that site.

**0.7 Add VPC interface endpoints** for `sts`, `logs`, `ecr.api`, `ecr.dkr`, `kms`, `ssm`, `monitoring`, `ecs`, `bedrock` (control plane, used by the console's ListFoundationModels), plus an S3 gateway endpoint.
- **Verify:** NAT gateway bytes drop to roughly IdP traffic only. The gateway's STS calls (C1) resolve to endpoint private IPs: `nslookup sts.<region>.amazonaws.com` from a task resolves to a private IP.

**0.8 Egress filtering (optional)** [Q9].
- **Change:** add AWS Network Firewall with a domain allowlist: the IdP hosts (`login.microsoftonline.com` and related), and the Claude release site for the build machine only.
- **Verify:** `curl https://example.com` from a gateway task fails. Sign-in still works.

**0.9 Harden the database.**

| Setting | Value |
|---|---|
| `deletionProtection` | `true` |
| `removalPolicy` | `SNAPSHOT` |
| Storage encryption | `platform` CMK |
| Backup retention | 14–35 days |
| `serverlessV2MinCapacity` | 0.5 (no auto-pause cold starts at 9am for 300 users) |
| Maximum capacity | 4 ACU, kept |
| Log exports | Postgres logs to CloudWatch |

- **Changes in `gateway.yaml`:**
  - `admin.audit_retention_days` set to ≥ 400 [Q5].
  - `spend_retention_months: 13` kept.
  - `identity_retention_days` set per the privacy decision.
  - `enforcement.fail_closed_on_error` set per Q8.
- **Optional:** add a reader instance for faster failover.
- **Verify:** assertion tests check these settings. `aws rds describe-db-clusters` shows `DeletionProtection: true` and the KMS key ARN.

**0.10 Size the gateway for 250–300 users.**
- **Change:** minimum 2 tasks and maximum 4, spread across both AZs.
- **Change:** health check on `/readyz` instead of `/healthz`; `/readyz` also checks the store.
- **Verify:** two running tasks in different AZs. Stopping one task causes no failed requests for a connected CLI.
- **Load test:** run in a **non-production** copy (the docs say never to enable `load_test_mode` on a live gateway) with about 100 concurrent streaming sessions. Check CPU stays below the 60% scale target.

**0.11 Stop passing the OIDC secret through CDK context.**
- **Change:** take a pre-created Secrets Manager ARN (`-c oidcClientSecretArn=…`) instead of `-c oidcClientSecret=`. The current method writes plaintext to `cdk.context.json` and the template.
- **Superseded by:** A5 (certificate auth) if it's adopted.
- **Verify:** `grep` of `cdk.out/` and `cdk.context.json` finds no secret value.

**0.12 Retention and removal policies on every log group.**
- **Change:** set `RETAIN` and the `audit` KMS key everywhere. The gateway log group is especially important, because it holds the audit events.

| Log group | Retention |
|---|---|
| Gateway (holds audit events) | 400 days |
| Admin console | 400 days |
| S2S VPN tunnel logs | 400 days |
| Lambda log groups | 90 days |

- **Verify:** `aws logs describe-log-groups --query 'logGroups[].[logGroupName,retentionInDays,kmsKeyId]'` shows no `null` retention or key on our groups.

**0.13 Harden ECR.**
- **Change:** turn on scan-on-push and immutable tags.
- **Change:** deploy the gateway and console by image **digest**, not tag.
- **Verify:** the task definitions reference `@sha256:`.

**0.14 EU data residency** [Q3, G8].
- **Change:** make the home region an EU region (context `-c region=eu-central-1` or similar; deploy fails fast if the region isn't `eu-*`).
- **Change:** in `gateway-stack.ts`, restrict Bedrock permissions (on the role from C1) to:
  - `arn:aws:bedrock:<home-region>:<account>:inference-profile/eu.anthropic.*`
  - `arn:aws:bedrock:eu-*::foundation-model/anthropic.*`
  - `arn:aws:bedrock:<home-region>:<account>:application-inference-profile/*`
- **Change:** add an explicit `Deny` for `inference-profile/us.*`, `inference-profile/apac.*`, `inference-profile/global.*` and non-EU foundation-model ARNs, so a later edit can't silently widen it.
- **Gate:** the `gateway.yaml` comment says `auto_include_builtin_models` routes to `us.anthropic.*` by default. Check whether the gateway picks the `eu.` prefix from the upstream region. If it doesn't, replace auto-inclusion with explicit `models:` entries whose `upstream_model.bedrock` is the `eu.anthropic.*` profile ID, and update the console's catalog code (`gateway_models.py`) to match.
- **Change:** check which Claude models have `eu.` profiles in the chosen region; newer models can arrive later in EU. Set the default `AVAILABLE_MODELS_RAW` to that set.
- **Change:** replace `us-east-2` defaults in `admin-console/app/config.py` and the `us.` references in `docs/06-custom-inference-profile.md`.
- **Verify:**
  - An assertion test shows no `us.`/`global.` ARNs in any Allow statement.
  - Each enabled model answers a CLI request.
  - CloudTrail stream-completion events (`eventType = AwsServiceEvent`) show `serviceEventDetails.AdditionalEventData.additionalEntries.inferenceRegion` in `eu-*` for every request over a test day. Keep this as a standing Logs Insights check on the dashboard (C10).
  - All log groups, buckets and the collector are in the home region (V3 script).

---

## Section A: Entra ID authentication

**A1 Register the Entra app** (portal or Graph; documented, not automated).
- **Platform and redirect:** Web platform. Redirect URI `https://<gateway-endpoint>/oauth/callback`. The Express Mode hostname is only known after the first deploy, so keep the placeholder flow from `docs/01`.
- **Tokens:** v2.0 tokens. Optional claim `email`.
- **Roles and groups** [Q2]:
  - Define App Roles `Claude.User` and `Claude.Admin`, and assign them to Entra groups.
  - If using groups instead, restrict the groups claim to "Groups assigned to the application" to avoid overage.
- **Verify:** sign in to the app's test page. The decoded id_token from the v2.0 endpoint has `iss = https://login.microsoftonline.com/<tenant>/v2.0`, plus `email` and `roles` (or group GUIDs).

**A2 Make IdP settings configurable** [A2, A3, E6, Q1].
- **Problem:** `scopes` is a list and `userinfo_fallback` a boolean. The gateway's `${VAR}` expansion fills scalar strings only, the same limitation as `AVAILABLE_MODELS_RAW`.
- **Change:** extend `gateway/entrypoint.sh` to substitute `OIDC_SCOPES_RAW` and `OIDC_USERINFO_FALLBACK_RAW` (and validate them), like the existing model list.
- **Change:** add CDK context `idpProfile=entra|okta`, which sets them:

| Profile | Scopes | `userinfo_fallback` | `groups_claim` |
|---|---|---|---|
| Entra | `[openid, profile, email, offline_access]` | `false` | `roles` (or `groups`) |
| Okta | Today's values | Today's values | Today's values |

- **Verify:** a unit test of the entrypoint (sh plus a fixture YAML) renders both profiles. The gateway boots with each. The Entra sign-in has no `invalid_scope` error.

**A3 Admin group: a neutral name and no hardcoding** [A4, A6, A7].
- **Change:** rename `adminOktaGroupName` to `adminGroup` and `ADMIN_OKTA_GROUP_NAME` to `ADMIN_GROUP` across `bin/app.ts`, `gateway-stack.ts` and `gateway.yaml`. Keep the old context key as a deprecated alias for one release.
- **Change:** pass `ADMIN_GROUP` to the console container as well.
- **Change:** have `auth.py` read it from `config.py` instead of the hardcoded `"claude-gateway-admins"`.
- **Verify:**
  - A pytest for `SignedInAdmin.is_admin`, with a configured value like `Claude.Admin` or a GUID.
  - End to end: a user with `Claude.Admin` sees the console pages, and a `Claude.User` user gets `/not-authorized`.
  - Check the gateway maps `groups_claim: roles` into the session JWT's `groups` claim that the console reads. If it doesn't, the console must read the claim the gateway actually issues; see the verification gate in A8.

**A4 Restrict who can sign in.**
- **Change:** set `oidc.allowed_groups: [Claude.User, Claude.Admin]` and `allowed_email_domains: [<corp domain>]`.
- **Change:** turn on `rate_limits` defaults explicitly in the config, for visibility.
- **Verify:** a tenant user without either role gets `auth.denied` in the gateway log, and the sign-in fails.

**A5 Certificate client auth instead of a client secret** (recommended for FS; optional).
- **Change:** set `token_endpoint_auth_method: private_key_jwt` with `client_assertion.private_key_pem` and `certificate_pem`, supplied from Secrets Manager. Upload the certificate to the Entra app, and remove the client secret.
- **Verify:** sign-in works with no client secret configured in Entra. The gateway refuses to boot if both are set (documented behavior).
- **Gate:** confirm how the PEM is supplied. The docs show `${file:…}`. On ECS that means an injected env var written to a file by the entrypoint, or env-var expansion if supported.

**A6 Policies keyed on Entra roles or GUIDs.**
- **Change:** update `managed.policies` matches to the Entra role values. Keep the `match: {}` catch-all last [E7].
- **Verify:** a user in each policy receives the expected `availableModels`, shown by `/status` in the CLI.

**A7 Documentation** [A8].
- **Change:** add an Entra section to `docs/01-prerequisites.md`, covering the app registration, App Roles, the overage note and the redirect-URI two-step.
- **Change:** generalize "Okta" wording in the README, `docs/02`, `docs/04` and the code comments.
- **Verify:** a colleague follows the docs on a fresh account without help.

**A8 End-to-end verification against Entra** [A9].

| Case | Expected result |
|---|---|
| Device-flow CLI login | Works |
| Admin console login | Works |
| Non-admin denied the console | Denied |
| Unassigned user denied sign-in | Denied |
| Token refresh after 1 hour | Works |
| Session expiry at `ttl_hours` | Session ends |

- **Also check:** the gateway's `session.mint` event shows the Entra `sub` and `email`.
- **Record results:** in `docs/03-verify.md`.

---

## Section B: Admin audit

**B1 Structured audit logging in the console** [B1, B6].
- **Change:** add a JSON logger (stdout, so it reaches the console log group with 400-day retention from 0.12). Each event has `evt`, `ts`, `sub`, `email`, `client_ip` (from `X-Forwarded-For`) and `result`.
- **Events:** `console.signin`, `console.signout`, `console.denied`, `console.limit.create`, `console.limit.delete`, `console.models.apply` (with `before[]`, `after[]`, `added[]`, `removed[]`).
- **Verify:** pytest checks each route emits exactly one event with the required fields. After a real model change, a Logs Insights query `filter evt="console.models.apply"` returns the admin's email and the model diff.

**B2 Server-side admin check before model changes** [B5].
- **Change:** before `apply_model_selection`, call a cheap gateway admin endpoint with the admin's bearer token, such as `GET /v1/organizations/spend_limits?limit=1`.
- **Why:** the gateway verifies the signature and the admin group, so a forged or expired session cookie can't change the organization's model access.
- **Verify:** a pytest with a mocked 401 or 403 from the gateway checks no ECS call is made. Manually, a session with a tampered `groups` claim cannot apply.

**B3 Alarms on admin actions.**
- **Change:** add metric filters and alarms, via SNS to the security team's channel, on:
  - `console.models.apply`
  - gateway `admin.limit.upsert` and `admin.limit.delete`
  - `admin.denied`
  - `auth.denied` above a threshold
- **Verify:** a test action triggers the alarm within 5 minutes.

**B4 Remove the static admin key** [new: G4].
- **Change:** `admin.write_keys` holds `cli-verification`, a shared credential that audits as `admin-key:cli-verification`. Remove it, or replace it with `read_keys` only, and drop `GATEWAY_ADMIN_WRITE_KEY` from the stack.
- **Verify:** `POST /v1/organizations/spend_limits` with the old key returns 401, and an `admin.denied` event is logged.

**B5 Audit page improvements** [B3, B7, D8].
- **Change:** paginate `/spend/audit` with the gateway's page parameters, and add CSV export.
- **Change:** add a second tab, "Console and access events". It runs a fixed Logs Insights query over the gateway and console log groups for the last 30 days.
- **IAM:** `logs:StartQuery` and `logs:GetQueryResults` on those two log groups only.
- **Verify:** more than 100 entries page correctly, and the export matches the API. The tab shows B1 events and gateway `session.mint` and `auth.denied` events.

**B6 Clean up error handling** [B8].
- **Change:** map `GatewayModelsError` to fixed message codes in the redirect (`?error=catalog_unavailable`). Log the details server-side only.
- **Verify:** pytest asserts no exception text appears in the `Location` header.

**B7 Long-term audit archive** [B4, Q5].
- **Change:** add a CloudWatch Logs subscription or a scheduled export from the gateway, console and VPN tunnel log groups to an S3 bucket.
- **Bucket settings:** KMS `audit`, Object Lock in compliance mode for `auditArchiveYears` (default 7), versioning, no public access, and access logging.
- **Verify:** objects appear within 24 hours. Deleting an object version fails with `AccessDenied` due to Object Lock.

**B8 Update `docs/04-admin-console-guide.md`.**
- **Change:** replace the "model changes aren't audited" trade-off with the new behavior, and document where each audit record lives.

---

## Section C: Developer activity, telemetry and FinOps

### C-i: Per-developer AWS attribution (CloudTrail)

**C1 Split the gateway's IAM** [E1].
- **New role:** `GatewayBedrockUserRole`, trusted by the gateway task role. It gets `bedrock:InvokeModel`, `InvokeModelWithResponseStream`, `CountTokens`, and `ApplyGuardrail` if needed, on the EU-only resources and with the explicit denies from 0.14.
- **Task role:** keeps only `sts:AssumeRole` on that role.
- **`gateway.yaml`:** `upstreams[0].assume_role: {role_arn: ${BEDROCK_USER_ROLE_ARN}, session_name: email}`.
- **Verify:** an assertion test shows the task role has no `bedrock:*`. After one CLI request, CloudTrail `InvokeModel` (or `ConverseStream`) events show `userIdentity.arn = …:assumed-role/GatewayBedrockUserRole/<email>`.

**C2 Handle STS failure.**
- **Background:** the gateway doesn't fall back to its own credentials when STS fails.
- **Change:** alarm on `inference` events with upstream errors and on STS throttling.
- **Verify:** temporarily deny `sts:AssumeRole` in a test environment. The alarm fires, and the CLI gets a clean error rather than a hang.

**C3 Make sure every developer has the session-name claim.**
- **Background:** a developer whose token lacks `email` can't use the upstream.
- **Change:** use `session_name: email` with Entra's `email` optional claim. Otherwise use `sub`, which is harder to read but always present.
- **Verify:** a test user with no mailbox can still invoke models; if not, switch to `sub`.

**C4 CloudTrail** [F1, Q6].
- **Change:** if no organization trail exists, create one with management events, log file validation, the `audit` KMS key, an S3 bucket with Object Lock, and CloudWatch Logs delivery with 400-day retention.
- **Verify:** `aws cloudtrail get-trail-status` shows logging is on. `validate-logs` passes. Bedrock events are queryable.
- **Note:** count invocations with `eventType = AwsApiCall` only. Streaming adds an `AwsServiceEvent` that carries the token counts.

**C5 Per-principal cost in billing.**
- **Change:** turn on IAM principal data in the organization's CUR 2.0 / Data Exports, so Bedrock cost can be split by `assumed-role/…/<email>`.
- **Verify:** after 24–48 hours, the export contains Bedrock line items with the assumed-role session. The exact field name is still to be confirmed against AWS docs.

### C-ii: ADOT collector and CloudWatch (OTEL, ≥ 1 year)

**C6 Deploy the collector** [D4, E4].
- **Change:** add an `ObservabilityStack` with an ADOT collector on ECS Fargate in the gateway's private subnets, with 2 tasks.
- **Pipelines:** OTLP/HTTP receiver feeding:
  - **Metrics:** `awsemf` exporter.
  - **Logs:** `awscloudwatchlogs` exporter.
  - **Traces:** none.
- **Log groups:** created by CDK with KMS `audit` and **400-day** retention:
  - `/claude/otel/metrics-emf`
  - `/claude/otel/events`
- **TLS gate:** the gateway requires an `https://` forward URL.
  - **First choice:** ECS Express Mode, which gives an internal ALB with an AWS-managed certificate, like the gateway and console.
  - **Open question:** Express Mode health checks only hit the container port, and the OTLP receiver may not return 200 on GET.
  - **Fallback:** a standard Fargate service with an internal ALB and an ACM certificate for an organization-owned domain.
- **Verify:** `curl -X POST https://<collector>/v1/metrics` with a sample OTLP JSON payload from a gateway task returns 200. The test metric appears in CloudWatch.

**C7 Strip sensitive fields at the collector, regardless of client settings** [E3].
- **Why:** a developer could set `OTEL_LOG_USER_PROMPTS` or `OTEL_LOG_TOOL_DETAILS` on their own machine and push their prompts into the 1-year store.
- **Change:** add an `attributes` or `transform` processor that deletes these keys unless the organization explicitly opts in [Q4]: `prompt`, `prompt_text`, `response`, `tool_parameters`, `tool_input`, `bash_command`, `full_command`, `file_path`, `error`, `body`, `body_ref`.
- **Verify:** a CLI session with all `OTEL_LOG_*` flags set produces events whose stored copies have none of those fields. A Logs Insights `filter ispresent(prompt)` returns 0 rows.

**C8 Turn on gateway forwarding.**
- **Change:** add to `gateway.yaml`:
  ```yaml
  telemetry:
    forward_to:
      - url: ${OTEL_COLLECTOR_URL}
        metrics: true
        logs: true      # needed for per-request api_request events
        traces: false
    resource_attributes:
      deployment.environment: ${ENVIRONMENT}
  ```
  `logs: true` carries `api_request` and `tool_result` events. Their sensitive fields are removed by C7.
- **Verify:**
  - A developer CLI session shows `claude_code.session.count` and `claude_code.token.usage` in CloudWatch within 2 minutes.
  - `claude_code.api_request` events appear in `/claude/otel/events` with `user.email` and `user.id` equal to the Entra `sub`.
  - The gateway log has no `telemetry export failed` warnings. The gateway doesn't buffer, so any warnings mean data loss.

**C9 Keep metric cardinality under control** [F3].
- **Change:** set `awsemf` `metric_declarations` so CloudWatch **metrics** use only low-cardinality dimensions: `[model]`, `[model, type]`, `[deployment.environment]`.
- **Per-user data** (`user.email`, `user.id`, `session.id`) stays as fields in the EMF log, queried with Logs Insights. Otherwise 300 users × models × types becomes thousands of custom metrics.
- **Verify:** `aws cloudwatch list-metrics --namespace <ns>` stays below about 50 metrics after a day of real use. Logs Insights can still sum cost by `user.email`.
- **Open check:** how `user.groups` (a list) serializes in EMF output.

**C10 FinOps and usage dashboards.**
- **Change:** create a CloudWatch dashboard in CDK.

| Widget type | Content |
|---|---|
| Metric widgets | Organization cost and tokens by model (daily, 1-hour resolution, so 455 days visible); active sessions; active time |
| Logs Insights widgets | Top 25 users by cost (30 days); cost by group or role; cost by user × model; requests and errors by model; latency percentiles from `api_request.duration_ms` |
| Contributor Insights (optional) | Live top-N spenders, about $0.50 per rule per month |

- **Verify:** dashboard numbers for a test user match that user's `/usage` in the CLI, and match the gateway's `/spend_limits/effective` within about 5%. Telemetry cost is documented as approximate.

**C11 Reconciliation runbook** [D7].
- **Change:** document a monthly comparison of:
  1. gateway spend meter (what enforces caps),
  2. OTEL `cost.usage` (dashboards),
  3. Bedrock actual cost by principal (CUR, from C5).
- **Change:** tune the `pricing:` block in `gateway.yaml` if (1) drifts from (3).
- **Verify:** first month's three figures are recorded in the runbook with their deltas.

**C12 Team and cost-center attribution (optional)** [E8].
- **Background:** `user.groups` double-counts users in several groups.
- **Option 1:** FinOps maps `user.email` to a cost center from Entra (department attribute) in the report query.
- **Option 2:** use application inference profiles per team, pinned through `managed.policies`, with cost allocation tags.
- **Verify:** for the chosen option, a test user's spend appears under exactly one cost center.

### C-iii: Bedrock model invocation logging (90 days)

**C13 Invocation-log storage** [C3, F2, Q4].
- **Change:** create an S3 bucket with KMS `prompt-data`, a lifecycle rule to **expire at 90 days**, versioning, Object Lock in governance mode for 90 days if the organization wants tamper-resistance, access logging, no public access, and a bucket policy limited to the Bedrock service with `aws:SourceAccount` and `aws:SourceArn` conditions.
- **Optional:** a CloudWatch Logs destination with KMS `prompt-data` and 90-day retention, plus the S3 large-data bucket.
- **Cost note:** Claude Code requests carry large contexts. Rough estimate: 300 users × ~1,000 requests a day × ~100 KB ≈ 30 GB a day. CloudWatch ingestion at about $0.50/GB would cost several hundred dollars a month; S3 costs much less. Recommendation: **S3 as primary**, with Athena for search.
- **Verify:** assertion tests check the lifecycle rule (90 days), the KMS key and the bucket policy conditions.

**C14 Turn on account-level invocation logging.**
- **Change:** `PutModelInvocationLoggingConfiguration` via `AwsCustomResource`. This is a per-account, per-region setting, so check first for an existing organization-managed configuration, which this would overwrite. Text delivery on; image and embedding delivery per Q4.
- **Verify:** `aws bedrock get-model-invocation-logging-configuration` shows the bucket. After a CLI request, an object appears whose `identity.arn` shows `assumed-role/GatewayBedrockUserRole/<email>` (depends on C1), so prompts can be attributed per user.

**C15 Investigator access.**
- **Change:** create an `InvocationLogInvestigator` role, the only principal with `kms:Decrypt` on `prompt-data` and `s3:GetObject` on the bucket. Require MFA or an approval workflow per Q4.
- **Change:** add an Athena table and workgroup with encrypted results.
- **Change:** alarm on any `kms:Decrypt` for `prompt-data` (CloudTrail metric filter).
- **Verify:** the gateway, console and admin roles get `AccessDenied` on GetObject. The investigator role can query in Athena. The decrypt alarm fires on that query.

**C16 Privacy notice and documentation** [C6].
- **Change:** document what is collected and where: metrics, events with sensitive fields stripped, and full prompts only in invocation logs (90 days, investigator-only).
- **Change:** if required, add a notice through managed settings so developers are informed.
- **Verify:** compliance and privacy sign-off recorded.

---

## Section V: Final verification and handover

**V1 Clean-account deploy.** `cdk deploy --all` on a fresh account in an EU region with the Entra profile and `connectivity=s2s-vpn`. Every stack succeeds, there are no unsuppressed cdk-nag findings, and all tests pass. `cdk synth` also succeeds with `connectivity=tgw` and `none` (deploy-tested only where a TGW is available).

**V2 External exposure scan.**

| Check | Expected result |
|---|---|
| Public IPs (`aws ec2 describe-addresses` and ENIs with public IPs) | Only the NAT gateway |
| Load balancers | All `internal` |
| Internet-facing endpoints | Only the two AWS-managed S2S VPN tunnel endpoints (in `s2s-vpn` mode) |
| `nmap` of the gateway and console hostnames from outside | No open ports |

**V3 Retention evidence.**
- **Change:** a script lists every log group and bucket with its retention, KMS key and lifecycle, and compares them against the requirements table.
- **Change:** attach the output to the change record.

**V4 Audit trail walk-through.** Perform one of each action and find its record:

| Action | Where the record should be |
|---|---|
| Sign-in | Gateway `session.mint` |
| Denied sign-in | `auth.denied` |
| Spend-limit change | Gateway `admin_audit` and `admin.limit.upsert` |
| Model change | `console.models.apply` with diff |
| Inference | Gateway `inference`, OTEL `api_request`, CloudTrail `assumed-role/<email>`, invocation log object |

**V5 Failure drills.**

| Drill | Expected result |
|---|---|
| Stop one gateway task | No user impact |
| Reboot or fail over Aurora | Gateway recovers; spend enforcement behaves per Q8 |
| Collector down | Developers unaffected; gateway logs warnings |
| STS denied | Clean error and alarm |
| One S2S tunnel down | Traffic continues on the other tunnel; alarm fires |

**V6 Runbook.** Covers adding or removing users (Entra role assignment), rotating secrets and certificates, upgrading the gateway version, reading the dashboards, and handling an investigator request for invocation logs.

---

## Suggested order and dependencies

```
0.1 → 0.2a, 0.2b → 0.3 ─┬→ 0.14 (EU residency) → 0.9, 0.11, 0.12, 0.13
                 ├→ 0.6a–e (connectivity) → 0.4, 0.5, 0.7, (0.8), 0.10
                 ├→ A1 → A2 → A3 → A4 → (A5) → A6 → A7 → A8
                 ├→ B1 → B2 → B3 → B4 → B5 → B6 → B7 → B8
                 └→ C1 (needs 0.14) → C2 → C3 → C4 → C5
                    C6 → C7 → C8 → C9 → C10 → C11 → (C12)
                    C13 → C14 (needs C1) → C15 → C16
→ V1 … V6
```

0.6d (reachability from on-premises) and 0.14's gate (EU prefix routing) are the two places most likely to force a design change, so do them early.

**Quick wins** that can land in the first change, independent of decisions:
- 0.1 test harness and cdk-nag
- 0.2a gateway version bump
- 0.2b Node.js 26 toolchain and app-owned Lambda runtime bump
- A3 hardcoded admin group
- 0.12 log retention
- B1 console audit logging
- B6 error handling

---

## Future (not scheduled)

**F-1 Anthropic server-side tools under the gateway** [TASKLOG H1].
The standard Anthropic server-side tools are not available when Claude Code goes through the gateway to Bedrock. Developers will notice this as missing capability compared with direct Anthropic access. Not in scope for this plan. Revisit once the platform above is in place: assess which tools matter to developers, what replacements exist, and their data-residency and egress implications under the EU and private-only constraints.
