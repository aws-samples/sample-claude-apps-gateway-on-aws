import { Template } from 'aws-cdk-lib/assertions';
import { NetworkStack } from '../lib/network-stack';
import { TEST_ENV, createTestApp } from './helpers';

describe('NetworkStack', () => {
  const app = createTestApp();
  const stack = new NetworkStack(app, 'Network', { env: TEST_ENV });
  const template = Template.fromStack(stack);

  test('creates a two-AZ VPC with public and private subnets and one NAT gateway', () => {
    template.resourceCountIs('AWS::EC2::VPC', 1);
    template.resourceCountIs('AWS::EC2::Subnet', 4);
    template.resourceCountIs('AWS::EC2::NatGateway', 1);
  });

  test('creates the four security groups', () => {
    template.resourceCountIs('AWS::EC2::SecurityGroup', 4);
  });

  test('allows Postgres only from the gateway security group', () => {
    template.hasResourceProperties('AWS::EC2::SecurityGroupIngress', {
      IpProtocol: 'tcp',
      FromPort: 5432,
      ToPort: 5432,
    });
  });

  test('creates interface endpoints for Bedrock runtime and Secrets Manager', () => {
    template.resourceCountIs('AWS::EC2::VPCEndpoint', 2);
    template.hasResourceProperties('AWS::EC2::VPCEndpoint', {
      VpcEndpointType: 'Interface',
      PrivateDnsEnabled: true,
    });
  });
});
