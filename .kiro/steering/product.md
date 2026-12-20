# Product

This repository is a deployable reference architecture for Anthropic's Claude apps gateway on AWS, using Amazon Bedrock as the model provider. It also includes an admin console and a self-service Client VPN. A clean account should reach a working deployment with one `cdk deploy --all`.

## Components

- **Gateway**: private ECS Express Mode Fargate service fronting Bedrock. Uses OIDC device-flow sign-in (Okta by default), Aurora PostgreSQL for gateway state, and per-user spend limits and model allow-lists.
- **Admin console**: deliberately public, server-rendered FastAPI app for spend dashboards, spend-limit CRUD, audit history, and model access. Admins sign in through the gateway's device authorization flow, and the console acts with the admin's own gateway token. It must never use a shared gateway admin key.
- **Client VPN**: mutual-TLS AWS Client VPN with certificates generated during deployment and an importable `.ovpn` profile stored in Secrets Manager. It is the supported path to the private gateway.
- **Build machine**: temporary Linux x86_64 EC2 instance that builds and pushes both container images, then is removed. The gateway image cannot be built locally on Apple Silicon because its Dockerfile downloads an x86_64-only binary.

## Product rules

- Keep the gateway private. Express Mode chooses an internal load balancer based on private subnet routing; do not move it to public subnets.
- The admin console is public by design and protected by gateway-enforced admin group membership (`claude-gateway-admins` by default), not network placement.
- Preserve per-admin attribution: gateway admin actions must audit as `oidc:<sub>`. The console's unverified JWT decoding is for UI gating only; the gateway is the authorization boundary.
- Model catalog changes are ECS environment updates (`AVAILABLE_MODELS_RAW`) plus a gateway redeploy, not image rebuilds.
- This is a reference/PoC deployment that favors easy setup and teardown. Production caveats belong explicitly in docs rather than being silently ignored.
