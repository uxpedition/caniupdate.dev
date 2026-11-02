// Test-only native storage access. Production readers, transitions, D1 and Queue remain unchanged.
export const JOB_RECORD_MODULE = 'job-record.js';

export const JOB_RECORD_SCRIPT = `
import worker, { BriefingJob as ProductionJob, BriefingSubmitter } from './index.js';

export default worker;
export { BriefingSubmitter };

export class BriefingJob extends ProductionJob {
  async seedRecord(record) {
    await this.ctx.storage.put('job', record);
  }

  async storedRecord() {
    return await this.ctx.storage.get('job');
  }
}
`;
