import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';
import { Template } from 'aws-cdk-lib/assertions';
import { GatewaySecrets } from '../lib/secrets-stack';

// Fixed, fake environment for every test. Using a concrete account and
// region keeps synthesized templates deterministic and lets tests run
// offline, without AWS credentials or context lookups.
export const TEST_ENV = { account: '123456789012', region: 'us-east-2' };

export function createTestApp(): cdk.App {
  return new cdk.App();
}

/**
 * Assert the runtime of one app-owned Lambda. Provider-framework Lambdas
 * share these stacks and are deliberately not included: their runtime is
 * selected by CDK, not by this repository.
 */
export function expectLambdaRuntime(
  template: Template,
  logicalIdPrefix: string,
  expectedRuntime = 'nodejs26.x',
): void {
  const matches = Object.entries(
    template.findResources('AWS::Lambda::Function'),
  ).filter(([logicalId]) => logicalId.startsWith(logicalIdPrefix));

  expect(matches).toHaveLength(1);
  expect(matches[0][1].Properties.Runtime).toBe(expectedRuntime);
}

/**
 * Shared dependencies for stacks that take a VPC, security groups, or
 * secrets as props. Keeping them in one fixture stack mirrors how
 * bin/app.ts wires the real app while letting each test synthesize only
 * the stack it is asserting on.
 */
export class FixtureStack extends cdk.Stack {
  public readonly vpc: ec2.Vpc;
  public readonly gatewayTaskSecurityGroup: ec2.SecurityGroup;
  public readonly adminConsoleSecurityGroup: ec2.SecurityGroup;
  public readonly databaseSecurityGroup: ec2.SecurityGroup;
  public readonly secrets: GatewaySecrets;
  public readonly consoleSessionSecret: secretsmanager.Secret;

  constructor(scope: Construct, id: string) {
    super(scope, id, { env: TEST_ENV });

    this.vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 1,
    });

    this.gatewayTaskSecurityGroup = new ec2.SecurityGroup(
      this,
      'GatewayTaskSecurityGroup',
      {
        vpc: this.vpc,
        allowAllOutbound: true,
      },
    );
    this.adminConsoleSecurityGroup = new ec2.SecurityGroup(
      this,
      'AdminConsoleSecurityGroup',
      {
        vpc: this.vpc,
        allowAllOutbound: true,
      },
    );
    this.databaseSecurityGroup = new ec2.SecurityGroup(
      this,
      'DatabaseSecurityGroup',
      {
        vpc: this.vpc,
        allowAllOutbound: true,
      },
    );

    this.secrets = {
      jwtSecret: new secretsmanager.Secret(this, 'GatewayJwtSecret'),
      oidcClientSecret: new secretsmanager.Secret(
        this,
        'GatewayOidcClientSecret',
      ),
      postgresUrl: new secretsmanager.Secret(this, 'PostgresUrlSecret'),
      adminWriteKey: new secretsmanager.Secret(this, 'GatewayAdminWriteKey'),
    };
    this.consoleSessionSecret = new secretsmanager.Secret(
      this,
      'AdminConsoleSessionSecret',
    );
  }
}
