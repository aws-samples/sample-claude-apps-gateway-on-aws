import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { SecretsStack } from '../lib/secrets-stack';
import { FixtureStack, TEST_ENV, createTestApp } from './helpers';

describe('SecretsStack', () => {
  const app = createTestApp();
  const fixture = new FixtureStack(app, 'Fixture');
  const stack = new SecretsStack(app, 'Secrets', {
    env: TEST_ENV,
    postgresUrl: fixture.secrets.postgresUrl,
    oidcClientSecretValue: cdk.SecretValue.unsafePlainText('test-oidc-secret'),
  });
  const template = Template.fromStack(stack);

  test('creates the JWT, OIDC, admin write-key, and console session secrets', () => {
    template.resourceCountIs('AWS::SecretsManager::Secret', 4);
  });

  test('generates values for the three internally-owned secrets', () => {
    const resources = template.findResources('AWS::SecretsManager::Secret');
    const generated = Object.values(resources).filter(
      (resource) => resource.Properties.GenerateSecretString,
    );
    expect(generated).toHaveLength(3);
    for (const resource of generated) {
      expect(resource.Properties.GenerateSecretString).toMatchObject({
        PasswordLength: 44,
        ExcludePunctuation: true,
      });
    }
  });

  test('exports the OIDC client secret ARN for operators', () => {
    template.hasOutput('OidcClientSecretArn', {});
  });
});
