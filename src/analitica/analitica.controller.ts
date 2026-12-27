import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { RolNombre } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { Roles, RolesGuard } from '../common/index.js';
import { AnaliticaService } from './analitica.service.js';
import { RegistrarEventoDto, RegistrarVisitaDto } from './dto/index.js';

@ApiTags('Analítica Web y Prospectos')
@Controller('analitica')
export class AnaliticaController {
  constructor(private readonly analiticaService: AnaliticaService) {}

  @Post('visita')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiOperation({
    summary: 'Registrar visita real de página',
    description:
      'Endpoint público para persistir visitas reales desde el frontend en la base de datos.',
  })
  async registrarVisita(@Body() dto: RegistrarVisitaDto) {
    return this.analiticaService.registrarVisita(dto);
  }

  @Post('evento')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 120, ttl: 60000 } })
  @ApiOperation({
    summary: 'Registrar evento real de interacción o conversión',
    description:
      'Persiste interacciones reales (interés por carrera, clics en WhatsApp, registro, simulador).',
  })
  async registrarEvento(@Body() dto: RegistrarEventoDto) {
    return this.analiticaService.registrarEvento(dto);
  }

  @Get('resumen')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolNombre.SUPERADMIN, RolNombre.ADMIN)
  @ApiOperation({
    summary: 'Obtener resumen consolidado de analítica real (Admin)',
  })
  @ApiQuery({
    name: 'dias',
    required: false,
    description: 'Rango en días (ej. 1, 7, 30)',
  })
  async obtenerResumen(@Query('dias') dias?: string) {
    const rango = dias ? Number(dias) : 30;
    return this.analiticaService.obtenerResumen(
      Number.isFinite(rango) ? rango : 30,
    );
  }

  @Get('exportar-csv')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolNombre.SUPERADMIN)
  @ApiOperation({
    summary: 'Exportar visitas reales en formato CSV (Superadmin)',
  })
  async exportarCsv() {
    const csv = await this.analiticaService.exportarVisitasCsv();
    return { csv };
  }

  @Delete('limpiar')
  @ApiBearerAuth('JWT-auth')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(RolNombre.SUPERADMIN)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Limpiar registros de analítica en base de datos (Superadmin)',
  })
  async limpiarRegistros() {
    return this.analiticaService.limpiarRegistros();
  }
}
