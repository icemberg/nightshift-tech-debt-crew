import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { aicreditsBalanceCheck } from '../../../src/infrastructure/setup/aicredits-balance-check.ts';
import { rejectionOf } from '../../contract/suites/contract.ts';
import { canaryMarker } from '../../support/canary-secrets.ts';
import { everythingShownBy } from '../../support/error-text.ts';
import { ScriptedModelServer } from '../../support/scripted-model-server.ts';
import { retryingHttp } from '../../support/sonar.ts';

describe('aicreditsBalanceCheck', () => {
  const apiKey = canaryMarker('aicredits');
  let server: ScriptedModelServer;

  beforeEach(async () => {
    server = await ScriptedModelServer.start([]);
  });

  afterEach(async () => {
    await server.close();
  });

  function runCheck(): ReturnType<ReturnType<typeof aicreditsBalanceCheck>['run']> {
    return aicreditsBalanceCheck(retryingHttp(), { baseUrl: server.url, apiKey }).run();
  }

  it('asks for the credits with the key and says the balance in rupees', async () => {
    expect(await runCheck()).toBe('₹99.99');
    expect(server.creditsRequests()).toEqual([`Bearer ${apiKey}`]);
  });

  it('finds ₹60 enough', async () => {
    server.setBalance(60);

    expect(await runCheck()).toBe('₹60.00');
  });

  it.each([
    [59.99, '₹59.99'],
    [0.5, '₹0.50'],
    [-3, '₹-3.00'],
  ])('warns of a balance of %d', async (rupees, shown) => {
    server.setBalance(rupees);

    expect(await runCheck()).toEqual({
      warning: `${shown}, below ₹60: the wallet may run out during the night`,
    });
  });

  it.each([
    [401, 'AICREDITS_AUTH', 'AICREDITS_API_KEY is not valid, or may not read the balance'],
    [402, 'AICREDITS_QUOTA', 'the wallet is empty, or the budget of AICREDITS_API_KEY is used up'],
    [503, 'HTTP_503', 'aicredits.credits: the server answered HTTP 503'],
  ])('fails on HTTP %i without showing the key', async (status, code, message) => {
    server.answerCredits(status, { error: { message: `bad key ${apiKey}`, type: 'x' } });

    const error = await rejectionOf(runCheck());

    expect(error).toMatchObject({ code, message });
    expect(everythingShownBy(error)).not.toContain(apiKey);
  });

  it.each([{}, { data: {} }, { data: { credits_inr: '99.99' } }, 'no object'])(
    'fails on an answer without a usable balance: %j',
    async (body) => {
      server.answerCredits(200, body);

      expect(await rejectionOf(runCheck())).toMatchObject({ code: 'INVALID_RESPONSE' });
    },
  );
});
