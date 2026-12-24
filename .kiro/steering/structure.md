# Structure

```text
.
├── cdk/                        # AWS CDK v2 TypeScript app
│   ├── .nvmrc                  # Node.js 26 major for nvm
│   ├── bin/app.ts              # Composition root: creates and wires all 8 stacks
│   ├── lib/
│   │   ├── network-stack.ts    # VPC, public/private subnets, NAT, security groups, VPC endpoints
│   │   ├── keys-stack.ts       # Customer-managed KMS keys: platform, audit, prompt-data
│   │   ├── log-group-names.ts  # Stable log group names shared by keys and service stacks
│   │   ├── database-stack.ts   # Aurora Serverless v2 + postgres_url combiner custom resource
│   │   ├── secrets-stack.ts    # Generated JWT/admin/session secrets + external Okta secret
│   │   ├── build-machine-stack.ts # Temporary x86_64 EC2 image builder and ECR repos
│   │   ├── gateway-stack.ts    # Private gateway ECS Express service, IAM roles, URL fixer
│   │   ├── admin-console-stack.ts # Public admin console ECS Express service, IAM, URL fixer
│   │   ├── vpn-stack.ts        # Client VPN, generated certificates, .ovpn profile secret
│   │   ├── compliance.ts      # cdk-nag packs and documented suppressions
│   │   └── lambda/             # TypeScript Lambda handlers bundled by NodejsFunction
│   │       ├── gateway-url-fixer.ts
│   │       ├── admin-console-url-fixer.ts
│   │       ├── vpn-cert-generator.ts
│   │       └── vpn-profile-assembler.ts
│   ├── test/                   # Jest assertion tests, one file per stack
│   ├── jest.config.js          # ts-jest config for cdk/test/
│   ├── package.json            # npm scripts and dependency pins
│   ├── cdk.json                # ts-node app entrypoint and CDK feature flags
│   └── tsconfig.json           # Strict TypeScript settings
├── gateway/
│   ├── Dockerfile              # Verified claude binary download, x86_64 image
│   ├── gateway.yaml            # Gateway config with ${ENV_VAR} placeholders
│   └── entrypoint.sh           # sed-substitutes AVAILABLE_MODELS_RAW, then execs claude gateway
├── admin-console/
│   ├── app/
│   │   ├── main.py             # FastAPI routes, template rendering, entrypoint
│   │   ├── config.py           # pydantic-settings environment configuration
│   │   ├── auth.py             # Session handling and unverified JWT display claims
│   │   ├── gateway_client.py   # Async device-flow and spend-limit API client
│   │   ├── gateway_models.py   # Bedrock catalog + ECS model-access management
│   │   ├── templates/          # Jinja2 HTML templates
│   │   └── static/css/         # Cloudscape CSS
│   ├── requirements.txt        # Exact Python dependency pins
│   └── Dockerfile              # python:3.12-slim, non-root appuser, /healthz check
├── docs/                       # Numbered deployment guides 01-06 plus images/
├── README.md                   # Current architecture and feature overview
├── CONTRIBUTING.md             # Required pre-PR validation
├── PLAN.md                     # Proposed future hardening work, not current state
└── TASKLOG.md                  # Working findings/backlog, not current state
```

## Organization rules

- `cdk/bin/app.ts` is the only place that assembles stacks. Add new cross-stack inputs as typed props on the receiving stack and pass existing construct attributes from the producing stack. It also attaches the cdk-nag checks in `cdk/lib/compliance.ts`.
- Every stack has a snapshot-free Jest assertion test in `cdk/test/`; add or update the matching test when a stack changes. cdk-nag acknowledgments live only in `cdk/lib/compliance.ts`, each with a reason and the PLAN.md step or TASKLOG item that tracks it.
- Stack deployment order is encoded by references: network, keys, database, secrets, build machine, gateway, admin console, VPN. Keep one concern per stack and avoid reaching into another stack's internals.
- `KeysStack` owns the KMS keys and their policies. Its audit-key CloudWatch Logs grant is scoped to the exact log-group ARNs named in `log-group-names.ts`; extend `auditLogGroupNames` in `bin/app.ts` when 0.6c/C6 add tunnel and OTEL log groups. Never add gateway or console roles to the `prompt-data` key policy.
- Gateway runtime behavior belongs in `gateway/gateway.yaml` and `entrypoint.sh`; admin console behavior belongs in the Python modules, not in CDK. CDK should supply environment variables, secrets, IAM, and service shape.
- The admin console's `main.py` owns HTTP routes. Put external calls in `gateway_client.py` and AWS-side model/ECS logic in `gateway_models.py`, keeping route handlers thin.
- Gateway YAML `${VAR}` expansion only works for scalar positions. `availableModels` is a list, so `entrypoint.sh` performs the shell-level `AVAILABLE_MODELS_RAW` substitution into `/tmp/gateway-resolved.yaml`. Preserve this mechanism when editing model-access behavior.
- Images are built on the build-machine stack, not with CDK `DockerImageAsset`. Changing Dockerfiles affects what that instance builds; verify image architecture and boot behavior.
- `cdk/cdk.out/`, `cdk/cdk.context.json`, Python caches/virtualenvs, and generated VPN/certificate files are local artifacts. `SPEC.md` and `docs/trying-out-a-deployed-gateway.md` are intentionally untracked.
