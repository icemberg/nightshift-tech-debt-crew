import { z } from 'zod';

import { PermanentError } from '../../domain/errors.ts';
import { getJson, type HttpClient } from '../http/http-client.ts';
import type { SetupCheck } from './setup-check.ts';

export interface AicreditsConnection {
  readonly baseUrl: string;
  readonly apiKey: string;
}

/** Below this many rupees, doctor warns. */
const LOW_BALANCE_INR = 60;

const creditsSchema = z.object({ data: z.object({ credits_inr: z.number() }) });

/** The wallet behind AICREDITS_API_KEY can pay, and how many rupees it holds. */
export function aicreditsBalanceCheck(
  http: HttpClient,
  { baseUrl, apiKey }: AicreditsConnection,
): SetupCheck {
  return {
    name: 'aicredits balance',
    run: async () => {
      const request = {
        name: 'aicredits.credits',
        url: `${baseUrl}/credits`,
        headers: { authorization: `Bearer ${apiKey}` },
      };
      const { data } = await getJson(http, request, creditsSchema).catch((error: unknown) => {
        throw explained(error);
      });
      const balance = `₹${data.credits_inr.toFixed(2)}`;
      return data.credits_inr >= LOW_BALANCE_INR
        ? balance
        : {
            warning: `${balance}, below ₹${String(LOW_BALANCE_INR)}: the wallet may run out during the night`,
          };
    },
  };
}

function explained(error: unknown): unknown {
  if (!(error instanceof PermanentError)) {
    return error;
  }
  if (error.code === 'HTTP_AUTH') {
    const message = 'AICREDITS_API_KEY is not valid, or may not read the balance';
    return new PermanentError('AICREDITS_AUTH', message, { cause: error });
  }
  if (error.code === 'HTTP_402') {
    const message = 'the wallet is empty, or the budget of AICREDITS_API_KEY is used up';
    return new PermanentError('AICREDITS_QUOTA', message, { cause: error });
  }
  return error;
}
