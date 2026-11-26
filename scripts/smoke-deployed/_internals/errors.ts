import { Data } from 'effect';

export type PlaywrightFailureDetail = { operation?: string; timeoutMs?: number };

export class SmokeFailure extends Data.TaggedError('SmokeFailure')<{
  readonly stage: string;
  readonly message: string;
  readonly detail?: PlaywrightFailureDetail;
  readonly step?: string;
}> {
  constructor(stage: string, detail?: PlaywrightFailureDetail, step?: string) {
    super({ stage, message: `Smoke failed at ${stage}`, detail, step });
  }
}
