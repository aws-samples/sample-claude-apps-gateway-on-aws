# Tech

## Stack

- **Infrastructure**: AWS CDK v2 in TypeScript (`aws-cdk-lib` 2.279.0, CDK CLI 2.1151.0), strict TypeScript, CommonJS, target ES2022. App-owned Lambda handlers run on Node.js 26; custom-resource handlers are bundled with `NodejsFunction`/esbuild. CDK provider-framework functions use the CDK-selected runtime (Node.js 24 in the current synth).
- **AWS services**: ECS Express Mode (`CfnExpressGatewayService` L1), Fargate, Aurora Serverless v2 PostgreSQL 16.16, Secrets Manager, KMS, ECR, EC2, Client VPN, ACM, CloudWatch Logs, Bedrock, and Lambda-backed custom resources.
- **Encryption keys**: `KeysStack` creates the `platform`, `audit` and `prompt-data` customer-managed KMS keys with automatic rotation and RETAIN. The audit key grants CloudWatch Logs use only for the intended log-group ARNs; the prompt-data key has no gateway or console decrypt grant. Later plan steps attach the keys to their services.
- **Gateway image**: Debian 12 slim with the pinned `claude` binary (`CLAUDE_CODE_VERSION` in `gateway/Dockerfile`, currently 2.1.353). The build verifies Anthropic's GPG signing-key fingerprint and the binary SHA256 against the signed release manifest. Keep this verification intact and bump versions deliberately.
- **Admin console**: Python 3.12, FastAPI, Starlette sessions, Jinja2 server-rendered templates, Uvicorn, httpx async client, pydantic-settings, and boto3. Dependencies are exactly pinned in `requirements.txt`.
- **UI assets**: static Cloudscape CSS and vanilla browser JavaScript; no frontend build toolchain.

## Common commands

CDK commands run from `cdk/`. The CDK app executes through `ts-node`, so a separate compile is not required before `cdk` commands.

```bash
cd cdk
npm install
npm run build          # tsc
npm run watch          # tsc -w
npx tsc --noEmit       # required pre-PR type check
npx cdk synth \
  -c oidcIssuer=https://example.okta.com \
  -c oidcClientId=placeholder \
  -c oidcClientSecret=placeholder
npx cdk deploy --all \
  -c oidcIssuer=https://your-org.okta.com \
  -c oidcClientId=0oaXXXXXXXXXXXXXXXXX \
  -c oidcClientSecret="<real Okta client secret>" \
  -c adminOktaGroupName=claude-gateway-admins
```

`npm test` runs the Jest assertion suite in `cdk/test/` (one file per stack, no snapshots). `oidcIssuer`, `oidcClientId`, and `oidcClientSecret` are required at synth/deploy time. Context values are written to `cdk.context.json`; do not commit real secrets there.

Admin console local run (from `admin-console/`, with the gateway already reachable):

```bash
python -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
SESSION_SECRET_KEY=local-dev GATEWAY_BASE_URL=https://<gateway-endpoint> python -m app.main
curl http://localhost:8080/healthz
```

Container validation follows `CONTRIBUTING.md`: build the changed image, run it, and hit `/healthz`. For the gateway, also hit `/readyz` against a reachable PostgreSQL store because `/healthz` alone does not test store readiness. For example, `docker build -t admin-console admin-console` or `docker build -t gateway gateway` from the repo root.

## Code conventions

- **TypeScript**: 2-space indent, single quotes, semicolons. Export one stack class per `cdk/lib/*-stack.ts`, define a `readonly` props interface extending `cdk.StackProps`, and expose cross-stack values as `public readonly` fields. Wire stacks with direct construct references in `bin/app.ts`, not SSM parameters or CloudFormation exports.
- **CDK naming and IAM**: let CDK/CloudFormation generate physical names. Use `cdk.Aws.PARTITION`, `cdk.Aws.REGION`, and `cdk.Aws.ACCOUNT_ID` instead of hardcoded ARN fragments. Scope task-role permissions to the required Bedrock resources and use grant methods for secret access.
- **Secrets**: never concatenate secret values into templates with `unsafeUnwrap()`. The database stack demonstrates the approved pattern: a Lambda custom resource reads the RDS-managed secret and writes the derived `postgres_url` directly to Secrets Manager. Use `SecretValue` for external secret inputs.
- **Custom resources**: use them where values only exist after resource creation, such as the ECS Express endpoint URL fixers. Keep substantial handler logic in `cdk/lib/lambda/*.ts`; reserve `Code.fromInline` for small self-contained handlers. `CfnExpressGatewayService.attrEndpoint` already includes `https://`; pass it verbatim to URL environment variables, custom-resource properties, and outputs rather than constructing `https://${...}`.
- **Comments**: explain why a design exists, including operational gotchas and failed alternatives. Do not replace these comments with terse restatements of the code.
- **Python**: 4-space indent, `from __future__ import annotations`, modern type hints (`str | None`, built-in generics), dataclasses for response models, and module-level docstrings for design rationale. Read all configuration through `app.config.settings`; do not read environment variables or create boto3 clients at import time.
- **Python error handling**: use `GatewayError`/`GatewayModelsError`, convert failures to friendly UI messages, and annotate intentional broad catches with `# noqa: BLE001`. Use `# nosec` only with an explanation. Keep gateway calls async and short-lived through httpx.
- **No formatter/linter config**: there is no ESLint, Prettier, Ruff, Black, or mypy setup. Match the surrounding file's style rather than introducing a new toolchain.

## Change discipline

- Keep `README.md` and numbered `docs/` guides in sync with behavioral changes; a code-only change is incomplete here.
- `PLAN.md` and `TASKLOG.md` are forward-looking notes, not the deployed architecture. Verify current behavior against code, README, and `docs/`.
- Before PRs, run `npm test`, the CDK type check and synth with placeholder context, and boot-test any changed container. Do not commit `.ovpn`, `.pem`, `.key`, `cdk.context.json`, or `cdk.out/`.
- Before implementing a new feature create and enter an appropriately named git branch.
- Update documentation and the steering files after every finished feature or change. 
