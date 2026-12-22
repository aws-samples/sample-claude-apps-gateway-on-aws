import { Template } from 'aws-cdk-lib/assertions';
import { DatabaseStack } from '../lib/database-stack';
import {
  FixtureStack,
  TEST_ENV,
  createTestApp,
  expectLambdaRuntime,
} from './helpers';

describe('DatabaseStack', () => {
  const app = createTestApp();
  const fixture = new FixtureStack(app, 'Fixture');
  const stack = new DatabaseStack(app, 'Database', {
    env: TEST_ENV,
    vpc: fixture.vpc,
    databaseSecurityGroup: fixture.databaseSecurityGroup,
  });
  const template = Template.fromStack(stack);

  test('creates an Aurora PostgreSQL 16.16 serverless v2 cluster', () => {
    template.hasResourceProperties('AWS::RDS::DBCluster', {
      Engine: 'aurora-postgresql',
      EngineVersion: '16.16',
      DatabaseName: 'claude_gateway',
      StorageEncrypted: true,
      ServerlessV2ScalingConfiguration: {
        MinCapacity: 0,
        MaxCapacity: 4,
      },
    });
    template.resourceCountIs('AWS::RDS::DBInstance', 1);
  });

  test('keeps the reference-deployment teardown settings', () => {
    // PLAN.md 0.9 changes these to deletionProtection true and
    // RemovalPolicy.SNAPSHOT. Pin current behavior until then.
    template.hasResourceProperties('AWS::RDS::DBCluster', {
      DeletionProtection: false,
    });
  });

  test('creates the managed credentials and derived postgres URL secrets', () => {
    template.resourceCountIs('AWS::SecretsManager::Secret', 2);
    template.resourceCountIs('AWS::Lambda::Function', 2);
    template.resourceCountIs('AWS::CloudFormation::CustomResource', 1);
  });

  test('runs the postgres URL combiner on Node.js 26', () => {
    expectLambdaRuntime(template, 'PostgresUrlCombinerFunction');
  });
});
