import { Global, Module } from '@nestjs/common';
import { DedupService } from './dedup.service.js';
import { TriggerBatchService } from './trigger-batch.service.js';
import { WriteLedgerService } from './write-ledger.service.js';

@Global()
@Module({
  providers: [WriteLedgerService, DedupService, TriggerBatchService],
  exports: [WriteLedgerService, DedupService, TriggerBatchService],
})
export class DedupModule {}
