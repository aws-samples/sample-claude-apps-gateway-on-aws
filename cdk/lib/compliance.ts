import * as cdk from 'aws-cdk-lib';
import { Validations } from 'aws-cdk-lib';
import { AwsSolutionsChecks, NIST80053R5Checks } from 'cdk-nag';

/**
 * Compliance checks and their documented suppressions.
 *
 * The two cdk-nag packs run as CDK Validations plugins on every synth, so
 * `cdk deploy` gets the same checks as CI. Findings that this
 * reference/PoC deployment accepts for now are acknowledged explicitly
 * below, each with a reason and the PLAN.md step or TASKLOG item that
 * tracks it. Do not add an acknowledgment without both. Later plan steps
 * remove acknowledgments as they fix the underlying resource.
 *
 * This uses cdk-nag 3.x's `Validations.of(...).acknowledge(...)` API. It
 * records the acknowledgment on the construct's metadata and applies it
 * to every descendant resource. Base rule IDs are used where a rule
 * reports several findings, which suppresses all findings for that rule
 * on the stack.
 */
export function applyComplianceChecks(app: cdk.App): void {
  Validations.of(app).addPlugins(
    new AwsSolutionsChecks(app, { verbose: false }),
    new NIST80053R5Checks(app, { verbose: false }),
  );
}

function acknowledge(stack: cdk.Stack, rules: cdk.Acknowledgment[]): void {
  Validations.of(stack).acknowledge(...rules);
}

export interface ComplianceStacks {
  readonly network: cdk.Stack;
  readonly database: cdk.Stack;
  readonly secrets: cdk.Stack;
  readonly buildMachine: cdk.Stack;
  readonly gateway: cdk.Stack;
  readonly adminConsole: cdk.Stack;
  readonly vpn: cdk.Stack;
}

// CDK's Lambda-backed custom resources and their provider framework
// functions trip the same four rules in every stack. They run only at
// deploy time, are written by CDK, and are not part of the request path.
// Tracked for a later hardening pass in TASKLOG G13.
const lambdaBaseline: cdk.Acknowledgment[] = [
  {
    id: 'AwsSolutions::AwsSolutions-L1',
    reason:
      'Lambda runtime follows the repo-wide Node.js 26 baseline. Remaining runtime/hardening review is tracked in TASKLOG G13.',
  },
  {
    id: 'NIST.800.53.R5::NIST.800.53.R5-LambdaConcurrency',
    reason:
      'Deploy-time custom-resource functions; concurrency limits are not meaningful for their usage. TASKLOG G13.',
  },
  {
    id: 'NIST.800.53.R5::NIST.800.53.R5-LambdaDLQ',
    reason:
      'Deploy-time custom-resource functions; failures surface as CloudFormation deployment failures. TASKLOG G13.',
  },
  {
    id: 'NIST.800.53.R5::NIST.800.53.R5-LambdaInsideVPC',
    reason:
      'Deploy-time custom-resource functions call AWS APIs only; VPC placement needs the endpoint work in PLAN 0.7. TASKLOG G13.',
  },
];

const iamBaseline: cdk.Acknowledgment[] = [
  {
    id: 'AwsSolutions-IAM4',
    reason:
      'AWS managed policies are used only where CDK requires them (ECS task execution, Lambda basic execution, SSM and ECR for the temporary builder). Task permissions themselves are inline and scoped.',
  },
  {
    id: 'AwsSolutions-IAM5',
    reason:
      'Wildcards are limited to CDK-generated resource ARNs and documented read actions. PLAN 0.14/C1 narrow the Bedrock grants; the rest is reviewed in TASKLOG G13.',
  },
  {
    id: 'NIST.800.53.R5::NIST.800.53.R5-IAMNoInlinePolicy',
    reason:
      'CDK L2 constructs generate these inline policies; the app does not attach customer-managed policies. Reviewed in TASKLOG G13.',
  },
];

const secretsBaseline: cdk.Acknowledgment[] = [
  {
    id: 'AwsSolutions::AwsSolutions-SMG4',
    reason:
      'Generated secrets are recreated on redeploy and the OIDC secret is externally owned; no automatic rotation is configured. PLAN 0.3 adds CMKs, TASKLOG G13 tracks rotation.',
  },
  {
    id: 'NIST.800.53.R5::NIST.800.53.R5-SecretsManagerRotationEnabled',
    reason:
      'Generated secrets are recreated on redeploy and the OIDC secret is externally owned; no automatic rotation is configured. TASKLOG G13.',
  },
  {
    id: 'NIST.800.53.R5::NIST.800.53.R5-SecretsManagerUsingKMSKey',
    reason: 'PLAN 0.3 encrypts Secrets Manager with the platform CMK.',
  },
];

export function applyComplianceSuppressions(stacks: ComplianceStacks): void {
  acknowledge(stacks.network, [
    {
      id: 'AwsSolutions::AwsSolutions-EC23',
      reason:
        'cdk-nag cannot evaluate the VPC CIDR intrinsic on the endpoint security group. Its only ingress is TCP 443 from the VPC CIDR.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-EC2RestrictedCommonPorts',
      reason:
        'cdk-nag cannot evaluate the VPC CIDR intrinsic on the endpoint security group. Its only ingress is TCP 443 from the VPC CIDR.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-EC2RestrictedSSH',
      reason:
        'cdk-nag cannot evaluate the VPC CIDR intrinsic on the endpoint security group. No SSH ingress exists.',
    },
    {
      id: 'AwsSolutions::AwsSolutions-VPC7',
      reason:
        'VPC flow logs are not enabled yet; TASKLOG G13 tracks them for the regulated target.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-VPCFlowLogsEnabled',
      reason:
        'VPC flow logs are not enabled yet; TASKLOG G13 tracks them for the regulated target.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-VPCDefaultSecurityGroupClosed',
      reason:
        'The VPC default security group is not used by any resource. TASKLOG G13 tracks removing its default rules.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-VPCNoUnrestrictedRouteToIGW',
      reason:
        'The public subnets exist for the NAT gateway and require a default route to the IGW. PLAN 0.4 and 0.6 remove the other public resources; the NAT route stays.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-VPCSubnetAutoAssignPublicIpDisabled',
      reason:
        'The public subnets exist for the NAT gateway. PLAN 0.4 and 0.6 move the console and build machine out of them.',
    },
  ]);

  acknowledge(stacks.database, [
    ...iamBaseline,
    ...lambdaBaseline,
    ...secretsBaseline,
    {
      id: 'AwsSolutions::AwsSolutions-RDS10',
      reason:
        'PLAN 0.9 enables deletion protection and a SNAPSHOT removal policy.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-RDSInstanceDeletionProtectionEnabled',
      reason:
        'PLAN 0.9 enables deletion protection and a SNAPSHOT removal policy.',
    },
    {
      id: 'AwsSolutions::AwsSolutions-RDS6',
      reason:
        'The gateway connects with a generated Secrets Manager password; IAM database authentication would require gateway support. TASKLOG G13.',
    },
    {
      id: 'NIST.800.53.R5-RDSLoggingEnabled',
      reason: 'PLAN 0.9 exports PostgreSQL logs to CloudWatch.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-RDSEnhancedMonitoringEnabled',
      reason:
        'Enhanced monitoring is not part of the current reference deployment. TASKLOG G13.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-RDSInBackupPlan',
      reason:
        'PLAN 0.9 adds automated backup retention; an AWS Backup plan is tracked in TASKLOG G13.',
    },
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-RDSInstancePublicAccess',
      reason:
        'The cluster is in private subnets with no public route. PLAN 0.9 hardens the cluster.',
    },
    {
      id: 'CloudFormation-Validate::E9006',
      reason:
        'Aurora PostgreSQL 16.16 is available in the target regions, but the bundled CloudFormation validation rules predate it. TASKLOG G14 tracks removing this acknowledgment.',
    },
  ]);

  acknowledge(stacks.secrets, secretsBaseline);

  acknowledge(stacks.buildMachine, [
    ...iamBaseline,
    ...lambdaBaseline,
    {
      id: 'AwsSolutions::AwsSolutions-EC26',
      reason:
        'Temporary build machine EBS encryption is not configured. PLAN 0.3 covers stateful service CMKs; builder hardening is TASKLOG G13.',
    },
    {
      id: 'AwsSolutions::AwsSolutions-EC28',
      reason:
        'The build machine is temporary and deleted after the image build.',
    },
    {
      id: 'AwsSolutions::AwsSolutions-EC29',
      reason:
        'The build machine must be terminable by normal stack teardown; termination protection would break the design.',
    },
  ]);

  acknowledge(stacks.gateway, [
    ...iamBaseline,
    ...lambdaBaseline,
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-CloudWatchLogGroupEncrypted',
      reason:
        'PLAN 0.12 encrypts the gateway log group with the audit CMK and keeps it 400 days.',
    },
  ]);

  acknowledge(stacks.adminConsole, [
    ...iamBaseline,
    ...lambdaBaseline,
    {
      id: 'NIST.800.53.R5::NIST.800.53.R5-CloudWatchLogGroupEncrypted',
      reason:
        'PLAN 0.12 encrypts the console log group with the audit CMK and keeps it 400 days.',
    },
  ]);

  // PLAN 0.6a deletes this stack and both of its custom-resource Lambdas.
  acknowledge(stacks.vpn, [
    ...iamBaseline,
    ...lambdaBaseline,
    ...secretsBaseline,
  ]);
}
