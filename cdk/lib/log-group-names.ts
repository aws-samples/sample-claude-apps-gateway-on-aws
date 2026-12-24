/**
 * Stable CloudWatch Logs group names for the gateway's audit data.
 *
 * These are explicit rather than CloudFormation-generated so that the
 * `KeysStack` audit key policy can scope its CloudWatch Logs grant to
 * exactly these log-group ARNs (PLAN.md 0.3). Stable names also make the
 * Logs Insights queries, metric filters and runbooks in B3, B5 and C10
 * independent of CloudFormation's random suffixes.
 *
 * 0.6c adds the S2S tunnel log group and C6 adds the OTEL collector log
 * group; add their names here and to `auditLogGroupNames` in bin/app.ts.
 */
export const GATEWAY_LOG_GROUP_NAME = '/claude-gateway/gateway';
export const ADMIN_CONSOLE_LOG_GROUP_NAME = '/claude-gateway/admin-console';
