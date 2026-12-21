import { Match, Template } from 'aws-cdk-lib/assertions';
import { VpnStack } from '../lib/vpn-stack';
import {
  FixtureStack,
  TEST_ENV,
  createTestApp,
  expectLambdaRuntime,
} from './helpers';

describe('VpnStack', () => {
  const app = createTestApp();
  const fixture = new FixtureStack(app, 'Fixture');
  const stack = new VpnStack(app, 'Vpn', {
    env: TEST_ENV,
    vpc: fixture.vpc,
    privateSubnets: fixture.vpc.privateSubnets,
  });
  const template = Template.fromStack(stack);

  test('creates a split-tunnel client VPN endpoint with certificate auth', () => {
    template.resourceCountIs('AWS::EC2::ClientVpnEndpoint', 1);
    template.hasResourceProperties('AWS::EC2::ClientVpnEndpoint', {
      ClientCidrBlock: '10.100.0.0/16',
      SplitTunnel: true,
      TransportProtocol: 'udp',
      ConnectionLogOptions: { Enabled: false },
      AuthenticationOptions: Match.arrayWith([
        Match.objectLike({ Type: 'certificate-authentication' }),
      ]),
    });
  });

  test('associates both private subnets and authorizes the VPC CIDR', () => {
    template.resourceCountIs('AWS::EC2::ClientVpnTargetNetworkAssociation', 2);
    template.resourceCountIs('AWS::EC2::ClientVpnAuthorizationRule', 1);
    template.hasResourceProperties('AWS::EC2::ClientVpnAuthorizationRule', {
      AuthorizeAllGroups: true,
    });
  });

  test('stores the generated client profile in Secrets Manager', () => {
    template.resourceCountIs('AWS::SecretsManager::Secret', 1);
    template.hasOutput('VpnClientProfileSecretArn', {});
  });

  test('runs both VPN custom-resource handlers on Node.js 26', () => {
    expectLambdaRuntime(template, 'CertGeneratorFunction');
    expectLambdaRuntime(template, 'ProfileAssemblerFunction');
  });
});
