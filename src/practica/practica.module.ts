import { Module } from '@nestjs/common';
import { SuscripcionesModule } from '../suscripciones/suscripciones.module.js';
import { PracticaController } from './practica.controller.js';
import { PracticaService } from './practica.service.js';

@Module({
  imports: [SuscripcionesModule],
  controllers: [PracticaController],
  providers: [PracticaService],
  exports: [PracticaService],
})
export class PracticaModule {}
