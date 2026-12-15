import { Module } from '@nestjs/common';
import { SuscripcionesModule } from '../suscripciones/suscripciones.module.js';
import { SimuladoresController } from './simuladores.controller.js';
import { SimuladoresService } from './simuladores.service.js';

@Module({
  imports: [SuscripcionesModule],
  controllers: [SimuladoresController],
  providers: [SimuladoresService],
  exports: [SimuladoresService],
})
export class SimuladoresModule {}
