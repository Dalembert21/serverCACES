import { Module } from '@nestjs/common';
import { AnaliticaController } from './analitica.controller.js';
import { AnaliticaService } from './analitica.service.js';

@Module({
  controllers: [AnaliticaController],
  providers: [AnaliticaService],
  exports: [AnaliticaService],
})
export class AnaliticaModule {}
